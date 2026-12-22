import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { ChatRoom, SessionState } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type TimerData = { id: string; state: SessionState; deadline: number };
type Schedule = Pick<ChatRoom, 'id' | 'sessionState' | 'dueAt'>;
const select = { id: true, sessionState: true, dueAt: true };

@Injectable()
export class SessionQueue implements OnApplicationShutdown {
  readonly connection = {
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
  };
  readonly name =
    process.env.SESSION_QUEUE ||
    'oneul-session-' + new URL(process.env.DATABASE_URL!).pathname.slice(1);
  private readonly logger = new Logger(SessionQueue.name);
  private readonly queue: Queue<TimerData>;
  private recovering = false;
  private ready = false;

  get connected() {
    return this.ready;
  }

  constructor(private readonly db: PrismaService) {
    this.queue = new Queue<TimerData>(this.name, {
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
    this.queue.on('error', (err) => this.logger.error(err.message));
    // add() waits for the first handshake even with the offline queue disabled.
    // Do not let an unavailable Redis hold an already committed HTTP request.
    const onReady = () => {
      this.ready = true;
      void this.recover(true);
    };
    void this.queue
      .getBackend()
      .client.then((client) => {
        client.on('close', () => {
          this.ready = false;
        });
        client.on('ready', onReady);
        onReady();
      })
      .catch(() => this.logger.warn('세션 예약 큐 연결 실패'));
  }

  async onApplicationShutdown() {
    // Workers shut down first. A disconnected producer cannot send a graceful QUIT.
    await this.queue.getBackend().close(!this.ready);
    this.ready = false;
  }

  private async enqueue({ id, sessionState: state, dueAt }: Schedule) {
    if (!this.ready || !dueAt) return;
    const deadline = dueAt.getTime();
    await this.queue.add(
      'session',
      { id: String(id), state, deadline },
      {
        jobId: `${id}-${state}-${deadline}`,
        delay: Math.max(0, deadline - Date.now()),
      },
    );
  }

  /** Call only after commit. A Redis outage must not change the API result. */
  async schedule(id: bigint) {
    try {
      const room = await this.db.chatRoom.findUnique({ where: { id }, select });
      if (room) await this.enqueue(room);
    } catch {
      this.logger.warn(`세션 ${id} 예약 실패. DB 기한으로 복구합니다`);
    }
  }

  // An indexed, durable deadline survives a crash before enqueue, or Redis data loss.
  async recover(all = false) {
    if (!this.ready || this.recovering) return;
    this.recovering = true;
    try {
      const dueAt = all
        ? { not: null }
        : { lte: new Date(Date.now() + 60_000) };
      let after = 0n;
      for (;;) {
        const rows = await this.db.chatRoom.findMany({
          where: { id: { gt: after }, dueAt },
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
    } finally {
      this.recovering = false;
    }
  }
}
