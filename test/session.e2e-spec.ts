import {
  ConflictException,
  ForbiddenException,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { SessionQueue } from '../src/session/session-queue';
import { SessionStateService } from '../src/session/session-state.service';
import { Timers } from '../src/session/timers';
import type { ChatRoom } from '../src/generated/prisma/client';
import { makeTicket, mysql } from './support/mysql';

const DAY = 86400000;
const minute = 60000;
const fromNow = (ms: number) => new Date(Date.now() + ms);

mysql('세션 전이와 만료 처리 (MySQL + Redis)', () => {
  let app: INestApplication,
    db: PrismaService,
    sessions: SessionStateService,
    timers: Timers;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  let room: ChatRoom;
  const get = () => db.chatRoom.findUniqueOrThrow({ where: { id: room.id } });
  const update = (data: Partial<ChatRoom>) =>
    db.chatRoom.update({ where: { id: room.id }, data });
  const user = (id: bigint) => db.user.findUniqueOrThrow({ where: { id } });
  const run = (r: ChatRoom) =>
    timers.run(r.id, r.sessionState, r.dueAt!.getTime());

  async function boot(startWorker: boolean) {
    const builder = Test.createTestingModule({ imports: [AppModule] });
    // Dispatch jobs and sweeps explicitly until the restart test. A background
    // sweep could otherwise delete a message between the stale and current jobs.
    if (!startWorker) builder.overrideProvider(Timers).useValue({});
    const mod = await builder.compile();
    app = mod.createNestApplication();
    await app.init();
    db = app.get(PrismaService);
    sessions = app.get(SessionStateService);
    timers = startWorker
      ? app.get(Timers)
      : new Timers(db, sessions, app.get(SessionQueue));
  }
  beforeAll(() => boot(false));
  beforeEach(async () => {
    fixture = await makeTicket(db);
    room = await fixture.createRoom();
  });
  afterEach(async () => {
    await fixture.cleanup();
  });
  afterAll(async () => {
    await app?.close();
  });

  it('체크인 시작 전·중복·비참여자를 막고 두 사람의 도착 후에만 활성화한다', async () => {
    await sessions.transition(room.id, 'CONFIRM');
    await expect(sessions.checkIn(room.id, room.hostId)).rejects.toThrow(
      ConflictException,
    );
    await update({ dueAt: fromNow(20 * minute) });
    await expect(sessions.checkIn(room.id, 0n)).rejects.toThrow(
      ForbiddenException,
    );
    expect(await sessions.checkIn(room.id, room.hostId)).toBe('MATCHED');
    await expect(sessions.checkIn(room.id, room.hostId)).rejects.toThrow(
      ConflictException,
    );
    expect(await sessions.checkIn(room.id, room.guestId)).toBe('ACTIVE_DATE');
    const active = await get();
    expect(active.checkedInAt).toBeInstanceOf(Date);
    expect(active.dueAt).toEqual(active.expiresAt);
    await expect(sessions.transition(room.id, 'EXPIRE')).rejects.toThrow(
      ConflictException,
    );
  });

  it('동시 체크인은 양쪽의 도착을 모두 반영한다', async () => {
    await update({
      sessionState: 'MATCHED',
      dueAt: fromNow(minute),
      expiresAt: fromNow(DAY),
    });
    const result = await Promise.all(
      [room.hostId, room.guestId].map((id) => sessions.checkIn(room.id, id)),
    );
    expect(result.sort()).toEqual(['ACTIVE_DATE', 'MATCHED']);
    expect((await get()).sessionState).toBe('ACTIVE_DATE');
  });

  it('마감 전에 두 체크인이 기록되면 잠금 대기 후에도 노쇼로 처리하지 않는다', async () => {
    const dueAt = fromNow(-1000);
    const arrival = fromNow(-1500);
    const r = await update({
      sessionState: 'MATCHED',
      dueAt,
      expiresAt: fromNow(DAY),
      hostCheckedAt: fromNow(-2000),
      guestCheckedAt: arrival,
    });
    await sessions.transition(room.id, 'CHECK_IN');
    await run(r);
    expect(await get()).toMatchObject({
      sessionState: 'ACTIVE_DATE',
      checkedInAt: arrival,
    });
    expect((await user(room.guestId)).noShowCount).toBe(0);
  });

  it('노쇼 확정 전 대기 중에는 새 체크인과 조기 감점을 모두 막는다', async () => {
    const r = await update({
      sessionState: 'MATCHED',
      dueAt: fromNow(-1000),
      expiresAt: fromNow(DAY),
      hostCheckedAt: fromNow(-2 * minute),
    });
    await run(r);
    expect((await get()).sessionState).toBe('MATCHED');
    await expect(sessions.checkIn(room.id, room.guestId)).rejects.toThrow(
      ConflictException,
    );
    await expect(
      sessions.transition(room.id, 'CHECKIN_TIMEOUT'),
    ).rejects.toThrow(ConflictException);
    expect((await user(room.guestId)).noShowCount).toBe(0);

    const settled = await update({ dueAt: fromNow(-minute) });
    await run(settled);
    expect((await get()).sessionState).toBe('NO_SHOW');
    expect((await user(room.guestId)).noShowCount).toBe(1);
  });

  it('기한을 넘겨 기록된 도착은 뒤늦게 활성화하지 않는다', async () => {
    const dueAt = fromNow(-minute);
    await update({
      sessionState: 'MATCHED',
      dueAt,
      expiresAt: fromNow(DAY),
      hostCheckedAt: fromNow(-2 * minute),
      guestCheckedAt: dueAt,
    });
    await expect(sessions.transition(room.id, 'CHECK_IN')).rejects.toThrow(
      ConflictException,
    );
  });

  it('이관된 방의 체크인 마감이 만료보다 늦어도 종료 후 체크인할 수 없다', async () => {
    await update({
      sessionState: 'MATCHED',
      dueAt: fromNow(5 * minute),
      expiresAt: fromNow(-5 * minute),
    });
    await expect(sessions.checkIn(room.id, room.hostId)).rejects.toThrow(
      ConflictException,
    );
    expect((await get()).hostCheckedAt).toBeNull();
  });

  it('만료 시각이 없는 CLOSED 방은 티켓의 이벤트 종료 시각을 기준으로 파기한다', async () => {
    const where = { roomId: room.id };
    await db.chatMessage.create({
      data: { ...where, msgType: 'SYSTEM', content: 'test' },
    });
    await update({ sessionState: 'CLOSED', dueAt: null, expiresAt: null });
    const event = (days: number) =>
      db.ticket.update({
        where: { id: room.ticketId },
        data: { eventDate: fromNow(-days * DAY) },
      });
    await event(5);
    await timers.purgeOverdue();
    expect(await db.chatMessage.count({ where })).toBe(1);
    await event(9);
    await timers.purgeOverdue();
    expect(await db.chatMessage.count({ where })).toBe(0);
  });

  it.each(['host', 'guest'] as const)(
    '체크인한 %s는 보호하고 상대만 한 번 감점한다',
    async (side) => {
      const [present, absent] =
        side === 'host'
          ? [room.hostId, room.guestId]
          : [room.guestId, room.hostId];
      const r = await update({
        sessionState: 'MATCHED',
        dueAt: fromNow(-minute),
        expiresAt: fromNow(DAY),
        [side === 'host' ? 'hostCheckedAt' : 'guestCheckedAt']: new Date(),
      });
      await Promise.all([run(r), run(r)]);
      await run(r);
      expect((await get()).sessionState).toBe('NO_SHOW');
      expect((await user(absent)).noShowCount).toBe(1);
      expect((await user(absent)).mannerScore.toString()).toBe('35.5');
      expect((await user(present)).noShowCount).toBe(0);
      expect((await user(present)).mannerScore.toString()).toBe('36.5');
    },
  );

  it('둘 다 미체크인 상태에는 임의로 노쇼 당사자를 정하지 않는다', async () => {
    const r = await update({
      sessionState: 'MATCHED',
      dueAt: fromNow(-minute),
      expiresAt: fromNow(DAY),
    });
    await run(r);
    expect((await get()).sessionState).toBe('NO_SHOW');
    expect((await user(room.hostId)).noShowCount).toBe(0);
    expect((await user(room.guestId)).noShowCount).toBe(0);
  });

  it('체크인 기한 전의 호출과 이전 기한에 대한 잡을 모두 무시한다', async () => {
    const r = await update({
      sessionState: 'MATCHED',
      dueAt: fromNow(minute),
      expiresAt: fromNow(DAY),
    });
    await run(r);
    await expect(
      sessions.transition(room.id, 'CHECKIN_TIMEOUT'),
    ).rejects.toThrow(ConflictException);
    await update({ dueAt: fromNow(-minute) });
    await run(r);
    expect((await get()).sessionState).toBe('MATCHED');
  });

  it('종료 후 30분을 부여하고 투표 기한 전에는 양측 동의로만 연장한다', async () => {
    const expiresAt = fromNow(-minute);
    const r = await update({
      sessionState: 'ACTIVE_DATE',
      expiresAt,
      dueAt: expiresAt,
    });
    const start = Date.now();
    await run(r);
    const prompt = await get();
    expect(prompt.sessionState).toBe('ENDING_PROMPT');
    expect(prompt.dueAt!.getTime()).toBeGreaterThanOrEqual(start + 30 * minute);
    expect(prompt.dueAt!.getTime()).toBeLessThanOrEqual(
      Date.now() + 30 * minute,
    );
    await expect(sessions.transition(room.id, 'VOTE_TIMEOUT')).rejects.toThrow(
      ConflictException,
    );
    await update({ hostVote: 'EXTEND' });
    await expect(
      sessions.transition(room.id, 'EXTENSION_AGREED'),
    ).rejects.toThrow(ConflictException);
    await update({ guestVote: 'EXTEND' });
    await sessions.transition(room.id, 'EXTENSION_AGREED');
    await run(prompt);
    expect(await get()).toMatchObject({
      sessionState: 'EXTENDED',
      dueAt: null,
    });
  });

  it('마감 전 연장 전이가 끝나지 않은 기존 투표 방도 타임아웃 후 종료한다', async () => {
    const prompt = await update({
      sessionState: 'ENDING_PROMPT',
      expiresAt: fromNow(-DAY),
      dueAt: fromNow(-minute),
      hostVote: 'EXTEND',
      guestVote: 'EXTEND',
    });
    await expect(
      sessions.transition(room.id, 'EXTENSION_AGREED'),
    ).rejects.toThrow(ConflictException);
    await run(prompt);
    await run(prompt);
    expect((await get()).sessionState).toBe('CLOSED');
    expect((await user(room.hostId)).mannerScore.toString()).toBe('36.6');
  });

  it('한쪽이 END를 고르면 즉시 닫고 점수를 한 번만 반영한다', async () => {
    await update({
      sessionState: 'ENDING_PROMPT',
      expiresAt: fromNow(-minute),
      dueAt: fromNow(minute),
    });
    await expect(
      sessions.transition(room.id, 'EXTENSION_DECLINED'),
    ).rejects.toThrow(ConflictException);
    await update({ guestVote: 'END' });
    await sessions.transition(room.id, 'EXTENSION_DECLINED');
    await expect(
      sessions.transition(room.id, 'EXTENSION_DECLINED'),
    ).rejects.toThrow(ConflictException);
    expect((await get()).sessionState).toBe('CLOSED');
    expect((await user(room.hostId)).mannerScore.toString()).toBe('36.6');
    expect((await user(room.guestId)).mannerScore.toString()).toBe('36.6');
  });

  it('투표 만료 후 7일 시한을 저장하고 시한 전에 메시지를 파기하며 신고는 남긴다', async () => {
    const expiresAt = fromNow(-DAY);
    const r = await update({
      sessionState: 'ENDING_PROMPT',
      expiresAt,
      dueAt: fromNow(-minute),
    });
    await db.chatMessage.create({
      data: { roomId: room.id, msgType: 'SYSTEM', content: 'test' },
    });
    await db.report.create({
      data: {
        roomId: room.id,
        reporterId: room.hostId,
        targetId: room.guestId,
        reason: 'test',
      },
    });
    await run(r);
    const closed = await get();
    expect(closed).toMatchObject({
      sessionState: 'CLOSED',
      dueAt: new Date(expiresAt.getTime() + 7 * DAY),
    });
    const early = await update({ dueAt: fromNow(-minute) });
    await run(early);
    const where = { roomId: room.id };
    expect(await db.chatMessage.count({ where })).toBe(1);
    const deadline = fromNow(5 * minute);
    const expired = await update({
      dueAt: deadline,
      expiresAt: new Date(deadline.getTime() - 7 * DAY),
    });
    await run(early);
    expect(await db.chatMessage.count({ where })).toBe(1);
    await Promise.all([run(expired), run(expired)]);
    expect(await db.chatMessage.count({ where })).toBe(0);
    expect(await db.report.count({ where })).toBe(1);
    expect((await get()).dueAt).toBeNull();
  });

  it('예약이 없는 CLOSED 방도 파기 시작 전에는 보존하고 7일 시한 전에 파기한다', async () => {
    const where = { roomId: room.id };
    await db.chatMessage.create({
      data: { ...where, msgType: 'SYSTEM', content: 'test' },
    });
    await update({
      sessionState: 'EXTENDED',
      expiresAt: fromNow(-8 * DAY),
      dueAt: null,
    });
    await timers.purgeOverdue();
    expect(await db.chatMessage.count({ where })).toBe(1);
    await update({
      sessionState: 'CLOSED',
      expiresAt: fromNow(-7 * DAY + 11 * minute),
    });
    await timers.purgeOverdue();
    expect(await db.chatMessage.count({ where })).toBe(1);
    await update({ expiresAt: fromNow(-7 * DAY + 5 * minute) });
    await timers.purgeOverdue();
    expect(await db.chatMessage.count({ where })).toBe(0);
  });

  it('한 시각에 만료된 100개 초과 방을 한 번의 보완 작업에서 모두 파기한다', async () => {
    const group = await makeTicket(db, 101);
    const ticketId = group.ticket.id;
    try {
      await db.application.updateMany({
        where: { ticketId },
        data: { status: 'CLOSED' },
      });
      await db.chatRoom.createMany({
        data: group.ticket.applications.map(({ id, guestId }) => ({
          ticketId,
          applicationId: id,
          hostId: group.host.id,
          guestId,
          sessionState: 'CLOSED' as const,
          expiresAt: fromNow(-8 * DAY),
        })),
      });
      const rooms = await db.chatRoom.findMany({ where: { ticketId } });
      await db.chatMessage.createMany({
        data: rooms.map(({ id }) => ({
          roomId: id,
          msgType: 'SYSTEM' as const,
          content: 'test',
        })),
      });
      await timers.purgeOverdue();
      expect(
        await db.chatMessage.count({ where: { room: { ticketId } } }),
      ).toBe(0);
    } finally {
      await group.cleanup();
    }
  });

  it('누락된 지연 작업을 재시작 시 복원하고 Redis가 기한에 맞춰 실행한다', async () => {
    await update({
      sessionState: 'MATCHED',
      expiresAt: fromNow(DAY),
      dueAt: fromNow(1200),
      hostCheckedAt: new Date(),
    });
    await app.close();
    await boot(true);
    fixture.cleanup = async () => {
      await db.chatRoom.delete({ where: { id: room.id } });
      await db.application.delete({ where: { id: room.applicationId } });
      await db.ticket.delete({ where: { id: room.ticketId } });
      await db.user.deleteMany({
        where: { id: { in: [room.hostId, room.guestId] } },
      });
    };
    expect((await get()).sessionState).toBe('MATCHED');
    const deadline = Date.now() + 12000;
    while ((await get()).sessionState === 'MATCHED' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect((await get()).sessionState).toBe('NO_SHOW');
    expect((await user(room.guestId)).noShowCount).toBe(1);
  }, 15000);
});
