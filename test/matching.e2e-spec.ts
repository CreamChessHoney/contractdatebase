import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { sessionsFor } from './support/sessions';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { MqttService } from '../src/mqtt/mqtt.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { makeTicket, mysql } from './support/mysql';

mysql('예비 대화 승인과 최종 계약 (MySQL)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  const publish = jest.fn();
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MqttService)
      .useValue({
        publish,
        publishSession: jest.fn().mockResolvedValue(undefined),
      })
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    db = app.get(PrismaService);
  });
  beforeEach(async () => {
    fixture = await makeTicket(db, 5);
    sessions = await sessionsFor(app, [
      fixture.host,
      ...fixture.guests,
      { id: fixture.host.id, track: 'HIGH_SCHOOL' },
    ]);
    publish.mockReset().mockResolvedValue(undefined);
  });
  afterEach(async () => {
    await sessions?.close();
    await fixture?.cleanup();
  });
  afterAll(async () => {
    await app?.close();
  });
  function post(
    id: bigint,
    action: 'accept-chat' | 'confirm',
    user = fixture.host,
  ) {
    const jwt = sessions.token(user.id, user.track);
    return request(app.getHttpServer())
      .post('/api/applications/' + String(id) + '/' + action)
      .auth(jwt, { type: 'bearer' });
  }

  it('방장·트랙·상태와 ID를 검증한다', async () => {
    const id = fixture.ticket.applications[0].id;
    await request(app.getHttpServer())
      .post('/api/applications/' + String(id) + '/confirm')
      .expect(401);
    await post(0n, 'accept-chat').expect(400);
    await post(9223372036854775808n, 'confirm').expect(400);
    await post(id, 'accept-chat', fixture.guests[0]).expect(403);
    await post(id, 'accept-chat', {
      ...fixture.host,
      track: 'HIGH_SCHOOL',
    }).expect(404);
    await post(id, 'confirm').expect(409);
    await post(id, 'accept-chat').expect(201);
    await post(id, 'confirm', fixture.guests[0]).expect(403);
    await post(id, 'accept-chat').expect(409);
  });

  it('같은 티켓에 동시에 5건을 승인해도 대화방은 3개다', async () => {
    const results = await Promise.all(
      fixture.ticket.applications.map((row) => post(row.id, 'accept-chat')),
    );
    expect(results.map((row) => row.status).sort()).toEqual([
      201, 201, 201, 409, 409,
    ]);
    const ticketId = fixture.ticket.id;
    expect(
      await db.application.count({ where: { ticketId, status: 'CHATTING' } }),
    ).toBe(3);
    expect(await db.chatRoom.count({ where: { ticketId } })).toBe(3);
    expect(
      await db.application.count({ where: { ticketId, status: 'PENDING' } }),
    ).toBe(2);
  });

  it('동일 지원에 대한 경합도 방 하나만 만든다', async () => {
    const id = fixture.ticket.applications[0].id;
    const results = await Promise.all([
      post(id, 'accept-chat'),
      post(id, 'accept-chat'),
    ]);
    expect(results.map((row) => row.status).sort()).toEqual([201, 409]);
    expect(await db.chatRoom.count({ where: { applicationId: id } })).toBe(1);
  });

  it('동시 확정은 한 명만 성공하고 탈락한 방을 잠그며 계약서를 커밋 후 한 번만 발행한다', async () => {
    const { ticket, createRoom } = fixture;
    await createRoom(0);
    await createRoom(1);
    await createRoom(2);
    let visibleAtPublish = false;
    publish.mockImplementation(async (roomId: bigint) => {
      const room = await db.chatRoom.findUnique({
        where: { id: roomId },
        include: { ticket: true, messages: true },
      });
      visibleAtPublish =
        room?.sessionState === 'MATCHED' &&
        room.ticket.status === 'MATCHED' &&
        room.messages.length === 1;
    });
    const results = await Promise.all(
      ticket.applications.slice(0, 3).map((item) => post(item.id, 'confirm')),
    );
    expect(results.map((row) => row.status).sort()).toEqual([201, 409, 409]);
    const saved = await db.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
      include: { applications: true, chatRooms: true },
    });
    expect(saved.status).toBe('MATCHED');
    expect(saved.applications.map((a) => a.status).sort()).toEqual([
      'CLOSED',
      'CLOSED',
      'CLOSED',
      'CLOSED',
      'CONFIRMED',
    ]);
    expect(saved.chatRooms.map((room) => room.sessionState).sort()).toEqual([
      'CLOSED',
      'CLOSED',
      'MATCHED',
    ]);
    const winner = saved.chatRooms.find(
      (room) => room.sessionState === 'MATCHED',
    )!;
    expect(winner.applicationId).toEqual(
      saved.applications.find((row) => row.status === 'CONFIRMED')?.id,
    );
    expect(winner.contractCode).toMatch(/^XMAS-\d{4}-\d{3,}$/);
    const day = ticket.eventDate.toISOString().slice(0, 10);
    expect(winner.expiresAt?.toISOString()).toBe(day + 'T13:00:00.000Z');
    expect(winner.dueAt?.toISOString()).toBe(day + 'T03:20:00.000Z');
    expect(visibleAtPublish).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      winner.id,
      expect.objectContaining({
        roomId: String(winner.id),
        msgType: 'CONTRACT',
        senderId: null,
      }),
    );
  });

  it('지원과 방이 일치하지 않으면 409로 전체 트랜잭션을 되돌린다', async () => {
    const id = fixture.ticket.applications[0].id;
    await db.application.update({
      where: { id },
      data: { status: 'CHATTING' },
    });
    await post(id, 'confirm').expect(409);
    expect(
      (await db.application.findUniqueOrThrow({ where: { id } })).status,
    ).toBe('CHATTING');
    expect(
      (await db.ticket.findUniqueOrThrow({ where: { id: fixture.ticket.id } }))
        .status,
    ).toBe('OPEN');
    expect(publish).not.toHaveBeenCalled();
  });

  it('잘못된 약속 시각이면 확정·일괄 마감·발행을 전부 취소한다', async () => {
    const { ticket, createRoom } = fixture;
    const room = await createRoom();
    await db.ticket.update({
      where: { id: ticket.id },
      data: { timeRange: '12:00~오류' },
    });
    await post(room.applicationId, 'confirm').expect(400);
    const state = await db.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
      include: { chatRooms: true, applications: true },
    });
    expect(state.status).toBe('OPEN');
    expect(
      state.applications.filter((row) => row.status === 'PENDING'),
    ).toHaveLength(4);
    expect(state.chatRooms[0]).toMatchObject({
      sessionState: 'PRE_CHAT',
      contractCode: null,
      expiresAt: null,
      dueAt: null,
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it('발행 실패가 커밋된 계약과 메시지를 취소하지 않는다', async () => {
    const room = await fixture.createRoom();
    publish.mockRejectedValueOnce(new Error('offline'));
    await post(room.applicationId, 'confirm').expect(201);
    await post(room.applicationId, 'confirm').expect(409);
    expect(
      await db.chatMessage.count({
        where: { roomId: room.id, msgType: 'CONTRACT' },
      }),
    ).toBe(1);
  });
});
