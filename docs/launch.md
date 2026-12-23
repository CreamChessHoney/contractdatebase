# 12월 24~25일 백엔드 출시 체크리스트

백엔드 저장소에서 단일 서버로 실행하는 절차다. 프론트 배포, 카카오 콘솔 변경, 운영 인프라 생성은 별도 작업이다.

## 담당자가 결정하거나 입력할 것

- [ ] 운영 서버와 API 호스트명을 정한다. 예를 들어 웹은 `app.example.com`, API는 `api.example.com`을 사용한다. 웹과 API를 같은 사이트의 HTTPS 호스트로 두어야 로그인용 `SameSite=Lax` 쿠키가 전달된다.
- [ ] [카카오 로그인 설정](https://developers.kakao.com/docs/ko/kakaologin/prerequisite)에서 로그인을 활성화한다. REST API 키의 리다이렉트 URI에 **웹이 인가 코드를 받는 정확한 주소**를 등록한다. `/api/auth/kakao/code`는 웹이 POST하는 API다.
- [ ] 닉네임, 성별, 출생 연도·생일·연령대의 동의 항목과 권한을 확인한다. 배지가 필요하면 카카오계정 이메일 동의 항목과 허용 도메인을 정한다. 실제 제공되는 항목은 앱 권한과 사용자 동의에 달려 있다. [카카오 사용자 정보 명세](https://developers.kakao.com/docs/ko/kakaologin/rest-api)
- [ ] 학생 트랙의 참가 기준과 연령 판정이 바뀐 기존 회원의 처리 방침을 정한다. 서버의 만 19세 경계는 재학·본인 인증을 보장하지 않는다. 별도의 최소 가입 연령 규칙은 정의되어 있지 않다. 카카오 정보만으로 참가 자격을 증명할 수 없다면 해당 트랙 공개 전 추가 확인 절차가 필요하다.
- [ ] 아래 6개 운영 설정을 채우고 생성된 서버 키를 비밀 저장소에 보관한다. 운영자 신고 담당자에게만 `ADMIN_TOKEN`을 제공한다.
- [ ] 프론트에서 로그인·토큰 갱신·방 조회·구독을 연결한 뒤 테스트 계정 두 개와 실제 기기로 아래 출시 전 점검을 수행한다.

## 무료 인프라 선택

현재 구조에는 NestJS와 BullMQ 워커, MySQL 8.4, Redis 7, Mosquitto가 계속 실행되는 서버가 필요하다. 이 저장소의 운영용 구성은 Caddy가 HTTPS와 WSS를 함께 처리한다.

- **우선 검토** · [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)의 홈 리전에서 `VM.Standard.A1.Flex` 한 대에 2 OCPU·12GB RAM, 부팅 볼륨 50GB로 시작한다. 기존 사용량까지 포함해 콘솔에서 무료 적용 여부를 확인한다. A1은 용량 부족으로 생성이 어려울 수 있고 유휴 VM은 회수될 수 있다. 한국에서 선택할 경우 서울 리전의 가용성을 먼저 확인한다. 단일 VM은 장애 시 전체 서비스가 중단되므로 백업은 별도 보관한다.
- **기존 서버나 상시 가동 PC가 있는 경우** · [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/)은 고정 호스트명을 통해 기존 서버를 공개할 수 있다. 외부에 노출할 경로는 `/api/*`와 WebSocket용 `/mqtt`다. 터널은 실행 서버를 대체하지 않는다. 터널 모드에서는 원본 서버 포트 제한, 프록시의 신뢰 범위와 실제 사용자 IP 전달을 별도 검증한다. [Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)은 테스트용 임시 주소이므로 카카오 운영 주소로 사용하지 않는다.
- [무료 Workers](https://developers.cloudflare.com/workers/platform/limits/)는 요청당 CPU 10ms와 일 10만 요청의 제한이 있다. [Cloudflare Containers](https://developers.cloudflare.com/containers/platform/pricing/)는 유료 Workers 플랜부터 제공된다. 이 Docker 구성을 무료 Workers에 그대로 배포할 수 없다.

서버가 무료여도 새 도메인, 초과 트래픽, 외부 백업 저장 공간에 별도 비용이 생길 수 있다. 요금과 한도는 생성 직전에 다시 확인한다.

## 단일 VM 실행

Docker와 Compose v2, OpenSSL을 준비한다. DNS에서 API 호스트를 VM의 공인 IP로 연결하고 인바운드는 80·443/TCP만 공개한다. SSH는 관리 IP로 한정한다. 기본 설정은 [Caddy 자동 HTTPS](https://caddyserver.com/docs/automatic-https/)로 직접 인증서를 받는 경로다. Cloudflare DNS를 쓴다면 첫 확인은 DNS 전용으로 진행한다.

```sh
./ops/init-env.sh
```

처음 한 번만 실행한다. `.env.production`을 파일 권한 600으로 만들고 MySQL·JWT·신고 관리자·MQTT 발행 및 관리 키를 따로 생성한다. 기존 파일은 덮어쓰지 않는다. 아래 예시 중 실제 키는 서버의 파일에만 입력한다.

| 설정 | 입력값 |
|---|---|
| `API_HOST` | `api.example.com`처럼 프로토콜과 경로가 없는 DNS 이름 |
| `CORS_ORIGINS` | `https://app.example.com`처럼 경로와 끝 슬래시가 없는 HTTPS 출처. 여러 개면 쉼표로 구분 |
| `KAKAO_APP_ID` | 카카오 앱의 숫자 ID |
| `KAKAO_REST_API_KEY` | 해당 앱의 REST API 키 |
| `KAKAO_CLIENT_SECRET` | 해당 REST API 키의 로그인용 클라이언트 시크릿 |
| `KAKAO_REDIRECT_URI` | `https://app.example.com/auth/kakao/callback`처럼 콘솔에 등록한 웹 주소 |

`KAKAO_BADGE_DOMAINS`는 선택이다. 비우면 배지를 발급하지 않는다. 사용 시 `school.ac.kr,company.example`처럼 학교와 회사의 실제 도메인만 열거한다. 하위 도메인은 별도 등록한다. 카카오가 현재 유효하고 인증됐다고 반환한 메일만 대상이다. 이메일 원문은 DB에 저장하지 않는다. 이 배지는 해당 메일의 인증 여부만 나타낸다.

셸에 남은 환경변수는 Compose 파일의 설정에 우선할 수 있다. 운영 전용 셸을 사용하고 출력에 키가 포함되는 `docker compose config` 대신 `config -q`로 검사한다.

```sh
oneul_compose() {
  docker compose --env-file .env.production -f compose.production.yml "$@"
}
oneul_compose config -q
oneul_compose up -d --build
oneul_compose ps -a
oneul_compose logs --tail=30 migrate
```

`migrate`의 종료 코드 0과 `api`, `mysql`, `redis`의 healthy 상태를 확인한다. MySQL·Redis·MQTT TCP 포트와 Nest 포트는 외부에 게시하지 않는다. 기본 Docker 네트워크 대역이 다른 네트워크와 겹치면 `EDGE_SUBNET`, `EDGE_POOL`, `EDGE_PROXY_IP`를 함께 바꾼다. 프록시 IP는 대역 안에서 자동 할당 풀 밖에 둔다. API는 이 프록시에서 들어온 전달 헤더만 신뢰한다.

```sh
base=https://api.example.com
curl -fsS "$base/api/health/live"
curl -fsS "$base/api/health/ready"
curl -fsS "$base/api/health/mqtt"
```

세 경로 모두 정상일 때 `{"status":"ok"}`다. `live`는 프로세스, `ready`는 MySQL과 Redis, `mqtt`는 발행과 동적 관리를 검사한다. 503, 응답 지연, 디스크 용량과 인증서 상태에 알림을 설정한다. 카카오 앱 설정과 실제 로그인은 별도 검증한다.

## 웹에서 사용할 계약

1. `POST /api/auth/kakao/start`의 `authorizationUrl`로 이동한다. 리다이렉트된 웹이 `code`와 `state`를 읽어 같은 브라우저에서 `POST /api/auth/kakao/code`로 보낸다. 두 요청 모두 `credentials: 'include'`가 필요하다. 인증 상태는 5분간 한 번만 사용할 수 있다. 실패 후에는 처음부터 시작한다. 서버가 지정한 리다이렉트 URI만 사용한다.
2. 첫 가입 시 카카오에서 성별을 받지 못하면 `gender`에 `M` 또는 `F`를 함께 보낸다. 배지는 `verifyEmail: true`로 신청하고 `false`로 해제한다. 자격이 사라지면 다음 정상 로그인에서 해제된다. 연령 정보 부족·만 19세 판정 불가·기존 트랙 불일치는 403이다. 음력 날짜를 양력 생일로 계산하지 않는다.
3. 인증 요청에는 `Authorization: Bearer <accessToken>`을 사용한다. 401이면 한 번에 한 요청만 `POST /api/auth/refresh`로 `refreshToken`을 교환하고 새 토큰 두 개를 함께 교체한다. 재사용·만료 시 재로그인한다. 503은 나중에 재시도한다. `POST /api/auth/logout`은 현재 세션만 폐기한다. 토큰·인가 코드·쿠키·채팅 원문을 로그에 남기지 않는다.
4. `GET /api/chat-rooms/:id`에서 `hasCheckedIn`, `hasVoted`, `checkInOpensAt`, `checkInDeadline`, `voteDeadline`, `passActive`를 읽는다. 실제 기한은 서버 응답을 따른다. 실시간 [구독권 발급과 복구](mqtt.md)는 별도 절차를 따른다.
5. 60초당 기본 제한은 IP별 로그인 관련 요청 30회, 갱신 60회, 사용자별 메시지 60회, 구독 발급·해제 합산 12회다. 429 응답의 `Retry-After` 초만큼 기다린다.

기본 JWT 수명은 15분이다. `JWT_EXPIRES_IN`은 정수 초 또는 `15m`, `1h` 같은 형식이다. 갱신해도 최초 7일의 세션 기한은 늘어나지 않는다. 학생 세션은 성인 경계 전에 종료된다. 로그인 세션이 없는 구형 JWT와 Redis 재시작 전 세션은 다시 로그인해야 한다.

## 출시 전 확인

- 카카오 실제 계정 두 개로 동의·거부·로그아웃·재로그인과 성인·학생 트랙 분리를 확인한다. HTTP 정상 응답만으로 실제 카카오 설정이 검증되지는 않는다.
- 티켓 날짜는 한국 시간 2026년 12월 24~25일이다. 지원 → 예비 채팅 → 계약 → 양측 체크인 → 패스 → 투표 시작 → 연장 또는 종료를 두 기기에서 확인한다. 마감과 파기 시간은 [세션 명세](matching.md)를 따른다.
- 앱 복귀 후 누락 메시지와 마감 시각을 다시 조회한다. 방 외부 구독이 차단되는지, 로그아웃 및 방 종료 후 재연결이 거절되는지 확인한다.
- 운영자의 [신고 조회 및 처리](admin-reports.md), 장애 알림 수신, 백업 복원 검증을 확인한다. 개발 로그인은 운영에서 404여야 한다.

## 백업과 복원 점검

스키마 변경과 동시에 실행하지 않는다. 새 버전을 배포하기 전에 저장소 루트에서 실행한다.

```sh
archive=$(./ops/backup.sh)
./ops/verify-backup.sh "$archive"
```

`backups/`에 권한 600의 gzip 파일을 만든다. **메시지 파기 정책을 위해 `chat_messages`의 행은 백업에서 제외한다. 복구해도 이전 대화 본문은 돌아오지 않는다.** 테이블 구조와 회원, 티켓, 세션, 지원, 신고, 원장, 마이그레이션 기록을 포함한다. 단일 서버 예시는 MySQL 바이너리 로그를 비활성화하므로 최신 백업 이후 시점까지 복구할 수 없다. 파일은 압축만 되어 있으므로 접근을 제한하고 암호화된 별도 저장소에 보관한다.

검증 명령은 네트워크가 없는 임시 MySQL을 새로 띄워 복원하고 테이블 무결성과 마이그레이션, 채팅 행 제외를 확인한 뒤 해당 컨테이너만 삭제한다. 운영 복구 시 새 DB에서 먼저 점검하고 트래픽을 전환한다. 기존 데이터 볼륨은 검증 전까지 보존한다. 운영 서버에서 `down -v`를 실행하지 않는다.
