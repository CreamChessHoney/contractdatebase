import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import type { SessionState } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SessionQueue, type TimerData } from './session-queue';
import {
  SessionStateService,
  type SessionTrigger,
} from './session-state.service';
import { lastExpiredEventDate, RETENTION, runAt } from './time';

const transitions: Partial<Record<SessionState, SessionTrigger>> = {
  MATCHED: 'CHECKIN_TIMEOUT',
  ACTIVE_DATE: 'EXPIRE',
  ENDING_PROMPT: 'VOTE_TIMEOUT',
};

@Injectable()
export class Timers implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Timers.name);
  private worker: Worker<TimerData>;
  private interval: NodeJS.Timeout;
  private started = false;
  private stopping = false;
  private sweep?: Promise<void>;
  private readonly active = new Set<Promise<void>>();

  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionStateService,
    private readonly queue: SessionQueue,
  ) {}

  onModuleInit() {
    this.worker = new Worker<TimerData>(
      this.queue.name,
      ({ data }) => {
        if (this.stopping) return Promise.resolve();
        const task = this.run(BigInt(data.id), data.state, data.deadline);
        this.active.add(task);
        return task.finally(() => this.active.delete(task));
      },
      { connection: this.queue.connection },
    );
    this.worker.on('error', (err) => this.logger.error(err.message));
    this.worker.on('failed', (job) =>
      this.logger.warn(`세션 타이머 실패: ${job?.id}`),
    );
    this.worker.on('ready', () => {
      this.started = true;
    });
    void this.purgeOverdue();
    this.interval = setInterval(() => {
      void this.queue.recover();
      void this.purgeOverdue();
    }, 30_000);
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.interval);
    await this.worker.close(!this.started || !this.queue.connected);
    await Promise.allSettled([...this.active, this.sweep]);
  }

  // A room may be closed by a separate application flow or Redis may be offline.
  // Bound each pass, repeat the eligibility check on deletion and leave reports intact.
  purgeOverdue(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    this.sweep ??= this.purgeBatch().finally(() => {
      this.sweep = undefined;
    });
    return this.sweep;
  }

  private async purgeBatch() {
    try {
      const now = Date.now();
      const fallback = (['ADULT', 'HIGH_SCHOOL'] as const).map((track) => ({
        expiresAt: null,
        ticket: { track, eventDate: { lte: lastExpiredEventDate(track, now) } },
      }));
      const expired = {
        sessionState: 'CLOSED' as const,
        OR: [{ expiresAt: { lte: new Date(now - RETENTION) } }, ...fallback],
      };
      const rooms = await this.db.chatRoom.findMany({
        where: { ...expired, messages: { some: {} } },
        select: { id: true },
        orderBy: { expiresAt: 'asc' },
        take: 100,
      });
      if (rooms.length)
        await this.db.chatMessage.deleteMany({
          where: {
            roomId: { in: rooms.map((room) => room.id) },
            room: expired,
          },
        });
    } catch {
      this.logger.error('만료 메시지 파기 실패. 다음 주기에 재시도합니다');
    }
  }

  async run(id: bigint, state: SessionState, deadline: number) {
    if (runAt(state, deadline) > Date.now()) return;
    const dueAt = new Date(deadline);
    const where = { id, sessionState: state, dueAt };
    if (state === 'CLOSED') {
      // Recheck the event end independently of the job's due date. Claim and purge atomically.
      await this.db.$transaction(async (tx) => {
        const claimed = await tx.chatRoom.updateMany({
          where: {
            ...where,
            expiresAt: { lte: new Date(Date.now() - RETENTION) },
          },
          data: { dueAt: null },
        });
        if (claimed.count)
          await tx.chatMessage.deleteMany({ where: { roomId: id } });
      });
      return;
    }

    const trigger = transitions[state];
    if (!trigger) return;
    try {
      const changed = await this.db.$transaction(async (tx) => {
        const room = await tx.chatRoom.findUnique({
          where,
          select: { id: true },
        });
        if (!room) return false;
        await this.sessions.transition(id, trigger, tx);
        return true;
      });
      if (changed) await this.queue.schedule(id);
    } catch (error) {
      // A concurrent check-in, vote or duplicate worker may already have consumed the deadline.
      if (
        error instanceof ConflictException &&
        !(await this.db.chatRoom.count({ where }))
      )
        return;
      throw error;
    }
  }
}
