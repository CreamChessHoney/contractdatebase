import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  ChatRoom,
  Prisma,
  SessionState,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { applyManner } from './manner';
import { SessionQueue } from './session-queue';
import {
  CHECK_IN_TRANSACTION,
  CHECK_IN_WINDOW,
  RETENTION,
  VOTE_WINDOW,
  matchSchedule,
  runAt,
} from './time';

export const CHAT_OPEN_STATES: readonly SessionState[] = [
  'PRE_CHAT',
  'MATCHED',
  'ACTIVE_DATE',
  'EXTENDED',
];

const edges = {
  CONFIRM: ['PRE_CHAT', 'MATCHED'],
  CHECK_IN: ['MATCHED', 'ACTIVE_DATE'],
  CHECKIN_TIMEOUT: ['MATCHED', 'NO_SHOW'],
  EXPIRE: ['ACTIVE_DATE', 'ENDING_PROMPT'],
  EXTENSION_AGREED: ['ENDING_PROMPT', 'EXTENDED'],
  EXTENSION_DECLINED: ['ENDING_PROMPT', 'CLOSED'],
  VOTE_TIMEOUT: ['ENDING_PROMPT', 'CLOSED'],
} as const satisfies Record<string, readonly [SessionState, SessionState]>;

export type SessionTrigger = keyof typeof edges;
type Tx = Prisma.TransactionClient;

function canCheckIn(room: ChatRoom, now: Date) {
  return (
    room.sessionState === 'MATCHED' &&
    room.dueAt &&
    room.expiresAt &&
    room.dueAt < room.expiresAt &&
    now < room.dueAt &&
    now.getTime() >= room.dueAt.getTime() - CHECK_IN_WINDOW
  );
}

function validate(room: ChatRoom, trigger: SessionTrigger, now: Date) {
  if (room.sessionState !== edges[trigger][0])
    throw new ConflictException('허용되지 않는 상태 전이입니다');
  if (trigger === 'CONFIRM') return;
  if (!room.dueAt || !room.expiresAt)
    throw new ConflictException('세션 기한이 없습니다');
  const due = now >= room.dueAt;
  const agreed = room.hostVote === 'EXTEND' && room.guestVote === 'EXTEND';
  switch (trigger) {
    case 'CHECK_IN':
      // Both arrivals use the same clock boundary, even after a row lock wait.
      if (
        room.hostCheckedAt &&
        room.guestCheckedAt &&
        canCheckIn(room, room.hostCheckedAt) &&
        canCheckIn(room, room.guestCheckedAt) &&
        now < room.expiresAt
      )
        return;
      break;
    case 'CHECKIN_TIMEOUT':
      if (
        now.getTime() >= runAt('MATCHED', room.dueAt.getTime()) &&
        !(room.hostCheckedAt && room.guestCheckedAt)
      )
        return;
      break;
    case 'EXPIRE':
      if (due && room.expiresAt <= now) return;
      break;
    case 'VOTE_TIMEOUT':
      // An agreement must be committed together with the transition before
      // the deadline. Old prompt rows have no timestamps proving a timely vote.
      if (due) return;
      break;
    case 'EXTENSION_AGREED':
      if (!due && agreed) return;
      break;
    case 'EXTENSION_DECLINED':
      if (!due && (room.hostVote === 'END' || room.guestVote === 'END')) return;
      break;
  }
  throw new ConflictException('세션 기한 또는 참여자 상태를 확인해 주세요');
}

@Injectable()
export class SessionStateService {
  constructor(
    private readonly db: PrismaService,
    private readonly queue: SessionQueue,
  ) {}

  canSendMessage(state: SessionState) {
    return CHAT_OPEN_STATES.includes(state);
  }

  /** #29의 사용자 API에서 호출. 상대가 이미 도착한 경우에만 방 전체 체크인을 완료한다. */
  async checkIn(id: bigint, userId: bigint): Promise<SessionState> {
    const receivedAt = new Date();
    const state = await this.db.$transaction(async (tx) => {
      const room = await tx.chatRoom.findUnique({ where: { id } });
      if (!room) throw new NotFoundException();
      if (userId !== room.hostId && userId !== room.guestId)
        throw new ForbiddenException();
      if (!canCheckIn(room, receivedAt))
        throw new ConflictException('체크인 가능 시간이 아닙니다');
      const field = userId === room.hostId ? 'hostCheckedAt' : 'guestCheckedAt';
      const changed = await tx.chatRoom.updateMany({
        where: {
          id,
          sessionState: 'MATCHED',
          dueAt: room.dueAt,
          expiresAt: room.expiresAt,
          [field]: null,
        },
        data: { [field]: receivedAt },
      });
      if (!changed.count)
        throw new ConflictException('이미 처리된 체크인입니다');
      // Re-read after acquiring the row lock to see the other participant's concurrent check-in.
      const current = await tx.chatRoom.findUniqueOrThrow({ where: { id } });
      if (current.hostCheckedAt && current.guestCheckedAt)
        return this.transition(id, 'CHECK_IN', tx);
      return 'MATCHED' as const;
    }, CHECK_IN_TRANSACTION);
    if (state === 'ACTIVE_DATE') await this.queue.schedule(id);
    return state;
  }

