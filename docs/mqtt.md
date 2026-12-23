# 채팅과 세션 알림

채팅의 원본은 MySQL에 있다. 참여자는 REST로 메시지를 보내고 서버가 커밋한 뒤 MQTT 5로 발행한다. 브로커 장애 중에도 저장에 성공하면 REST 요청은 성공한다. 재연결 시 방 상세와 메시지 목록을 다시 읽고 `messageId`로 중복을 제거한다. 전송은 QoS 1, `retain=false`다.

## 동적 구독권

1. `POST /api/chat-rooms/:id/subscription`에 사용자 Bearer JWT를 보낸다. 서버는 트랙, 참여자, 방과 티켓의 상태, 로그인 세션을 확인한다.
2. 201 응답의 `username`, `password`, `clientId`를 그대로 사용해 `wss://<API_HOST>/mqtt`에 MQTT 5로 접속한다. `clean=true`와 재연결 시 재발급을 권장한다. 서버의 `MQTT_PASSWORD`, `MQTT_ADMIN_PASSWORD`를 브라우저에 전달하지 않는다.
3. `topic`과 `sessionTopic`을 필요한 만큼 구독한다. 발행, 와일드카드 및 다른 방 구독은 거절된다.
4. `expiresAt` 이전에 새 자격을 요청하고 이전 소켓을 닫는다. 유효기간은 최대 10분이며 JWT 또는 로그인 세션이 먼저 끝나면 그 시점까지다. 브로커가 재시작되면 기존 자격은 사용할 수 없다.
5. 방에서 나갈 때 `DELETE /api/chat-rooms/:id/subscription`을 호출하면 해당 로그인에서 그 방에 발급받은 모든 자격이 회수된다. 204는 성공, 503은 재시도 대상이다. 상대방과 다른 기기의 로그인은 유지된다.

| 키 | 예시 또는 의미 |
|---|---|
| `username`, `clientId`, `password` | 이번 발급 건에서만 사용하는 임시 값 |
| `topic` | `couple/21/chat` |
| `sessionTopic` | `couple/21/session` |
| `qos` | `1` |
| `expiresAt` | UTC ISO 8601 시각 |

`CHAT_MESSAGE`는 `roomId`, `messageId`, `content`, `createdAt`, `msgType`, `senderId`를 포함한다. 계약 메시지의 발신자는 `null`이다. 채팅 발행 함수는 `publish(roomId, payload)`와 `publish(payload)`를 지원한다.

`SESSION_CHANGED`는 양측 체크인 완료, 투표 시작, 상호 연장 확정 때 전달된다. `roomId`, `sessionState`, `voteDeadline`만 포함하며 투표 시작 외에는 `voteDeadline`이 `null`이다. 개인별 선택과 제출 여부는 노출하지 않는다. 알림은 상태를 다시 읽으라는 신호다. 연결 단절·중복·지연이 가능하므로 화면 복귀와 연결 복구 때 `GET /api/chat-rooms/:id`로 확인한다. 앱을 닫았을 때의 OS 푸시 기능은 별도다.

## 회수와 장애

- `CLOSED`·`NO_SHOW`·티켓 취소는 관련 방의 권한을 회수하고, 로그아웃은 해당 세션의 권한을 회수한다. 발급 후 재검사도 수행한다.
- 만료 타이머 외에 시작 시와 15초 간격으로 브로커 목록을 MySQL·Redis와 비교한다. 관리 연결이 끊기면 실제 소켓 종료가 늦을 수 있다. 동적 모드에서는 새 내용을 발행하기 전에도 권한을 검사하며 검증 실패 시 발행을 건너뛴다. 장애 중 누락된 본문은 REST로 복구한다.
- 브로커와 앱은 환경별로 분리한다. 서로 다른 DB 또는 Redis 네임스페이스에서 같은 관리용 브로커를 공유하면 안 된다. `backend`는 두 종류의 방 토픽에만 발행하며 `access-manager`는 Mosquitto의 [동적 보안 관리](https://mosquitto.org/documentation/dynamic-security/) 제어 채널을 사용한다. 두 비밀번호는 다르게 생성한다.
- `GET /api/health/mqtt`는 발행 연결과 관리 요청을 검사한다. 비활성·장애 시 503이다. 실시간 전송 장애와 API 저장소 장애는 별도로 감시한다.

## 로컬 실행

`.env`에 `MQTT_PASSWORD`, `MQTT_ADMIN_PASSWORD`를 각각 `openssl rand -hex 32`로 생성해 지정한 뒤 `docker compose up -d mqtt`를 실행한다. 서버 주소 기본값은 `mqtt://127.0.0.1:1883`이며 로컬 WebSocket 주소는 `ws://127.0.0.1:9001/mqtt`다. 설정 변경 후 `docker compose up -d --force-recreate mqtt`와 앱 재시작을 수행한다. `npm run test:qa`가 두 종류의 전용 테스트 브로커까지 준비한다.

## 기존 고정 ACL의 로컬 회귀 테스트

`MQTT_ADMIN_PASSWORD`가 비어 있는 개발 환경에만 해당한다. 구독권 발급 API는 503이다. 운영에서 MQTT를 사용하면 반드시 두 키를 설정한다.


`MQTT_PASSWORD`는 서버 전용이다. 방 번호를 사용자 이름으로 쓰는 구독자는 자기 방에만 읽기 권한이 있다. 비밀번호 파일은 git에서 제외한다. 아래 예시는 **새 로컬 환경**에 1번 방을 등록한다.

```sh
export MQTT_ADMIN_PASSWORD=
export MQTT_PASSWORD=$(openssl rand -hex 32)
export MQTT_TEST_PUBLISH_PASSWORD="$MQTT_PASSWORD"
export MQTT_TEST_ROOM_PASSWORD=$(openssl rand -hex 32)
docker run --rm --entrypoint mosquitto_passwd -v "$PWD/mosquitto:/cfg" eclipse-mosquitto:2 \
  -b -c /cfg/subscribers 1 "$MQTT_TEST_ROOM_PASSWORD"
docker compose up -d mqtt
```

방 추가 시 기존 파일을 덮어쓰는 `-c`를 빼고 새 방 번호와 별도 비밀번호를 사용한다. 파일 변경 후 `docker compose restart mqtt`로 다시 읽는다. 파일이 없으면 서버만 연결할 수 있다. 이전 컨테이너에 변경된 Compose 구성을 처음 적용할 때는 `docker compose up -d --force-recreate mqtt`로 브로커를 다시 만든다. 시작할 때마다 임시 파일 시스템에 계정과 ACL을 새로 만든다.

`test/mqtt-restart.sh`는 별도 임시 Compose 프로젝트에 구독자를 추가한 뒤 재시작해 기존 방과 새 방의 접속을 확인한다.

- MQTT 5 서버 연결은 `mqtt://127.0.0.1:1883`, 브라우저는 `ws://127.0.0.1:9001/mqtt`를 사용한다.
- 로컬 Compose는 루프백에만 바인딩한다. 수동 계정은 로컬 고정 ACL 회귀 테스트에서만 사용한다.
- 브로커 테스트는 위 환경에서 `npm run test:e2e -- --runInBand --runTestsByPath test/mqtt.e2e-spec.ts`를 실행한다. `MQTT_TEST_READER_URL=ws://127.0.0.1:9001/mqtt`를 추가하면 WebSocket 경로를 검증한다.
