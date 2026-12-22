# 매칭과 세션 만료

## 방장 API

요청에 사용자 JWT를 Bearer 토큰으로 보낸다. 본문은 없다.

| 메서드와 경로 | 성공 동작 |
| --- | --- |
| `POST /api/applications/:id/accept-chat` | PENDING 지원을 CHATTING으로 바꾸고 PRE_CHAT 방을 만든다. 201 응답에 roomId, status를 반환한다. |
| `POST /api/applications/:id/confirm` | CHATTING 지원을 CONFIRMED로 바꾸고 계약서를 발급한다. 201 응답에 roomId, status, contractCode, expiresAt을 반환한다. |

ID 오류는 400, 인증 실패는 401, 방장 외 요청은 403, 조회 범위 밖 지원서는 404다. 예비 대화 3건 초과, 중복 처리, 잘못된 상태는 409다.

동일 티켓을 변경하는 두 API는 MySQL READ COMMITTED 트랜잭션에서 먼저 티켓 행에 쓰기 잠금을 건다. 확정 시 나머지 지원서와 예비 대화방을 닫고 당첨자 방만 MATCHED로 전환한다. 방 번호를 일련번호로 사용해 XMAS-MMDD-### 형식의 계약 번호를 만든다. 번호는 최소 3자리다. 계약 메시지까지 같은 트랜잭션에서 저장한다. 커밋 이후 예약을 등록하고 MQTT로 발행한다.

## 티켓과 예비 대화의 연결 규칙

- #32의 티켓 발행일과 별개로 행사 날짜 `eventDate`에는 한국 기준 `2026-12-24`와 `2026-12-25`만 허용한다. 계약 확정 시 `times()`가 사용하는 `HH:mm~HH:mm` 형식과 트랙별 마감을 발행 시점에도 검증한다.
- #35에서 한 지원을 종료할 때는 해당 CHATTING 지원과 연결된 PRE_CHAT 방을 함께 닫는다. #32의 티켓 취소는 같은 티켓의 PENDING·CHATTING 지원과 PRE_CHAT 방을 모두 닫는다. 두 경로 모두 확정과 같은 순서로 티켓부터 잠그고 최신 상태를 확인한다.
- 종료된 예비 대화는 읽기 전용이며 완료 보상을 주지 않는다. #28의 메시지 전송은 참여자와 `canSendMessage()` 판정을 저장 시점까지 유지하고 DB 커밋 후 MQTT로 발행한다.

## 체크인과 세션 전이

서버가 접수한 시각으로 양측의 체크인을 각각 판정한다. 한국 표준시(KST) 기준 고등학생은 20시, 성인은 22시에 종료 선택 단계에 들어간다.

| 정오 약속 예시 | 처리 |
| --- | --- |
| 11:30 전 | 체크인 거절 |
| 11:30 이상, 12:20 미만 | 참여자별 최초 1회 허용 |
| 12:20 이상, 12:20:07 미만 | 새 체크인 거절. 이미 접수된 트랜잭션의 완료 대기 |
| 12:20:07부터 | 아직 MATCHED이고 양측 체크인이 완료되지 않았으면 노쇼 확정 가능 |

- #29는 `SessionStateService.checkIn(roomId, userId)`을 호출한다. 첫 도착은 MATCHED를 유지하며 두 번째 도착을 기록할 때 `checkedInAt`과 ACTIVE_DATE를 함께 반영한다. 7초는 DB 연결 대기 한도 2초와 트랜잭션 실행 한도 5초의 합이다. DB 장애로 트랜잭션이 실패하면 도착 기록이 남지 않는다.
- `src/session/manner.ts`는 한 명이 체크인한 경우 미체크인 상대의 노쇼 횟수를 1 올리고 1점을 뺀다. 두 사람 모두 도착 기록이 없으면 방은 NO_SHOW로 전환하고 개인별 감점은 보류한다. 정상 종료 시 양측에 0.1점을 더한다. 점수 범위는 0~99.9다.
- #29에서 ENDING_PROMPT 진입 후 30분 동안 본인 표가 NONE일 때만 투표를 받는다. 상대의 표는 응답에 노출하지 않는다. END가 하나이면 EXTENSION_DECLINED, 둘 다 EXTEND이면 EXTENSION_AGREED로 `transition(roomId, trigger, tx)`를 호출한다. 마지막 표와 전이는 마감 전에 같은 트랜잭션에서 처리한다. 외부 트랜잭션을 전달했다면 커밋 후 `SessionQueue.schedule(roomId)`를 호출한다. 기한까지 전이되지 않은 기존 방은 투표 시각을 확인할 수 없어 종료한다.

