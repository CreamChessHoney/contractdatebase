import {
  Injectable,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { connectAsync, type MqttClient } from 'mqtt';

const control = '$CONTROL/dynamic-security/v1';
const timeoutMs = 3000;
type Command = { command: string; [key: string]: unknown };
type Result = {
  correlationData: string;
  error?: string;
  data?: { clients?: string[]; roles?: string[] };
};
type Pending = { resolve: (results: Result[]) => void; reject: () => void };
const unavailable = () =>
  new ServiceUnavailableException(
    '실시간 구독을 시작할 수 없습니다. 잠시 후 다시 시도해 주세요',
  );

// The manager has only the Mosquitto control topic. It cannot send or read chat.
@Injectable()
export class BrokerControl implements OnModuleDestroy {
  private connection?: Promise<MqttClient>;
  private readonly pending = new Map<string, Pending>();

  get enabled() {
    return !!process.env.MQTT_ADMIN_PASSWORD?.trim();
  }

  private connectionForRequest() {
    if (this.connection) return this.connection;
    const connection = this.connect(() => {
      if (this.connection !== connection) return;
      this.connection = undefined;
      for (const request of this.pending.values()) request.reject();
    });
    this.connection = connection;
    return connection;
  }

  private async connect(onClose: () => void): Promise<MqttClient> {
    if (!this.enabled) throw unavailable();
    const client = await connectAsync(
      process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883',
      {
        username: 'access-manager',
        password: process.env.MQTT_ADMIN_PASSWORD,
        protocolVersion: 5,
        reconnectPeriod: 0,
        connectTimeout: timeoutMs,
      },
      false,
    );
    client.once('close', onClose);
    client.on('message', (_topic, payload) => {
      try {
        const { responses } = JSON.parse(payload.toString()) as {
          responses: Result[];
        };
        const id = responses[0].correlationData;
        if (id && responses.every((r) => r.correlationData === id))
          this.pending.get(id)?.resolve(responses);
      } catch {
        /* Unrelated control traffic cannot complete a request. */
      }
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        client.subscribeAsync(control + '/response', { qos: 1 }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(unavailable()), timeoutMs);
        }),
      ]);
      return client;
    } catch {
      await client.endAsync(true);
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  async request(commands: Command[]) {
    const id = randomUUID();
    const connection = this.connectionForRequest();
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await new Promise<Result[]>((resolve, reject) => {
        const fail = () => reject(unavailable());
        timer = setTimeout(fail, timeoutMs);
        this.pending.set(id, { resolve, reject: fail });
        void connection
          .then((client) => {
            if (!this.pending.has(id)) return;
            const payload = JSON.stringify({
              commands: commands.map((c) => ({ ...c, correlationData: id })),
            });
            return client.publishAsync(control, payload, { qos: 1 });
          })
          .catch(fail);
      });
      if (result.length !== commands.length) throw unavailable();
      return result;
    } catch {
      if (this.connection === connection) {
        this.connection = undefined;
        for (const request of this.pending.values()) request.reject();
        void connection.then((c) => c.endAsync(true)).catch(() => undefined);
      }
      throw unavailable();
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  async onModuleDestroy() {
    const client = await this.connection?.catch(() => undefined);
    await client?.endAsync(true);
  }
}
