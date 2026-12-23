import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApplicationsService } from '../src/applications/applications.service';
import { MatchingService } from '../src/applications/matching.service';
import { ChatRoomsService } from '../src/chat-rooms/chat-rooms.service';
import type { MqttService } from '../src/mqtt/mqtt.service';
import { PrismaService } from '../src/prisma/prisma.service';
import type { SessionQueue } from '../src/session/session-queue';
import { SessionStateService } from '../src/session/session-state.service';
import { TicketsService } from '../src/tickets/tickets.service';
import { makeTicket, mysql } from './support/mysql';

mysql('MySQL 저장 중 마감 시 롤백', () => {
  let db: PrismaService;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  const schedule = jest.fn();
  const publish = jest.fn();
  const queue = { schedule } as unknown as SessionQueue;
  const mqtt = { publish } as unknown as MqttService;
  const cutoff = Date.parse('2026-12-25T12:20:00+09:00');

  beforeAll(() => {
    db = new PrismaService(new ConfigService());
  });
  beforeEach(async () => {
    schedule.mockClear();
    publish.mockClear();
    fixture = await makeTicket(db, 2);
    await db.ticket.update({
      where: { id: fixture.ticket.id },
      data: { eventDate: new Date('2026-12-25') },
    });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await db.ticket.deleteMany({
      where: { hostId: fixture.host.id, id: { not: fixture.ticket.id } },
    });
    await fixture.cleanup();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  // Advance the server clock after the last SQL write, before the transaction commits.
  function crossingDeadline(deadline = cutoff) {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(deadline - 1);
    return db.$extends({
      query: {
        user: {
          async updateMany({ args, query }) {
            const result = await query(args);
            clock.mockReturnValue(deadline);
            return result;
          },
        },
        $allModels: {
          async create({ args, query }) {
            const result = await query(args);
            clock.mockReturnValue(deadline);
            return result;
          },
        },
      },
    }) as unknown as PrismaService;
  }

  it('티켓을 발행하지 않는다', async () => {
    const { host, ticket } = fixture;
    const service = new TicketsService(crossingDeadline(), queue);
    await expect(
      service.create(
        { userId: host.id, track: host.track },
        {
          ...ticket,
          eventDate: '2026-12-25',
          preQuestions: [],
        },
      ),
    ).rejects.toThrow(ConflictException);
    expect(await db.ticket.count({ where: { hostId: host.id } })).toBe(1);
  });

  it('지원서를 남기지 않는다', async () => {
    const { guests, ticket } = fixture;
    await db.application.delete({ where: { id: ticket.applications[0].id } });
    const service = new ApplicationsService(crossingDeadline(), queue);
    await expect(
      service.submit(
        ticket.id,
        { userId: guests[0].id, track: guests[0].track },
        { answers: [], message: 'test' },
      ),
    ).rejects.toThrow(ConflictException);
    expect(await db.application.count({ where: { ticketId: ticket.id } })).toBe(
      1,
    );
  });

  it.each(['accept', 'confirm'] as const)(
    '%s 결과와 부수 효과를 모두 취소한다',
    async (action) => {
      const { host, ticket } = fixture;
      if (action === 'confirm') await fixture.createRoom();
      const timed = crossingDeadline();
      const service = new MatchingService(
        timed,
        new SessionStateService(timed, queue),
        queue,
        mqtt,
      );
      await expect(
        service[action](ticket.applications[0].id, {
          userId: host.id,
          track: host.track,
        }),
      ).rejects.toThrow(ConflictException);
      const saved = await db.ticket.findUniqueOrThrow({
        where: { id: ticket.id },
        include: {
          applications: { orderBy: { id: 'asc' } },
          chatRooms: { include: { messages: true } },
        },
      });
      expect(saved.status).toBe('OPEN');
      expect(saved.applications.map((a) => a.status)).toEqual([
        action === 'confirm' ? 'CHATTING' : 'PENDING',
        'PENDING',
      ]);
      if (action === 'confirm')
        expect(saved.chatRooms).toMatchObject([
          { sessionState: 'PRE_CHAT', contractCode: null, messages: [] },
        ]);
      else expect(saved.chatRooms).toHaveLength(0);
      expect(schedule).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it('종료 처리 중 투표가 마감되면 표와 점수 변경을 함께 되돌린다', async () => {
    const { host } = fixture;
    const { id } = await fixture.createRoom();
    const deadline = Date.now() + 60000;
    await db.chatRoom.update({
      where: { id },
      data: {
        sessionState: 'ENDING_PROMPT',
        dueAt: new Date(deadline),
        expiresAt: new Date(deadline - 1800000),
      },
    });
    const service = new SessionStateService(crossingDeadline(deadline), queue);
    await expect(service.vote(id, host.id, 'END')).rejects.toThrow(
      ConflictException,
    );
    expect(
      await db.chatRoom.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ sessionState: 'ENDING_PROMPT', hostVote: 'NONE' });
    expect(
      (await db.user.findUniqueOrThrow({ where: { id: host.id } })).mannerScore,
    ).toEqual(host.mannerScore);
    expect(schedule).not.toHaveBeenCalled();
  });

  it('채팅을 저장하거나 발행하지 않는다', async () => {
    const { host } = fixture;
    const { id } = await fixture.createRoom();
    await db.chatRoom.update({
      where: { id },
      data: {
        sessionState: 'MATCHED',
        dueAt: new Date(cutoff),
        expiresAt: new Date(cutoff + 60000),
      },
    });
    const timed = crossingDeadline();
    const service = new ChatRoomsService(
      timed,
      new SessionStateService(timed, queue),
      mqtt,
    );
    await expect(
      service.send(id, { userId: host.id, track: host.track }, 'test'),
    ).rejects.toThrow(ConflictException);
    expect(await db.chatMessage.count({ where: { roomId: id } })).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });
});
