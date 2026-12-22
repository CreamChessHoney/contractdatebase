import { EventEmitter } from 'node:events';
import { connectAsync, ErrorWithReasonCode, type MqttClient } from 'mqtt';
import { MqttService, type ChatMessagePayload } from './mqtt.service';

jest.mock('mqtt', () => ({
  ErrorWithReasonCode:
    jest.requireActual<typeof import('mqtt')>('mqtt').ErrorWithReasonCode,
  connectAsync: jest.fn(),
}));

describe('MQTT 서버 발행', () => {
  const previous = process.env.MQTT_PASSWORD;
  const payload: ChatMessagePayload = {
    type: 'CHAT_MESSAGE',
    roomId: '21',
    messageId: '47',
    createdAt: '2026-12-24T00:00:00Z',
    content: '안녕하세요',
    msgType: 'TEXT',
    senderId: '5',
  };
  let service: MqttService;
  const client = Object.assign(new EventEmitter(), {
    publishAsync: jest.fn(),
    endAsync: jest.fn(),
  });
  const connect = jest.mocked(connectAsync);
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MQTT_PASSWORD = 'test-only';
    service = new MqttService();
    connect.mockResolvedValue(client as unknown as MqttClient);
    client.publishAsync.mockResolvedValue(undefined);
  });
  afterEach(async () => {
    jest.useRealTimers();
    await service.onModuleDestroy();
    client.removeAllListeners();
    if (previous === undefined) delete process.env.MQTT_PASSWORD;
    else process.env.MQTT_PASSWORD = previous;
  });
  it('두 호출 규약으로 동시에 발행해도 연결을 공유하고 QoS 1, retain=false를 사용한다', async () => {
    await Promise.all([
      service.publish(21n, payload),
      service.publish(payload),
    ]);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(client.publishAsync).toHaveBeenCalledTimes(2);
    expect(client.publishAsync).toHaveBeenCalledWith(
      'couple/21/chat',
      JSON.stringify(payload),
      { qos: 1, retain: false },
    );
  });
  it('방 ID 불일치, 와일드카드, 설정 누락 시 발행하지 않는다', async () => {
    await expect(service.publish('22', payload)).rejects.toThrow();
    await expect(
      service.publish({ ...payload, roomId: '+' }),
    ).rejects.toThrow();
    delete process.env.MQTT_PASSWORD;
    await expect(service.publish(payload)).rejects.toThrow('MQTT_PASSWORD');
    expect(connect).not.toHaveBeenCalled();
  });
  it('연결 실패 후 다음 호출에서 재연결한다', async () => {
    connect.mockRejectedValueOnce(new Error('offline'));
    await expect(service.publish(payload)).rejects.toThrow('offline');
    await service.publish(payload);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.publishAsync).toHaveBeenCalledTimes(1);
  });
  it('한 방의 PUBACK 거절이 동시에 발행 중인 다른 방의 연결을 끊지 않는다', async () => {
    const denied = new ErrorWithReasonCode('Not authorized', 135);
    let acknowledge!: () => void;
    client.publishAsync.mockRejectedValueOnce(denied).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
    );
    const first = service.publish(payload);
    const second = service.publish({ ...payload, roomId: '22' });
    await expect(first).rejects.toBe(denied);
    acknowledge();
    await expect(second).resolves.toBeUndefined();
    expect(client.endAsync).not.toHaveBeenCalled();
    await service.publish(payload);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('PUBACK이 오지 않으면 대기를 끝내고 정체된 연결을 닫는다', async () => {
    jest.useFakeTimers();
    client.publishAsync.mockReturnValueOnce(new Promise(() => {}));
    const failure = expect(service.publish(payload)).rejects.toThrow('PUBACK');
    await jest.advanceTimersByTimeAsync(5000);
    await failure;
    expect(client.endAsync).toHaveBeenCalledWith(true);
  });
});
