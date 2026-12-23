import { connectAsync, type MqttClient } from 'mqtt';
import { MqttService, type ChatMessagePayload } from '../src/mqtt/mqtt.service';

const broker = process.env.MQTT_TEST_ROOM_PASSWORD ? describe : describe.skip;

broker('Mosquitto ACL (MQTT 5)', () => {
  const url = process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883';
  const readerUrl = process.env.MQTT_TEST_READER_URL ?? url;
  const options = {
    protocolVersion: 5,
    reconnectPeriod: 0,
    connectTimeout: 2000,
  } as const;
  const publisher = new MqttService();
  let reader: MqttClient;
  beforeAll(async () => {
    if (!process.env.MQTT_TEST_PUBLISH_PASSWORD)
      throw new Error('MQTT_TEST_PUBLISH_PASSWORD is required');
    process.env.MQTT_PASSWORD = process.env.MQTT_TEST_PUBLISH_PASSWORD;
    reader = await connectAsync(
      readerUrl,
      {
        ...options,
        username: '1',
        password: process.env.MQTT_TEST_ROOM_PASSWORD,
      },
      false,
    );
  });
  afterAll(async () => {
    await reader?.endAsync(true);
    await publisher.onModuleDestroy();
  });
  it('익명 접속을 거부한다', async () => {
    await expect(connectAsync(readerUrl, options, false)).rejects.toThrow(
      /not authorized/i,
    );
  });
  it('방 구독자가 같은 토픽으로 직접 발행할 수 없다', async () => {
    await expect(
      reader.publishAsync('couple/1/chat', 'blocked', { qos: 1 }),
    ).rejects.toThrow(/not authorized/i);
  });
  it('다른 방의 메시지는 제외하고 서버 발행 메시지만 QoS 1로 받는다', async () => {
    await reader.subscribeAsync('couple/+/chat', { qos: 1 });
    const payload: ChatMessagePayload = {
      type: 'CHAT_MESSAGE',
      roomId: '1',
      messageId: '8',
      msgType: 'SYSTEM',
      senderId: null,
      content: '테스트',
      createdAt: new Date().toISOString(),
    };
    const messages: unknown[] = [];
    const delivered = new Promise<void>((resolve) =>
      reader.on('message', (topic, body, packet) => {
        messages.push({
          topic,
          body: body.toString(),
          qos: packet.qos,
          retain: packet.retain,
        });
        if (topic === 'couple/1/chat') resolve();
      }),
    );
    await publisher.publish('2', { ...payload, roomId: '2' });
    await publisher.publish(1n, payload);
    await delivered;
    expect(messages).toEqual([
      {
        topic: 'couple/1/chat',
        body: JSON.stringify(payload),
        qos: 1,
        retain: false,
      },
    ]);
  });
});
