import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { connectAsync, ErrorWithReasonCode, type MqttClient } from 'mqtt';
import { RoomAccess } from './room-access';
import type { ChatRoom } from '../generated/prisma/client';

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

type SessionEvent = {
  type: 'SESSION_CHANGED';
  roomId: string;
  sessionState: 'ACTIVE_DATE' | 'ENDING_PROMPT' | 'EXTENDED';
  voteDeadline: string | null;
};
const TIMEOUT_MS = 3000;

@Injectable()
export class MqttService implements OnModuleDestroy {
  private connection?: Promise<MqttClient>;

  constructor(private readonly access?: RoomAccess) {}

  async checkConnection() {
    if (!(await this.connect()).connected) throw new Error('MQTT offline');
  }

  topicFor(roomId: string | bigint) {
    if (!/^[1-9]\d*$/.test(String(roomId))) throw new Error('Invalid room ID');
    return `couple/${roomId}/chat`;
  }

  private connect(): Promise<MqttClient> {
    if (this.connection) return this.connection;
    const password = process.env.MQTT_PASSWORD;
    if (!password?.trim()) throw new Error('MQTT_PASSWORD is required');

    // Share a single handshake and retry on the next publish instead of buffering chat indefinitely.
    const pending = connectAsync(
      process.env.MQTT_URL ?? 'mqtt://127.0.0.1:1883',
      {
        username: 'backend',
        password,
        protocolVersion: 5,
        connectTimeout: TIMEOUT_MS,
        reconnectPeriod: 0,
      },
      false,
    );
    this.connection = pending;
    const reset = () => {
      if (this.connection === pending) this.connection = undefined;
    };
    void pending.then((client) => client.once('close', reset), reset);
    return pending;
  }

  /** REST 저장 트랜잭션 커밋 이후 호출한다. 실시간 발행 실패 시에도 저장된 메시지는 유지한다. */
  publish(roomId: string | bigint, payload: ChatMessagePayload): Promise<void>;
  publish(payload: ChatMessagePayload): Promise<void>;
  async publish(
    room: string | bigint | ChatMessagePayload,
    data?: ChatMessagePayload,
  ) {
    const payload = typeof room === 'object' ? room : data;
    if (
      !payload ||
      (typeof room !== 'object' && String(room) !== payload.roomId)
    ) {
      throw new Error('Room mismatch');
    }
    return this.send(this.topicFor(payload.roomId), payload);
  }

  async publishSession({
    id,
    sessionState,
    dueAt,
  }: Pick<ChatRoom, 'id' | 'sessionState' | 'dueAt'>) {
    if (
      !process.env.MQTT_ADMIN_PASSWORD ||
      (sessionState !== 'ACTIVE_DATE' &&
        sessionState !== 'ENDING_PROMPT' &&
        sessionState !== 'EXTENDED')
    )
      return;
    // Never include an individual's vote, check-in, or profile.
    return this.send(
      'couple/' + id + '/session',
      {
        type: 'SESSION_CHANGED',
        roomId: String(id),
        sessionState,
        voteDeadline:
          sessionState === 'ENDING_PROMPT' && dueAt
            ? dueAt.toISOString()
            : null,
      },
      dueAt,
    );
  }

  private async send(
    topic: string,
    payload: ChatMessagePayload | SessionEvent,
    deadline?: Date | null,
  ) {
    const pending = this.connect();
    const client = await pending;
    if (process.env.MQTT_ADMIN_PASSWORD && !this.access)
      throw new Error('Missing room access checks');
    const id = BigInt(payload.roomId);
    await this.access?.beforePublish(id);
    // A slow authorization check can overlap a newer state transition.
    if (
      payload.type === 'SESSION_CHANGED' &&
      !(await this.access?.currentState(
        id,
        payload.sessionState,
        deadline ?? null,
      ))
    )
      return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        client.publishAsync(topic, JSON.stringify(payload), {
          qos: 1,
          retain: false,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('MQTT PUBACK timeout')),
            TIMEOUT_MS,
          );
        }),
      ]);
    } catch (error) {
      // A negative PUBACK belongs to this packet. Other rooms may still be
      // waiting for acknowledgements on the same healthy connection.
      if (error instanceof ErrorWithReasonCode) throw error;
      if (this.connection === pending) {
        this.connection = undefined;
        await client.endAsync(true);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async onModuleDestroy() {
    const client = await this.connection?.catch(() => undefined);
    this.connection = undefined;
    await client?.endAsync(true);
  }
}
