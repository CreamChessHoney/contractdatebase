import { EventEmitter } from 'node:events';
import { ServiceUnavailableException } from '@nestjs/common';
import { connectAsync, type MqttClient } from 'mqtt';
import { BrokerControl } from './broker-control';
jest.mock('mqtt', () => ({ connectAsync: jest.fn() }));

function client() {
  return Object.assign(new EventEmitter(), {
    subscribeAsync: jest.fn().mockResolvedValue([{ qos: 1 }]),
    publishAsync: jest.fn().mockResolvedValue(undefined),
    endAsync: jest.fn().mockResolvedValue(undefined),
  });
}
describe('MQTT 제어 연결', () => {
  const old = process.env.MQTT_ADMIN_PASSWORD;
  let control: BrokerControl;
  beforeEach(() => {
    jest.useFakeTimers();
    process.env.MQTT_ADMIN_PASSWORD = 'test-only';
    control = new BrokerControl();
  });
  afterEach(async () => {
    await control.onModuleDestroy();
    jest.useRealTimers();
    jest.resetAllMocks();
    if (old === undefined) delete process.env.MQTT_ADMIN_PASSWORD;
    else process.env.MQTT_ADMIN_PASSWORD = old;
  });
  it('이전 연결의 지연된 종료가 새 요청의 응답을 취소하지 않는다', async () => {
    const first = client(),
      second = client();
    jest
      .mocked(connectAsync)
      .mockResolvedValueOnce(first as unknown as MqttClient)
      .mockResolvedValueOnce(second as unknown as MqttClient);
    const request = () => control.request([{ command: 'listClients' }]);
    const failed = expect(request()).rejects.toThrow(
      ServiceUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(3001);
    await failed;
    const next = request();
    await jest.advanceTimersByTimeAsync(5);
    const [, payload] = second.publishAsync.mock.calls[0] as [string, string];
    const { commands } = JSON.parse(payload) as {
      commands: { correlationData: string }[];
    };
    first.emit('close');
    second.emit(
      'message',
      'response',
      Buffer.from(JSON.stringify({ responses: commands })),
    );
    await expect(next).resolves.toEqual(commands);
  });
});
