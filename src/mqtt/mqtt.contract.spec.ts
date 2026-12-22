import { Logger } from '@nestjs/common';
import { MqttService, type ChatMessagePayload } from './mqtt.service';

describe('MQTT 발행 인터페이스', () => {
  const payload: ChatMessagePayload = {
    type: 'CHAT_MESSAGE',
    roomId: '10',
    messageId: '27',
    senderId: null,
    msgType: 'SYSTEM',
    content: 'test',
    createdAt: '2026-12-24T00:00:00Z',
  };
  it('방 번호가 본문과 다르면 발행 전에 거절한다', async () => {
    const mqtt = new MqttService();
    await expect(mqtt.publish(11n, payload)).rejects.toThrow('Room mismatch');
  });
  it('두 호출 규약으로 같은 방에 발행하고 본문을 기록하지 않는다', async () => {
    const debug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => {});
    try {
      const mqtt = new MqttService();
      await mqtt.publish(payload);
      await mqtt.publish(10n, payload);
      expect(debug).toHaveBeenCalledTimes(2);
      for (const [line] of debug.mock.calls) {
        expect(line).toContain('couple/10/chat');
        expect(line).not.toContain(payload.content);
      }
    } finally {
      debug.mockRestore();
    }
  });
});
