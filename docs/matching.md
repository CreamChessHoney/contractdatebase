# 매칭과 세션 만료

## 방장 API

요청에 사용자 JWT를 Bearer 토큰으로 보낸다. 본문은 없다.

| 메서드와 경로 | 성공 동작 |
| --- | --- |
| `POST /api/applications/:id/accept-chat` | PENDING 지원을 CHATTING으로 바꾸고 PRE_CHAT 방을 만든다. 201 응답에 roomId, status를 반환한다. |
| `POST /api/applications/:id/confirm` | CHATTING 지원을 CONFIRMED로 바꾸고 계약서를 발급한다. 201 응답에 roomId, status, contractCode, expiresAt을 반환한다. |

ID 오류는 400, 인증 실패는 401, 방장 외 요청은 403, 조회 범위 밖 지원서는 404다. 예비 대화 3건 초과, 중복 처리, 잘못된 상태는 409다.

동일 티켓을 변경하는 두 API는 MySQL READ COMMITTED 트랜잭션에서 먼저 티켓 행에 쓰기 잠금을 건다. 확정 시 나머지 지원서와 예비 대화방을 닫고 당첨자 방만 MATCHED로 전환한다. 방 번호를 일련번호로 사용해 XMAS-MMDD-### 형식의 계약 번호를 만든다. 번호는 최소 3자리다. 계약 메시지까지 같은 트랜잭션에서 저장한다. 커밋 이후 예약을 등록하고 MQTT로 발행한다.

## 세션 연동

- `SessionStateService.checkIn(roomId, userId)`는 양측의 도착을 따로 기록한다. 두 사람 모두 도착한 시점에 checkedInAt을 기록하고 ACTIVE_DATE로 바꾼다. #29의 체크인 API에서 호출할 함수다.
- #29에서 투표 권한과 중복을 검사하고 해당 참여자의 표를 저장한다. END가 하나이면 EXTENSION_DECLINED, 둘 다 EXTEND이면 EXTENSION_AGREED로 `transition(roomId, trigger, tx)`를 호출한다. 외부 트랜잭션이면 커밋 후 `SessionQueue.schedule(roomId)`를 호출한다. 외부 트랜잭션 없이 호출하면 서비스가 예약까지 처리한다.
- ERD의 체크인 ±30분과 +20분 노쇼 마감이 겹친다. 시작 30분 전부터 시작 20분 후 직전까지 체크인을 받는다. 두 참여자 모두 서버의 체크인 요청 접수 시각으로 판단하며, DB 잠금 대기 중에 마감이 지나도 먼저 기록한 두 도착 시각으로 활성화한다. 마감 시각부터 접수한 요청은 거절한다. 다른 서버에 이미 접수된 체크인이 DB 연결을 기다릴 수 있어 노쇼만 7초 뒤에 확정한다. 이 시간은 DB 연결 대기 한도 2초와 트랜잭션 실행 한도 5초를 합한 값이다. DB 장애로 트랜잭션 자체가 실패한 요청은 도착 기록이 남지 않는다.
- 이벤트 시각은 한국 표준시 기준이다. 시간대 배정은 고등학생 20시, 성인 22시로 가정했다. 변경 지점은 `src/session/time.ts`의 END_HOUR다.
- 점수 정책은 `src/session/manner.ts`에 모았다. 한 명이 체크인한 경우에만 미체크인한 상대의 노쇼 횟수를 1 올리고 1점을 뺀다. 두 사람 모두 도착 기록이 없으면 방은 NO_SHOW로 전환하고 개인별 감점은 보류한다. 정상 종료 시 양측에 0.1점을 더한다. 점수 범위는 0~99.9다. 탈락한 예비 대화에는 보상을 주지 않는다.
- ENDING_PROMPT 진입 시점부터 30분간 투표할 수 있다. 두 번째 동의와 연장 전이는 마감 전에 같은 트랜잭션에서 처리한다. 기존 방에 두 표만 남아 있고 연장 전이가 없으면 투표 시각을 확인할 수 없어 기한에 종료한다. CLOSED 방의 채팅만 이벤트 종료 7일 후 파기한다. 신고와 연장된 방은 보존한다.

## 운영 및 복구

상태와 다음 기한(due_at)을 같은 트랜잭션에 저장한다. BullMQ에는 방 번호·상태·기한만 넣는다. 실행 시 DB와 대조해 오래된 작업을 무시한다. 최초 큐 초기화가 실패하면 1초부터 최대 30초까지 간격을 늘려 새 큐를 만든다. Redis 연결 시 예약을 복원하고 30초마다 1분 이내 도래하는 기한과 이미 지난 기한을 재확인한다. Redis가 중단되면 복구 전까지 시간 전이가 지연될 수 있다. 별도로 서버 시작 시와 30초마다 MySQL에서 종료한 지 7일이 지난 CLOSED 방을 최대 100개씩 점검한다. 예약이 없거나 Redis가 중단돼도 메시지를 파기하며 삭제 직전에 상태와 기한을 다시 검사한다. 만료 시각 없이 닫은 예비 대화방에는 티켓의 이벤트 날짜와 트랙별 종료 시각을 적용한다. 서버 종료 시 진행 중인 타이머와 파기, 기한 복구를 기다린 뒤 DB 연결을 닫는다.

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
