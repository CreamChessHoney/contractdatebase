# 오늘만 계약연애소 (oneul)

시즌 한정 팝업(2026-12-24 ~ 12-25) — 1일 계약 연애 & 2인 혜택 공유 PWA의 백엔드.

`users → tickets → applications → chat_rooms`를 축으로, 2단계 매칭(예비 대화 → 최종 계약)과
세션 상태 머신(`PRE_CHAT → ... → CLOSED`)을 단일 MySQL 데이터베이스로 표현한다.
스키마는 `final.md §7 RDB 테이블 명세`와 ERD를 기준으로 한다.

**[운영 준비와 담당자 체크리스트](docs/launch.md)** · [실시간 구독](docs/mqtt.md) · [매칭과 만료](docs/matching.md) · [신고 운영](docs/admin-reports.md)

## 기술 스택

| 구분 | 선택 | 비고 |
|---|---|---|
| Framework | NestJS 11 | 모듈 구조, DI, 가드/파이프 |
| ORM | Prisma 7 | `prisma.config.ts` + driver adapter(`@prisma/adapter-mariadb`) 방식. schema의 `url` 필드 미사용 |
| DB | MySQL 8.4 | ENUM/JSON/AUTO_INCREMENT 그대로 사용 |
| Cache/Queue | Redis 7 | BullMQ 세션 상태 타이머와 재시작 복구 |
| Auth | 카카오 OAuth + JWT | 인가 코드 교환, 앱·회원번호 검증, Redis 세션 갱신과 로그아웃 |
| 실시간 전송 | Mosquitto MQTT 5 | 방별 읽기 권한, 채팅과 세션 알림, WSS |

## 디렉토리 구조

```
oneul/
├── docker-compose.yml        # MySQL 8.4 + Redis 7 + 선택형 MQTT
├── compose.production.yml    # API, DB, Redis, MQTT, 마이그레이션, HTTPS/WSS
├── ops/                      # 환경 파일 생성, 백업 및 복원 검증
├── prisma.config.ts          # Prisma CLI 설정 (datasource url, migrations path)
├── prisma/
│   ├── schema.prisma         # ERD 7테이블 + 12개 ENUM
│   └── migrations/
├── src/
│   ├── main.ts               # /api 글로벌 prefix, ValidationPipe, CORS
│   ├── app.module.ts         # Config · Jwt(global) · Prisma · Auth · Users
│   ├── generated/prisma/     # prisma generate 산출물 (gitignore)
│   ├── prisma/
│   │   ├── prisma.module.ts  # @Global
│   │   └── prisma.service.ts # DATABASE_URL 파싱 → PrismaMariaDb adapter
│   ├── auth/
│   │   ├── auth.controller.ts    # 카카오 로그인, 개발 로그인, 갱신, 로그아웃
│   │   ├── auth.service.ts       # upsert + JWT 발급 + serializeUser(BigInt→string)
│   │   ├── kakao.service.ts      # 토큰 정보와 카카오 회원 일치 검증
│   │   ├── track.util.ts         # 만 나이/연령대 → HIGH_SCHOOL|ADULT
│   │   ├── jwt-auth.guard.ts     # Bearer 검증 → req.user { userId, track }
│   │   ├── current-user.decorator.ts
│   │   └── dto/                  # kakao-login, dev-login
│   └── users/
│       ├── users.controller.ts   # GET/PATCH /users/me (JwtAuthGuard)
│       ├── users.service.ts      # adultRole은 ADULT 트랙만 허용
│       └── dto/update-me.dto.ts
└── .env                      # DATABASE_URL, JWT_SECRET, ENABLE_DEV_AUTH
```

## 인증과 트랙

1. `POST /api/auth/kakao/start`에서 받은 URL로 이동한다. 등록한 리다이렉트 주소에서 같은 브라우저로 `code`와 `state`를 `POST /api/auth/kakao/code`로 전송한다. 두 요청 모두 쿠키를 포함한다.
2. 서버는 카카오 액세스 토큰의 앱 ID·회원번호·만료를 확인하고 회원을 조회하거나 생성한다. 토큰을 이미 받은 경우 `POST /api/auth/kakao`도 지원한다.
3. 한국 시간으로 만 19세부터 `ADULT`다. 생년 정보 없이 성인이 확실한 연령대만 확인되는 경우에도 `ADULT`를 부여한다. `15~19`만 제공되거나 연령을 판단할 수 없으면 403을 반환한다. 기존 트랙과 다른 경우 운영 확인이 필요하다.
4. 첫 가입에 성별 정보가 없으면 `gender`를 함께 보낸다. 선택 배지는 `verifyEmail`로 신청하며 카카오가 인증한 허용 도메인만 인정한다.
5. 기본 15분짜리 JWT와 1회용 갱신 토큰을 발급한다. 세션은 최대 7일이다. 모든 사용자 요청은 Redis 세션과 트랙을 검증한다. 배포 전 발급된 구형 JWT는 다시 로그인해야 한다.

