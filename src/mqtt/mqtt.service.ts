import { Injectable, Logger } from '@nestjs/common';
import type { MsgType } from '../generated/prisma/client';

/** MQTT로 브로드캐스트되는 채팅 메시지 페이로드 계약 */
export interface ChatMessagePayload {
  type: 'CHAT_MESSAGE';
  roomId: string;
  messageId: string;
  senderId: string | null;
  msgType: MsgType;
  content: string;
  createdAt: string;
}

/**
 * MQTT 발행 서비스 — 브로커 연동 구현은 issue #25.
 *
 * 계약(지금 확정, 바뀌지 않음):
 *   - 토픽: `couple/{roomId}/chat` — roomId는 payload에서만 취함(단일 소스)
 *   - QoS 1
 *   - 순서: REST 저장 → 서버 검증 → RDB insert → publish()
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

  publish(payload: ChatMessagePayload): Promise<void> {
    // TODO(#25): mqtt 브로커 연결 + QoS 1 publish + 클라이언트 직접 publish 차단(ACL)
    this.logger.debug(
      `[stub] publish ${this.topicFor(payload.roomId)} ` +
        `message=${payload.messageId} msgType=${payload.msgType} sender=${payload.senderId}`,
    );
    return Promise.resolve();
  }
}