## 메시지 파기와 복구

CLOSED 방의 메시지 파기 완료 시한은 이벤트 종료 후 7일이다. 예를 들어 12월 24일 22시에 종료한 방의 시한은 12월 31일 22시이고, 삭제 시도는 같은 날 21시 50분에 시작한다. 10분은 재시도와 MySQL 점검을 위한 여유다. 신고와 연장된 방은 보존한다.

- DB의 `due_at`은 기존 시한을 유지한다. BullMQ는 파기 시작 시각을 작업 ID에 추가해 이전 예약과 구별한다. 실행 직전 방 상태·기한·이벤트 종료 시각을 재검증한다. 이미 처리한 작업이 다시 실행돼도 점수나 신고에는 영향이 없다.
- 서버 시작 시와 30초마다 MySQL로 대상 방을 조회한다. 100개 단위로 나눠 한 번의 점검에서 끝까지 처리한다. Redis 중단 중이나 예약이 누락된 경우에도 작동한다. 만료 시각 없이 닫은 예비 대화방에는 티켓의 행사 날짜와 트랙별 종료 시각을 적용한다.
- 애플리케이션이나 MySQL이 파기 시한까지 중단되면 처리가 늦어질 수 있다. 복구 후 첫 점검에서 밀린 작업을 처리한다. 서버 종료 시 진행 중인 작업을 기다린다.

## 타이머 운영

상태와 다음 기한을 같은 트랜잭션에 저장한다. BullMQ에는 방 번호·상태·기한만 넣는다. 최초 큐 초기화가 실패하면 1초부터 최대 30초까지 간격을 늘려 새 큐를 만든다. Redis 연결 시 예약을 복원하고 30초마다 1분 이내 실행할 예약과 이미 지난 기한을 재확인한다. Redis가 중단되면 복구 전까지 시간 전이가 지연될 수 있다.

마이그레이션은 기존 MATCHED, ACTIVE_DATE, ENDING_PROMPT, CLOSED 방의 기한도 채운다. 기존 종료 선택창은 별도 진입 이력이 없어 expiresAt을 기준으로 계산한다. 기존 MATCHED 티켓의 시작 시각을 읽을 수 없거나 체크인 기한이 만료 시각 이상이면 잘못된 감점을 막기 위해 예약을 비워 둔다. 이관 후 `session_state = 'MATCHED' AND due_at IS NULL`인 방은 time_range를 정정하고 due_at을 약속 시작 20분 뒤로 지정해야 한다.

## 테스트

Node 26, MySQL 8.4, Redis 7에서 확인했다. 애플리케이션 DB와 분리된 `oneul_test_` 접두사 DB에 DATABASE_URL을 지정한다. JWT_SECRET을 설정하고 REDIS_HOST, REDIS_PORT로 별도 Redis에 연결한다. 기본 큐 이름에 DB 이름을 포함한다. 같은 이름의 DB를 공유하는 환경에서는 SESSION_QUEUE로 구분한다.

```sh
npm ci
npx prisma generate
npx prisma migrate deploy
npm run build
npm test -- --runInBand
npm run test:e2e -- --runInBand
```

기본 GET / 테스트는 컨트롤러와 서비스만 로드하며 DB와 작업 큐에 연결하지 않는다. 전체 앱을 기동하는 MySQL 통합 테스트는 전용 DB에서만 실행된다. MQTT 실브로커 검증은 [브로커 설정](mqtt.md)에 따라 MQTT_TEST_ROOM_PASSWORD를 추가한다. 일반 API 서버는 `npm run start:dev`로 실행한다.