### 트랙별 조회

- `JwtAuthGuard`가 사용자 ID와 트랙을 검증한다. 인증 요청에서 주입받은 `PrismaService`는 기존 WHERE에 트랙 조건을 AND로 결합한다. 서비스의 소유자·참여자 검사도 유지한다.
- `User`와 `Ticket`은 track을 직접 비교하고 지원서·채팅·신고·원장은 관련 티켓과 사용자까지 검사한다. 목록과 건수, 중첩 select/include, 트랜잭션에도 적용된다.
- 인증 요청의 페이지 조회는 `where: { id: { lt: lastId } }, orderBy: { id: 'desc' }, take: limit + 1`처럼 ID 범위를 사용한다. Prisma의 `cursor` 기준 행과 관계의 `_count` 정렬에는 트랙 조건을 붙일 수 없어 중첩 목록에서도 거절한다. 일반 정렬과 트랙으로 제한한 `groupBy` 집계는 사용할 수 있다.
- 사용자 JWT 문맥에서는 raw SQL과 생성·upsert에 딸린 관계 조회를 거절한다. 생성할 때는 외래 키의 소유권과 트랙을 서비스에서 먼저 확인하고 관련 데이터는 별도로 읽는다. 모델이나 관계를 추가할 때 `src/prisma/track.ts`의 관계 목록과 검사 조건도 갱신한다.
- 로그인, 별도 운영자 인증, 백그라운드 작업에는 사용자 JWT가 없다. 사용자 API에는 반드시 `JwtAuthGuard`를 적용한다.

## DB 스키마 (7 테이블)

| 테이블 | 역할 | 핵심 제약 |
|---|---|---|
| `users` | 회원 | `kakao_id` UQ, `track` ENUM(고딩/성인 격리), `manner_score` |
| `tickets` | 1일 커플 미션 모집 | `host_id` FK, `track` 방장 상속, `pre_questions` JSON |
| `applications` | 지원서 (2단계 매칭 1단계) | `answers` JSON, `PENDING→CHATTING→CONFIRMED/CLOSED` |
| `chat_rooms` | 예비 대화방 = 정식 세션 | `application_id` UQ (1:1), `session_state` 상태 머신, `host/guest_vote` |
| `chat_messages` | 세션 메시지 | `sender_id` NULL = SYSTEM, 종료 후 7일 내 파기 정책 |
| `reports` | 세션 단위 신고 | reporter/target 모두 users 참조 |
| `ledger` | 정산 원장 (차기 시즌) | `idempotency_key` UQ, 스키마만 선정의 |

예비 대화 승인과 계약 확정, 상태 전이, 기한 복구, 점수 및 파기 정책은
[매칭과 세션 만료](docs/matching.md)에 정리했다. 실시간 계약 메시지를 받으려면
[MQTT 브로커](docs/mqtt.md)를 별도로 시작한다.

## API