  async vote(
    id: bigint,
    userId: bigint,
    vote: 'END' | 'EXTEND',
  ): Promise<SessionState> {
    const receivedAt = Date.now();
    const state = await this.db.$transaction(
      async (tx) => {
        const room = await tx.chatRoom.findUnique({ where: { id } });
        if (!room) throw new NotFoundException();
        if (userId !== room.hostId && userId !== room.guestId)
          throw new ForbiddenException();
        const field = userId === room.hostId ? 'hostVote' : 'guestVote';
        // A delayed worker opens voting at dueAt - VOTE_WINDOW, possibly after expiry.
        if (
          room.sessionState !== 'ENDING_PROMPT' ||
          !room.expiresAt ||
          !room.dueAt ||
          receivedAt < room.expiresAt.getTime() ||
          receivedAt < room.dueAt.getTime() - VOTE_WINDOW ||
          receivedAt >= room.dueAt.getTime()
        )
          throw new ConflictException('투표 가능 시간이 아닙니다');
        const changed = await tx.chatRoom.updateMany({
          where: {
            id,
            sessionState: 'ENDING_PROMPT',
            dueAt: room.dueAt,
            expiresAt: room.expiresAt,
            [field]: 'NONE',
          },
          data: { [field]: vote },
        });
        if (!changed.count)
          throw new ConflictException('이미 처리된 투표입니다');

        // Recheck the deadline and the other vote after waiting for the row lock.
        const { hostVote, guestVote } = await tx.chatRoom.findUniqueOrThrow({
          where: { id },
          select: { hostVote: true, guestVote: true },
        });
        if (Date.now() >= room.dueAt.getTime())
          throw new ConflictException('투표가 마감되었습니다');
        if (hostVote === 'END' || guestVote === 'END')
          return this.transition(id, 'EXTENSION_DECLINED', tx);
        if (hostVote === 'EXTEND' && guestVote === 'EXTEND')
          return this.transition(id, 'EXTENSION_AGREED', tx);
        return 'ENDING_PROMPT' as const;
      },
      { isolationLevel: 'ReadCommitted' },
    );
    if (state !== 'ENDING_PROMPT') await this.queue.schedule(id);
    return state;
  }

  /** 외부 트랜잭션을 전달한 호출자가 커밋 후 schedule을 호출한다. */
  async transition(
    id: bigint,
    trigger: SessionTrigger,
    tx?: Tx,
  ): Promise<SessionState> {
    if (!tx) {
      const state = await this.db.$transaction((t) =>
        this.transition(id, trigger, t),
      );
      await this.queue.schedule(id);
      return state;
    }
    const room = await tx.chatRoom.findUnique({
      where: { id },
      include: { ticket: true },
    });
    if (!room) throw new NotFoundException();
    const now = new Date();
    validate(room, trigger, now);
    const [from, to] = edges[trigger];
    const data: Prisma.ChatRoomUpdateManyMutationInput = {
      sessionState: to,
      dueAt: null,
    };
    if (trigger === 'CONFIRM') {
      const { eventDate, timeRange, track } = room.ticket;
      const schedule = matchSchedule(eventDate, timeRange, track);
      const day = eventDate.toISOString().slice(5, 10).replace('-', '');
      data.contractCode = `XMAS-${day}-${String(id).padStart(3, '0')}`;
      data.expiresAt = schedule.expiresAt;
      data.dueAt = schedule.dueAt;
    } else if (trigger === 'CHECK_IN') {
      data.checkedInAt = new Date(
        Math.max(room.hostCheckedAt!.getTime(), room.guestCheckedAt!.getTime()),
      );
      data.dueAt = room.expiresAt;
    } else if (trigger === 'EXPIRE') {
      data.dueAt = new Date(now.getTime() + VOTE_WINDOW);
    } else if (to === 'CLOSED') {
      data.dueAt = new Date(room.expiresAt!.getTime() + RETENTION);
    }
    // State + deadline + recorded participant inputs are the transition precondition.
    const changed = await tx.chatRoom.updateMany({
      where: {
        id,
        sessionState: from,
        dueAt: room.dueAt,
        expiresAt: room.expiresAt,
        hostCheckedAt: room.hostCheckedAt,
        guestCheckedAt: room.guestCheckedAt,
        hostVote: room.hostVote,
        guestVote: room.guestVote,
      },
      data,
    });
    if (!changed.count)
      throw new ConflictException('다른 요청이 먼저 처리됐습니다');
    await applyManner(tx, room, to);
    if (
      (trigger === 'EXTENSION_AGREED' || trigger === 'EXTENSION_DECLINED') &&
      Date.now() >= room.dueAt!.getTime()
    )
      throw new ConflictException('투표가 마감되었습니다');
    return to;
  }
}
