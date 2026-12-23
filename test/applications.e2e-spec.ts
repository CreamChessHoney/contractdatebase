import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { sessionsFor } from './support/sessions';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { MqttService } from '../src/mqtt/mqtt.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SessionQueue } from '../src/session/session-queue';
import { SessionStateService } from '../src/session/session-state.service';
import { Timers } from '../src/session/timers';
import { makeTicket, mysql } from './support/mysql';

mysql('지원서 제출 및 예비 대화 종료', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  const schedule = jest.fn();
  const api = () => request(app.getHttpServer());
  const path = () => `/api/tickets/${fixture.ticket.id}/applications`;
  function token(id: bigint, track: 'ADULT' | 'HIGH_SCHOOL' = 'ADULT') {
    return 'Bearer ' + sessions.token(id, track);
  }
  function act(
    id: bigint,
    action: 'accept-chat' | 'confirm' | 'close',
    user = fixture.host,
  ) {
    return api()
      .post(`/api/applications/${id}/${action}`)
      .set('Authorization', token(user.id));
  }
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MqttService)
      .useValue({ publish: jest.fn() })
      .overrideProvider(SessionQueue)
      .useValue({ schedule })
      .overrideProvider(Timers)
      .useValue({})
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
  });
  beforeEach(async () => {
    schedule.mockClear();
    fixture = await makeTicket(db, 4);
    sessions = await sessionsFor(app, [
      fixture.host,
      ...fixture.guests,
      { id: fixture.guests[0].id, track: 'HIGH_SCHOOL' },
    ]);
  });
  afterEach(async () => {
    await sessions?.close();
    await fixture.cleanup();
  });
  afterAll(async () => {
    await app.close();
  });

  it('50자 지원서 제출 → 방장 목록과 내 현황 → 승인 → 지원자 종료 및 슬롯 재사용', async () => {
    const { ticket, host, guests } = fixture;
    const guestId = guests[0].id;
    await db.application.delete({ where: { id: ticket.applications[0].id } });
    await db.ticket.update({
      where: { id: ticket.id },
      data: { preQuestions: ['A', 'B'] },
    });
    const send = (answers: string[], length: number) =>
      api()
        .post(path())
        .set('Authorization', token(guestId))
        .send({ answers, message: '가'.repeat(length) });
    await send(['O'], 50).expect(400);
    await send(['O', 'Y'], 50).expect(400);
    await send(['O', 'X'], 51).expect(400);
    const result = await send(['O', 'X'], 50).expect(201);
    const row = result.body as { id: string };
    expect(row).toMatchObject({
      guestId: String(guestId),
      status: 'PENDING',
      answers: ['O', 'X'],
      message: '가'.repeat(50),
    });
    const id = BigInt(row.id);
    await api().get(path()).set('Authorization', token(guestId)).expect(403);
    const list = await api()
      .get(path())
      .set('Authorization', token(host.id))
      .expect(200);
    expect(list.body).toHaveLength(4);
    expect(list.body).toContainEqual(row);
    await api()
      .get('/api/applications/me')
      .set('Authorization', token(guestId))
      .expect(200, [row]);
    await act(id, 'close').expect(409);
    await act(id, 'accept-chat').expect(201);
    const [, a, b, c] = ticket.applications;
    await act(a.id, 'accept-chat').expect(201);
    await act(b.id, 'accept-chat').expect(201);
    await act(c.id, 'accept-chat').expect(409);
    await act(id, 'close', guests[1]).expect(403);
    await act(id, 'close', guests[0]).expect(201);
    await act(id, 'close').expect(409);
    await act(c.id, 'accept-chat').expect(201);
    const room = await db.chatRoom.findUniqueOrThrow({
      where: { applicationId: id },
    });
    expect(room.sessionState).toBe('CLOSED');
    expect(app.get(SessionStateService).canSendMessage(room.sessionState)).toBe(
      false,
    );
    expect(room.dueAt!.getTime() - room.expiresAt!.getTime()).toBe(
      7 * 86400000,
    );
    expect(schedule).toHaveBeenCalledWith(room.id);
    expect(
      await db.chatRoom.count({
        where: { ticketId: ticket.id, sessionState: 'PRE_CHAT' },
      }),
    ).toBe(3);
    for (const user of [host, guests[0]]) {
      const saved = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(saved.mannerScore.toString()).toBe(user.mannerScore.toString());
    }
  });

  function submitFirstGuest() {
    return api()
      .post(path())
      .set('Authorization', token(fixture.guests[0].id))
      .send({ answers: [], message: 'test' });
  }

  it('동시 지원과 대화 중 재지원을 막고 종료한 뒤에는 재지원을 허용한다', async () => {
    const { ticket, guests } = fixture;
    await db.application.delete({ where: { id: ticket.applications[0].id } });
    const results = await Promise.all([submitFirstGuest(), submitFirstGuest()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const rows = await db.application.findMany({
      where: { ticketId: ticket.id, guestId: guests[0].id },
    });
    expect(rows).toHaveLength(1);
    await act(rows[0].id, 'accept-chat').expect(201);
    await submitFirstGuest().expect(409);
    await act(rows[0].id, 'close').expect(201);
    await submitFirstGuest().expect(201);
  });

  it('기존 중복 지원서도 한 지원자가 예비 대화 슬롯을 두 개 차지할 수 없다', async () => {
    const { ticket, guests } = fixture;
    const duplicate = await db.application.create({
      data: {
        ticketId: ticket.id,
        guestId: guests[0].id,
        answers: [],
        message: 'test',
      },
    });
    const results = await Promise.all([
      act(duplicate.id, 'accept-chat'),
      act(ticket.applications[0].id, 'accept-chat'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await db.chatRoom.count({ where: { ticketId: ticket.id } })).toBe(1);
  });

  it('체크인이 마감된 OPEN 티켓에서는 지원·승인·확정을 거절하고 종료는 허용한다', async () => {
    const { ticket } = fixture;
    const room = await fixture.createRoom(2);
    await db.application.delete({ where: { id: ticket.applications[0].id } });
    await db.ticket.update({
      where: { id: ticket.id },
      data: { eventDate: new Date(Date.now() - 2 * 86400000) },
    });
    await submitFirstGuest().expect(409);
    await act(ticket.applications[1].id, 'accept-chat').expect(409);
    await act(room.applicationId, 'confirm').expect(409);
    expect(await db.chatRoom.count({ where: { ticketId: ticket.id } })).toBe(1);
    await act(room.applicationId, 'close').expect(201);
  });

  it.each(['host', 'guest'])(
    '%s는 기존 티켓의 약속 시각이 잘못돼도 예비방을 종료할 수 있다',
    async (role) => {
      const { ticket, host, guests } = fixture;
      const room = await fixture.createRoom();
      await db.ticket.update({
        where: { id: ticket.id },
        data: { timeRange: 'legacy' },
      });
      await act(
        room.applicationId,
        'close',
        role === 'host' ? host : guests[0],
      ).expect(201);
      const end = new Date(ticket.eventDate);
      end.setUTCHours(13, 0, 0, 0);
      expect(
        await db.chatRoom.findUniqueOrThrow({ where: { id: room.id } }),
      ).toMatchObject({
        sessionState: 'CLOSED',
        expiresAt: end,
        dueAt: new Date(end.getTime() + 7 * 86400000),
      });
      expect(schedule).toHaveBeenCalledWith(room.id);
    },
  );

  it('인증·트랙·본인 티켓 및 모집 상태를 검사한다', async () => {
    const { ticket, host, guests } = fixture;
    const submit = (jwt: string) =>
      api()
        .post(path())
        .set('Authorization', jwt)
        .send({ answers: [], message: 'test' });
    await api().get('/api/applications/me').expect(401);
    await submit(token(host.id)).expect(403);
    await submit(token(guests[0].id, 'HIGH_SCHOOL')).expect(404);
    for (const status of ['CANCELED', 'MATCHED'] as const) {
      await db.ticket.update({ where: { id: ticket.id }, data: { status } });
      await submit(token(guests[0].id)).expect(409);
    }
    expect(await db.application.count({ where: { ticketId: ticket.id } })).toBe(
      4,
    );
  });

  it('연결된 방이 없으면 지원 상태 변경도 롤백한다', async () => {
    const id = fixture.ticket.applications[0].id;
    await db.application.update({
      where: { id },
      data: { status: 'CHATTING' },
    });
    await act(id, 'close').expect(409);
    expect(
      (await db.application.findUniqueOrThrow({ where: { id } })).status,
    ).toBe('CHATTING');
    expect(schedule).not.toHaveBeenCalled();
  });

  it('방장 종료와 확정 중 하나만 성공하고 두 상태가 일치한다', async () => {
    const { applicationId: id } = await fixture.createRoom();
    const [close, confirm] = await Promise.all([
      act(id, 'close'),
      act(id, 'confirm'),
    ]);
    expect([close.status, confirm.status].sort()).toEqual([201, 409]);
    const saved = await db.application.findUniqueOrThrow({
      where: { id },
      include: { chatRoom: true, ticket: true },
    });
    expect([
      saved.status,
      saved.chatRoom?.sessionState,
      saved.ticket.status,
    ]).toEqual(
      close.status === 201
        ? ['CLOSED', 'CLOSED', 'OPEN']
        : ['CONFIRMED', 'MATCHED', 'MATCHED'],
    );
  });
});