| Method | Path | Auth | 설명 |
|---|---|---|---|
| GET | `/api/health/live`, `/api/health/ready`, `/api/health/mqtt` | - | 프로세스, DB·Redis, MQTT를 개별 점검 |
| POST | `/api/auth/kakao/start` | - | 인가 URL과 브라우저 확인용 HttpOnly 쿠키 |
| POST | `/api/auth/kakao/code` | 쿠키 | `{ code, state, nickname?, gender?, verifyEmail? }` → `{ accessToken, refreshToken, user }` |
| POST | `/api/auth/kakao` | - | `{ accessToken, nickname?, gender?, verifyEmail? }` → 같은 로그인 응답 |
| POST | `/api/auth/refresh` | - | `{ refreshToken }` → 새 토큰 한 쌍 |
| POST | `/api/auth/logout` | JWT | 현재 세션과 구독권 폐기, 204 |
| POST | `/api/auth/dev` | - | 개발용 로그인 (`ENABLE_DEV_AUTH=true` 필요) |
| GET | `/api/users/me` | JWT | 내 프로필 |
| PATCH | `/api/users/me` | JWT | `nickname`, `adultRole`(ADULT만) 수정 |
| POST | `/api/tickets` | JWT | 2026-12-24 또는 2026-12-25 티켓 발행, 사전 질문 최대 3개 |
| GET | `/api/tickets` | JWT | 같은 트랙 목록 (`status`, `eventDate`, `region` 필터) |
| GET | `/api/tickets/:id` | JWT | 상세 및 지원 수 `applicationCount` |
| PATCH | `/api/tickets/:id/cancel` | 방장 JWT | OPEN 티켓 취소 및 연결된 지원·예비 대화 종료 |
| POST | `/api/tickets/:id/applications` | 지원자 JWT | 질문별 O/X `answers`와 50자 이내 `message` 제출 |
| GET | `/api/tickets/:id/applications` | 방장 JWT | 티켓에 들어온 지원서 목록 |
| GET | `/api/applications/me` | 지원자 JWT | 내 지원 현황 |
| POST | `/api/applications/:id/accept-chat` | 방장 JWT | 예비 대화 승인 및 방 생성 |
| POST | `/api/applications/:id/close` | 참여자 JWT | 지원서와 연결된 예비 대화 종료 |
| POST | `/api/applications/:id/confirm` | 방장 JWT | 계약 확정 및 나머지 지원 마감 |
| GET | `/api/chat-rooms` | JWT | 내가 참여한 방 목록 |
| GET | `/api/chat-rooms/:id` | 참여자 JWT | 세션 상태, 본인 체크인·투표 여부, 기한, 패스, 상대 프로필 |
| POST | `/api/chat-rooms/:id/subscription` | 참여자 JWT | 방 전용 MQTT 읽기 자격 발급 |
| DELETE | `/api/chat-rooms/:id/subscription` | 참여자 JWT | 이 로그인에서 발급한 해당 방의 구독권 전체 회수 |
| GET | `/api/chat-rooms/:id/messages` | 참여자 JWT | 최신순 메시지. 다음 페이지의 `cursor`에 `nextCursor` 사용. `limit`은 1~100, 기본 30 |
| POST | `/api/chat-rooms/:id/messages` | 참여자 JWT | `{ content }` 저장 후 MQTT 발행 |
| POST | `/api/chat-rooms/:id/check-in` | 참여자 JWT | 본인 도착 기록. 양쪽 모두 도착하면 세션 활성화 |
| POST | `/api/chat-rooms/:id/vote` | 참여자 JWT | `vote`에 `END` 또는 `EXTEND` 제출 |
| POST | `/api/chat-rooms/:id/reports` | 참여자 JWT | `{ reason }`으로 상대 신고 |
| GET | `/api/admin/reports` | 운영자 토큰 | 미처리 신고 목록 |
| PATCH | `/api/admin/reports/:id` | 운영자 토큰 | 처리 시각 기록 |

응답의 ID는 문자열이다. [신고 운영 API](docs/admin-reports.md)는 별도의 `ADMIN_TOKEN`을 사용한다.

## 실행

Node 24 이상과 Docker Compose를 사용한다. 처음 실행할 때 `.env.example`을 `.env`로 복사하고 `JWT_SECRET`을 채운다. 로컬 개발 로그인이 필요하면 `ENABLE_DEV_AUTH=true`로 지정한다. [실시간 구독](docs/mqtt.md)을 사용하려면 MQTT 비밀번호 두 개도 설정한다.

```bash
npm ci
docker compose up -d mysql redis
npx prisma generate
npx prisma migrate deploy
npm run start:dev
```

```bash
curl -X POST localhost:3000/api/auth/dev -H 'Content-Type: application/json' \
  -d '{"kakaoId":"test-1","nickname":"테스터","gender":"M","birthyear":"1995","birthday":"0101"}'
```

## 테스트

```bash
npm ci
npm run test:qa
sh test/mqtt-restart.sh
```

`test:qa`는 임시 MySQL·Redis와 고정 ACL 및 동적 권한용 Mosquitto 두 개를 임의의 루프백 포트에 실행한다. 마이그레이션과 타입 검사, ESLint, 빌드, 단위·E2E 테스트 후 해당 컨테이너만 정리한다. 카카오 응답은 테스트에서 모의 처리한다.

수동으로 `npm run test:e2e -- --runInBand`를 실행한다면 `oneul_test_`로 시작하는 전용 MySQL DB와 Redis 7, `JWT_SECRET`이 필요하다. 전용 브로커 변수가 없으면 MQTT 테스트는 건너뛴다. 운영 DB, 운영 브로커, 개발자용 구독자 파일을 테스트에 사용하지 않는다.
