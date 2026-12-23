import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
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
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  const schedule = jest.fn();
  const api = () => request(app.getHttpServer());
  const path = () => `/api/tickets/${fixture.ticket.id}/applications`;
  function token(id: bigint, track = 'ADULT') {
    return 'Bearer ' + app.get(JwtService).sign({ sub: String(id), track });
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
  });
  afterEach(async () => {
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
