import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { ChatRoom, SessionState } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RoomAccess } from '../mqtt/room-access';
import { MqttService } from '../mqtt/mqtt.service';
import { PURGE_LEAD, runAt } from './time';

export type TimerData = { id: string; state: SessionState; deadline: number };
type Schedule = Pick<ChatRoom, 'id' | 'sessionState' | 'dueAt'>;
const select = { id: true, sessionState: true, dueAt: true };

@Injectable()
export class SessionQueue implements BeforeApplicationShutdown {
  readonly connection = {
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
  };
  readonly name =
    process.env.SESSION_QUEUE ||
    'oneul-session-' + new URL(process.env.DATABASE_URL!).pathname.slice(1);
  private readonly logger = new Logger(SessionQueue.name);
  private queue: Queue<TimerData>;
  private recovery?: Promise<void>;
  private retry?: NodeJS.Timeout;
  private retryDelay = 1000;
  private stopping = false;
  private ready = false;

  get connected() {
    return this.ready && !this.stopping;
  }

  constructor(
    private readonly db: PrismaService,
    private readonly access?: RoomAccess,
    private readonly mqtt?: MqttService,
  ) {
    this.queue = this.connect();
  }

  private connect() {
    const queue = new Queue<TimerData>(this.name, {
      connection: {
        ...this.connection,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        commandTimeout: 1500,
      },
      defaultJobOptions: {
        removeOnComplete: true,
        removeOnFail: true,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    });
    queue.on('error', (err) => this.logger.error(err.message));
    const onReady = () => {
      if (this.stopping || this.queue !== queue) return;
      this.retryDelay = 1000;
      this.ready = true;
      void this.recover(true);
    };
    // add() waits for the first handshake even with the offline queue disabled.
    // Keep the handshake and any retries off the committed HTTP request path.
    void queue.getBackend().client.then(
      (client) => {
        if (this.stopping || this.queue !== queue) return;
        client.on('close', () => {
          if (this.queue === queue) this.ready = false;
        });
        client.on('ready', onReady);
        onReady();
      },
      () => this.retryInitialization(queue),
    );
    return queue;
  }

  // A rejected BullMQ initialization promise cannot recover on Redis "ready".
  private async retryInitialization(queue: Queue<TimerData>) {
    if (this.stopping || this.queue !== queue) return;
    this.ready = false;
    this.logger.warn('세션 예약 큐 초기화 실패. 다시 연결합니다');
    try {
      await queue.getBackend().close(true);
    } catch {
      this.logger.warn('초기화에 실패한 큐 연결 정리 실패');
    }
    if (this.stopping) return;
    this.retry = setTimeout(() => {
      this.queue = this.connect();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 30000);
  }

  // Nest runs this after worker shutdown and before Prisma disconnects.
  async beforeApplicationShutdown() {
    this.stopping = true;
    clearTimeout(this.retry);
    await this.recovery;
    await this.queue.getBackend().close(!this.ready);
    this.ready = false;
  }

  private async enqueue({ id, sessionState: state, dueAt }: Schedule) {
    if (!this.connected || !dueAt) return;
    const deadline = dueAt.getTime();
    const start = runAt(state, deadline);
    // Redis may still hold a pre-upgrade job scheduled at the 7-day deadline.
    const jobId = `${id}-${state}-${deadline}`;
    await this.queue.add(
      'session',
      { id: String(id), state, deadline },
      {
        jobId: state === 'CLOSED' ? `${jobId}-${start}` : jobId,
        delay: Math.max(0, start - Date.now()),
      },
    );
  }

  /** Call only after commit. A Redis outage must not change the API result. */
  async schedule(id: bigint) {
    try {
      const room = await this.db.chatRoom.findUnique({ where: { id }, select });
      if (room?.sessionState === 'CLOSED' || room?.sessionState === 'NO_SHOW')
        await this.access?.revoke({ roomId: id });
      if (!room) return;
      await Promise.all([
        this.enqueue(room),
        this.mqtt
          ?.publishSession(room)
          .catch(() => this.logger.warn(`세션 ${id} 변경 알림 발행 실패`)),
      ]);
    } catch {
      this.logger.warn(`세션 ${id} 예약 실패. DB 기한으로 복구합니다`);
    }
  }

  recover(all = false): Promise<void> {
    if (!this.connected) return Promise.resolve();
    if (this.recovery) {
      if (!all) return this.recovery;
      return this.recovery.then(() => this.recover(true));
    }
    this.recovery = this.restore(all).finally(() => {
      this.recovery = undefined;
    });
    return this.recovery;
  }

  // An indexed, durable deadline survives a crash before enqueue, or Redis data loss.
  private async restore(all: boolean) {
    try {
      const soon = Date.now() + 60_000;
      const upcoming = all
        ? { dueAt: { not: null } }
        : {
            OR: [
              { dueAt: { lte: new Date(soon) } },
              {
                sessionState: 'CLOSED' as const,
                dueAt: { lte: new Date(soon + PURGE_LEAD) },
              },
            ],
          };
      let after = 0n;
      while (this.connected) {
        const rows = await this.db.chatRoom.findMany({
          where: { id: { gt: after }, ...upcoming },
          orderBy: { id: 'asc' },
          select,
          take: 100,
        });
        await Promise.all(rows.map((row) => this.enqueue(row)));
        if (rows.length < 100) break;
        after = rows[rows.length - 1].id;
      }
    } catch {
      this.logger.warn('세션 예약 복구를 다음 주기에 재시도합니다');
    }
  }
}
