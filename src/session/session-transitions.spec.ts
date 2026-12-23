import { ConflictException } from '@nestjs/common';
import type {
  ChatRoom,
  Prisma,
  SessionState,
} from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SessionQueue } from './session-queue';
import {
  SessionStateService,
  type SessionTrigger,
} from './session-state.service';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

const kst = (time: string) => new Date('2026-12-24T' + time + '+09:00');
const checkInEnd = kst('12:20:00');
const eventEnd = kst('22:00:00');
const voteEnd = kst('22:30:00');
const purgeDeadline = new Date('2026-12-31T22:00:00+09:00');

function setup(fields: Partial<ChatRoom>) {
  const room = {
    id: 1n,
    hostId: 11n,
    guestId: 12n,
    ticket: {
      eventDate: new Date('2026-12-24'),
      timeRange: '12:00~19:00',
      track: 'ADULT',
    },
    sessionState: 'MATCHED',
    hostCheckedAt: null,
    guestCheckedAt: null,
    hostVote: 'NONE',
    guestVote: 'NONE',
    expiresAt: eventEnd,
    dueAt: checkInEnd,
    ...fields,
  };
  const write = jest
    .fn<Promise<{ count: number }>, [{ data: Partial<ChatRoom> }]>()
    .mockResolvedValue({ count: 1 });
  const tx = {
    chatRoom: {
      findUnique: jest.fn().mockResolvedValue(room),
      findUniqueOrThrow: jest.fn().mockResolvedValue(room),
      updateMany: write,
    },
    user: { updateMany: jest.fn() },
  } as unknown as Prisma.TransactionClient;
  const db = {
    $transaction: (
      fn: (tx: Prisma.TransactionClient) => Promise<SessionState>,
    ) => fn(tx),
  } as unknown as PrismaService;
  const service = new SessionStateService(db, {} as SessionQueue);
  return { service, tx, write };
}

type Transition = {
  trigger: SessionTrigger;
  from: SessionState;
  at: string;
  before: Partial<ChatRoom>;
  after: Partial<ChatRoom> & { sessionState: SessionState };
};

const transitions: Transition[] = [
  {
    trigger: 'CONFIRM',
    from: 'PRE_CHAT',
    at: '10:00:00',
    before: { expiresAt: null, dueAt: null },
    after: {
      sessionState: 'MATCHED',
      contractCode: 'XMAS-1224-001',
      expiresAt: eventEnd,
      dueAt: checkInEnd,
    },
  },
  {
    trigger: 'CHECK_IN',
    from: 'MATCHED',
    at: '12:00:00',
    before: { hostCheckedAt: kst('11:30:00'), guestCheckedAt: kst('12:00:00') },
    after: {
      sessionState: 'ACTIVE_DATE',
      checkedInAt: kst('12:00:00'),
      dueAt: eventEnd,
    },
  },
  {
    trigger: 'CHECKIN_TIMEOUT',
    from: 'MATCHED',
    at: '12:20:07',
    before: {},
    after: { sessionState: 'NO_SHOW', dueAt: null },
  },
  {
    trigger: 'EXPIRE',
    from: 'ACTIVE_DATE',
    at: '22:00:00',
    before: { dueAt: eventEnd },
    after: { sessionState: 'ENDING_PROMPT', dueAt: voteEnd },
  },
  {
    trigger: 'EXTENSION_AGREED',
    from: 'ENDING_PROMPT',
    at: '22:29:59.999',
    before: { hostVote: 'EXTEND', guestVote: 'EXTEND', dueAt: voteEnd },
    after: { sessionState: 'EXTENDED', dueAt: null },
  },
  {
    trigger: 'EXTENSION_DECLINED',
    from: 'ENDING_PROMPT',
    at: '22:00:01',
    before: { hostVote: 'END', dueAt: voteEnd },
    after: { sessionState: 'CLOSED', dueAt: purgeDeadline },
  },
  {
    trigger: 'VOTE_TIMEOUT',
    from: 'ENDING_PROMPT',
    at: '22:30:00',
    before: { guestVote: 'EXTEND', dueAt: voteEnd },
    after: { sessionState: 'CLOSED', dueAt: purgeDeadline },
  },
];

describe('세션 전이와 체크인 경계', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each(transitions)(
    '$from 에서 $trigger 처리',
    async ({ trigger, at, from, before, after }) => {
      jest.useFakeTimers({ now: kst(at) });
      const { service, tx, write } = setup({ ...before, sessionState: from });
      expect(await service.transition(1n, trigger, tx)).toBe(
        after.sessionState,
      );
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0].data).toMatchObject(after);
    },
  );

  it.each(transitions)(
    '이미 전이된 방에서 $trigger 재실행 거절',
    async ({ trigger, at, before, after }) => {
      jest.useFakeTimers({ now: kst(at) });
      const { service, tx, write } = setup({ ...before, ...after });
      await expect(service.transition(1n, trigger, tx)).rejects.toThrow(
        ConflictException,
      );
      expect(write).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['11:29:59.999', false],
    ['11:30:00', true],
    ['12:19:59.999', true],
    ['12:20:00', false],
    ['12:20:06.999', false],
    ['12:30:00', false],
  ] as const)(
    '정오 약속에 %s 접수 시 체크인 허용 여부 %s',
    async (at, allowed) => {
      jest.useFakeTimers({ now: kst(at) });
      const { service, write } = setup({});
      const result = service.checkIn(1n, 11n);
      if (allowed) {
        await expect(result).resolves.toBe('MATCHED');
        expect(write.mock.calls[0][0].data).toEqual({ hostCheckedAt: kst(at) });
      } else {
        await expect(result).rejects.toThrow(ConflictException);
        expect(write).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ['21:59:59.900', '22:00:00.100', '22:30:00'],
    ['22:00:04.900', '22:00:05.100', '22:30:05'],
  ])(
    '투표 시작 전 %s에 접수된 END는 DB 대기 중 투표가 시작돼도 거절한다',
    async (received, read, deadline) => {
      jest.useFakeTimers({ now: kst(received) });
      const { service, write } = setup({
        sessionState: 'ENDING_PROMPT',
        dueAt: kst(deadline),
      });
      const vote = service.vote(1n, 11n, 'END');
      jest.setSystemTime(kst(read));
      await expect(vote).rejects.toThrow(ConflictException);
      expect(write).not.toHaveBeenCalled();
    },
  );

  it.each(['22:00:05', '22:30:04.999'])(
    '워커가 5초 늦게 연 투표에서 %s에 접수한 첫 표를 허용한다',
    async (at) => {
      jest.useFakeTimers({ now: kst(at) });
      const { service, write } = setup({
        sessionState: 'ENDING_PROMPT',
        dueAt: kst('22:30:05'),
      });
      await expect(service.vote(1n, 11n, 'EXTEND')).resolves.toBe(
        'ENDING_PROMPT',
      );
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0].data).toEqual({ hostVote: 'EXTEND' });
    },
  );

  it('진행 중인 체크인의 7초 대기 구간에는 노쇼를 확정하지 않는다', async () => {
    jest.useFakeTimers({ now: kst('12:20:06.999') });
    const { service, tx, write } = setup({});
    await expect(service.transition(1n, 'CHECKIN_TIMEOUT', tx)).rejects.toThrow(
      ConflictException,
    );
    expect(write).not.toHaveBeenCalled();
  });
});
