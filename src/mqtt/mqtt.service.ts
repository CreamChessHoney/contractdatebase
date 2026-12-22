import { Injectable, Logger } from '@nestjs/common';

/**
 * MQTT로 브로드캐스트되는 채팅 메시지 페이로드 계약.
 * sender_id 규칙(DB와 동일): SYSTEM/CONTRACT 메시지는 senderId=null,
 * 일반 TEXT는 발신 유저 id — 조합이 어긋난 페이로드는 컴파일 타임에 거절된다.
 */
export type ChatMessagePayload = {
  type: 'CHAT_MESSAGE';
  roomId: string;
  messageId: string;
  content: string;
  createdAt: string;
} & (
  | { msgType: 'TEXT'; senderId: string }
  | { msgType: 'SYSTEM' | 'CONTRACT'; senderId: null }
);

/**
 * MQTT 발행 서비스 — 브로커 연동 구현은 issue #25.
 *
 * 계약(지금 확정, 바뀌지 않음):
 *   - 토픽: `couple/{roomId}/chat` — roomId는 payload에서만 취함(단일 소스)
 *   - QoS 1
 *   - 순서: REST 저장 → 서버 검증 → RDB **커밋 후** publish()
 *     (트랜잭션 안에서 insert 성공 직후 호출하면 롤백된 메시지를
 *     방에 브로드캐스트하게 된다)
 *   - 반환값: best-effort. 호출자는 resolve를 '발행 요청 접수'로만 해석하고
 *     reject 시에는 메시지는 이미 저장됐으니 삭제하지 않는다
 *     (실시간 전달 실패 분의 재전달은 #25에서 outbox/재시도로 처리)
 *
 * 메시지 전송 엔드포인트(issue #28)는 insert 성공 후 이 메서드만 호출하면 됨.
 * 실제 브로커 연결/재시도/ACL은 내부 구현이라 여기선 로그만 남긴다.
 * 주의: 메시지 원문(content)은 로그에 남기지 않는다 — 파기 정책상
 * DB에서 삭제돼도 로그에 잔류하면 안 되므로 식별자만 기록.
 */
@Injectable()
export class MqttService {
  private readonly logger = new Logger(MqttService.name);

  topicFor(roomId: string | bigint): string {
    return `couple/${roomId}/chat`;
  }

  /**
   * 메시지를 세션 구독자에게 브로드캐스트한다. DB 커밋 이후에만 호출할 것.
   * best-effort — reject돼도 메시지는 저장된 상태로 유지한다.
   */
  publish(roomId: string | bigint, payload: ChatMessagePayload): Promise<void>;
  publish(payload: ChatMessagePayload): Promise<void>;
  publish(
    room: string | bigint | ChatMessagePayload,
    data?: ChatMessagePayload,
  ) {
    const payload = typeof room === 'object' ? room : data;
    if (
      !payload ||
      (typeof room !== 'object' && String(room) !== payload.roomId)
    ) {
      return Promise.reject(new Error('Room mismatch'));
    }
    // TODO(#25): mqtt 브로커 연결 + QoS 1 publish + 클라이언트 직접 publish 차단(ACL)
    this.logger.debug(
      `[stub] publish ${this.topicFor(payload.roomId)} ` +
        `message=${payload.messageId} msgType=${payload.msgType} sender=${payload.senderId}`,
    );
    return Promise.resolve();
  }
}
