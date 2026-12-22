# 채팅 실시간 발행

`MqttService.publish(roomId, payload)`는 REST 요청 검증과 RDB 커밋이 끝난 뒤 호출한다. 기존 `publish(payload)` 호출도 유지한다. 두 ID가 다르면 연결 전에 거절한다. 토픽은 `couple/{roomId}/chat`이고 QoS 1, retain=false다. 구독자는 messageId로 중복을 제거한다.

연결과 PUBACK 대기 시간은 각각 최대 3초다. 실패는 호출자에게 전달하고 다음 발행에서 다시 연결한다. 이미 저장한 메시지는 DB에 유지하며 실시간 수신을 놓친 클라이언트는 REST 목록에서 복구한다. 서비스는 원문을 로그에 기록하지 않는다.

## 로컬 브로커

`MQTT_PASSWORD`는 서버 전용이다. 방 번호를 사용자 이름으로 쓰는 구독자는 자기 방에만 읽기 권한이 있다. 비밀번호 파일은 git에서 제외한다. 아래 예시는 **새 로컬 환경**에 1번 방을 등록한다.

```sh
export MQTT_PASSWORD=$(openssl rand -hex 32)
export MQTT_TEST_ROOM_PASSWORD=$(openssl rand -hex 32)
docker run --rm --entrypoint mosquitto_passwd -v "$PWD/mosquitto:/cfg" eclipse-mosquitto:2 \
  -b -c /cfg/subscribers 1 "$MQTT_TEST_ROOM_PASSWORD"
docker compose up -d mqtt
```

방 추가 시 기존 파일을 덮어쓰는 `-c`를 빼고 새 방 번호와 별도 비밀번호를 사용한다. 파일 변경 후 `docker compose restart mqtt`로 다시 읽는다. 파일이 없으면 서버만 연결할 수 있다.

- MQTT 5 서버 연결은 `mqtt://127.0.0.1:1883`, 브라우저는 `ws://127.0.0.1:9001/mqtt`를 사용한다.
- 로컬 Compose는 루프백에만 바인딩한다. 외부 환경에는 TLS를 적용하고, 방 참여자에게만 해당 방의 구독 자격을 발급·회수해야 한다. 이 초기 구성의 계정 등록은 수동이다.
- 브로커 테스트는 위 환경에서 `npm run test:e2e -- --runInBand --runTestsByPath test/mqtt.e2e-spec.ts`를 실행한다. `MQTT_TEST_READER_URL=ws://127.0.0.1:9001/mqtt`를 추가하면 WebSocket 경로를 검증한다.
