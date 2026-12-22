# 오늘만 계약연애소 (oneul)

시즌 한정 팝업(2026-12-24 ~ 12-25) — 1일 계약 연애 & 2인 혜택 공유 PWA의 백엔드.

`users → tickets → applications → chat_rooms`를 축으로, 2단계 매칭(예비 대화 → 최종 계약)과
세션 상태 머신(`PRE_CHAT → ... → CLOSED`)을 단일 MySQL 데이터베이스로 표현한다.
스키마 원문: `final.md §7 RDB 테이블 명세` / ERD 원페이지(IBM Carbon).

## 기술 스택

| 구분 | 선택 | 비고 |
|---|---|---|
| Framework | NestJS 11 | 모듈 구조, DI, 가드/파이프 |
| ORM | Prisma 7 | `prisma.config.ts` + driver adapter(`@prisma/adapter-mariadb`) 방식. schema의 `url` 필드 미사용 |
| DB | MySQL 8.4 | ENUM/JSON/AUTO_INCREMENT 그대로 사용 |
| Cache/Queue | Redis 7 | BullMQ 세션 상태 타이머와 재시작 복구 |
| Auth | 카카오 OAuth + JWT | 서버는 access token 검증만 수행 (API 키 불필요) |

## 디렉토리 구조

```
oneul/
├── docker-compose.yml        # MySQL 8.4 + Redis 7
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
│   │   ├── auth.controller.ts    # POST /auth/kakao, POST /auth/dev
│   │   ├── auth.service.ts       # upsert + JWT 발급 + serializeUser(BigInt→string)
│   │   ├── kakao.service.ts      # GET /v2/user/me 검증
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

## 인증 & 트랙 설계

```
클라이언트 ── access token ──> POST /api/auth/kakao
                                   │  GET https://kapi.kakao.com/v2/user/me
                                   ▼
                          users upsert (kakao_id UQ)
                          track = resolveTrack()   ← 가입 시 1회 확정, 이후 수정 불가
                                   │
                                   ▼
                          JWT { sub: userId, track }
                                   │
                                   ▼
              모든 인증 API에서 JwtAuthGuard → req.user.track
              → 향후 티켓/매칭 조회 시 WHERE track = ? 강제 주입의 근거
```

- `resolveTrack`: birthyear(YYYY)+birthday(MMDD) → 만 나이 ≥ 19이면 `ADULT`.
  birthyear 미동의 시 `age_range` 하한 ≥ 20이면 `ADULT`. "15~19" 같은 애매한 구간과
  정보 전무 케이스는 보수적으로 `HIGH_SCHOOL`.
- 카카오 성별 미동의 시 400 — 클라이언트가 `gender`를 함께 보내도록 DTO에 열어둠.
- `POST /api/auth/dev`: `ENABLE_DEV_AUTH=true`일 때만 노출되는 로컬 테스트용 로그인
  (카카오 키 없이 동일 upsert+JWT 경로 통과). 운영 배포 전 반드시 false.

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
| POST | `/api/auth/kakao` | - | `{ accessToken, nickname?, gender? }` → `{ accessToken, user }` |
| POST | `/api/auth/dev` | - | 개발용 로그인 (`ENABLE_DEV_AUTH=true` 필요) |
| GET | `/api/users/me` | JWT | 내 프로필 |
| PATCH | `/api/users/me` | JWT | `nickname`, `adultRole`(ADULT만) 수정 |
| POST | `/api/applications/:id/accept-chat` | 방장 JWT | 예비 대화 승인 및 방 생성 |
| POST | `/api/applications/:id/confirm` | 방장 JWT | 계약 확정 및 나머지 지원 마감 |

`user.id`는 BigInt라 응답에서 문자열로 직렬화된다 (`serializeUser`).

## 실행

```bash
docker compose up -d        # MySQL :3306, Redis :6379
npm ci
npx prisma generate
npx prisma migrate deploy   # 저장소에 포함된 마이그레이션 적용
npm run start:dev           # :3000
```

로컬 테스트:

```bash
curl -X POST localhost:3000/api/auth/dev -H 'Content-Type: application/json' \
  -d '{"kakaoId":"test-1","nickname":"테스터","gender":"M","birthyear":"1995","birthday":"0101"}'
```

## 환경변수

| 키 | 설명 |
|---|---|
| `DATABASE_URL` | `mysql://oneul:oneul@localhost:3306/oneul` |
| `JWT_SECRET` | JWT 서명 키 |
| `JWT_EXPIRES_IN` | 기본 `7d` |
| `ENABLE_DEV_AUTH` | `true` 시 `/api/auth/dev` 노출 |
| `PORT` | 기본 3000 |

## 관련 개발 항목

1. Tickets/Applications 모듈 — 티켓 발행, 지원서 제출, 동시 CHATTING ≤ 3 제한
2. 확정 트랜잭션 — CONFIRMED 전환 + 나머지 일괄 CLOSED + 계약서 발급
3. 채팅 — REST 저장 → MQTT `couple/{roomId}/chat` QoS 1 발행
4. 상태 머신 — BullMQ 지연 큐로 체크인/종료/투표 타임아웃 전이
5. 트랙 격리 — JWT `track` 클레임 기반 쿼리 강제 주입 인터셉터
