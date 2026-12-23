import { randomUUID } from 'node:crypto';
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

const input = {
  region: 'JAMSIL',
  placeName: '잠실',
  eventDate: '2026-12-24',
  timeRange: '12:00~19:00',
  story: '같이 가요',
  costLabel: '무료',
  skinshipRule: 'LIGHT_ARM',
  callingRule: 'POLITE',
  isUrgent: true,
  preQuestions: ['야외 활동 좋아하세요?'],
};

mysql('티켓 발행과 취소', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  const schedule = jest.fn();
  const previous = process.env.ENABLE_DEV_AUTH;
  const prefix = randomUUID();
  const api = () => request(app.getHttpServer());
  beforeAll(async () => {
    process.env.ENABLE_DEV_AUTH = 'true';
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
  beforeEach(() => {
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-12-23T12:00:00+09:00'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.ENABLE_DEV_AUTH;
    else process.env.ENABLE_DEV_AUTH = previous;
    const where = { kakaoId: { startsWith: prefix } };
    await db.ticket.deleteMany({ where: { host: where } });
    await db.user.deleteMany({ where });
    await app.close();
  });

  async function login(ageRange: string) {
    const res = await api()
      .post('/api/auth/dev')
      .send({
        kakaoId: prefix + ageRange,
        ...(ageRange === '15~19'
          ? { birthyear: '2010', birthday: '0101' }
          : {}),
        gender: 'M',
        nickname: 'test',
        ageRange,
      })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  }

  it('dev 로그인 → 발행 → 필터 목록 → 상세 → 취소, 양쪽 트랙 격리', async () => {
    const adult = await login('20~29');
    const teen = await login('15~19');
    const post = (token: string, eventDate: string) =>
      api()
        .post('/api/tickets')
        .auth(token, { type: 'bearer' })
        .send({ ...input, track: 'ADULT', eventDate })
        .expect(201);
    const a = (await post(adult, '2026-12-24')).body as { id: string };
    const b = (await post(teen, '2026-12-25')).body as { id: string };
    expect(a).toMatchObject({
      track: 'ADULT',
      skinshipRule: 'LIGHT_ARM',
      eventDate: '2026-12-24',
    });
    expect(
      await db.ticket.findUniqueOrThrow({ where: { id: BigInt(b.id) } }),
    ).toMatchObject({ track: 'HIGH_SCHOOL', skinshipRule: 'NONE' });
    const list = async (query = {}) =>
      (
        await api()
          .get('/api/tickets')
          .auth(adult, { type: 'bearer' })
          .query(query)
          .expect(200)
      ).body as { id: string }[];
    expect((await list()).map((t) => t.id)).not.toContain(b.id);
    expect(
      (
        await list({
          region: 'JAMSIL',
          status: 'OPEN',
          eventDate: input.eventDate,
        })
      ).map((t) => t.id),
    ).toContain(a.id);
    for (const query of [
      { region: 'ETC' },
      { status: 'MATCHED' },
      { eventDate: '2026-12-25' },
    ]) {
      expect((await list(query)).map((t) => t.id)).not.toContain(a.id);
    }
    const path = `/api/tickets/${a.id}`;
    await api().get(path).expect(401);
    await api().get(path).auth(teen, { type: 'bearer' }).expect(404);
    await api()
      .patch(path + '/cancel')
      .auth(teen, { type: 'bearer' })
      .expect(404);
    const detail = await api()
      .get(path)
      .auth(adult, { type: 'bearer' })
      .expect(200);
    expect(detail.body).toMatchObject({ applicationCount: 0 });
    await api()
      .patch(path + '/cancel')
      .auth(adult, { type: 'bearer' })
      .expect(200, { id: a.id, status: 'CANCELED' });
    await api()
      .patch(path + '/cancel')
      .auth(adult, { type: 'bearer' })
      .expect(409);
  });

  it('잘못된 날짜, 시간대, 질문 수를 거절하고 저장하지 않는다', async () => {
    const jwt = await login('20~29');
    const count = () =>
      db.ticket.count({ where: { host: { kakaoId: prefix + '20~29' } } });
    const before = await count();
    for (const invalid of [
      ...[
        '2026-12-23',
        '2026-12-26',
        '2025-12-24',
        '2026/12/24',
        '2026-12-24T00:00:00Z',
      ].map((eventDate) => ({ eventDate })),
      { timeRange: '12:00-16:00' },
      { timeRange: '12:00~11:00' },
      { timeRange: '21:40~22:00' },
      { preQuestions: ['a', 'b', 'c', 'd'] },
    ])
      await api()
        .post('/api/tickets')
        .auth(jwt, { type: 'bearer' })
        .send({ ...input, ...invalid })
        .expect(400);
    expect(await count()).toBe(before);
  });

  it.each([
    ['15~19', '20:00', '20:01'],
    ['20~29', '22:00', '22:01'],
  ])(
    '%s 트랙의 종료 시각까지 허용하고 그 이후는 거절한다',
    async (age, end, late) => {
      const jwt = await login(age);
      const post = (time: string) =>
        api()
          .post('/api/tickets')
          .auth(jwt, { type: 'bearer' })
          .send({ ...input, timeRange: '12:00~' + time });
      await post(end).expect(201);
      await post(late).expect(400);
    },
  );

  it('체크인 마감 직전까지만 티켓을 발행한다', async () => {
    const cutoff = Date.parse('2026-12-24T12:20:00+09:00');
    jest.mocked(Date.now).mockReturnValue(cutoff - 1);
    const jwt = await login('20~29');
    const post = () =>
      api().post('/api/tickets').auth(jwt, { type: 'bearer' }).send(input);
    await post().expect(201);
    jest.mocked(Date.now).mockReturnValue(cutoff);
    await post().expect(409);
  });

  function token(id: bigint) {
    return sessions.token(id);
  }
  it('방장 취소 시 지원과 예비방을 닫고 점수 변경 없이 파기만 예약한다', async () => {
    const { host, guests, ticket, createRoom, cleanup } = await makeTicket(
      db,
      2,
    );
    try {
      sessions = await sessionsFor(app, [host, ...guests]);
      const room = await createRoom();
      const path = `/api/tickets/${ticket.id}`;
      const auth = { type: 'bearer' } as const;
      const jwt = token(host.id);
      const detail = await api().get(path).auth(jwt, auth).expect(200);
      expect(detail.body).toMatchObject({ applicationCount: 2 });
      await api()
        .patch(path + '/cancel')
        .auth(token(guests[0].id), auth)
        .expect(403);
      await api()
        .patch(path + '/cancel')
        .auth(jwt, auth)
        .expect(200);
      const ticketId = ticket.id;
      expect(
        await db.application.count({ where: { ticketId, status: 'CLOSED' } }),
      ).toBe(2);
      const end = new Date(ticket.eventDate);
      end.setUTCHours(13, 0, 0, 0);
      const closed = await db.chatRoom.findUniqueOrThrow({
        where: { id: room.id },
      });
      expect(closed).toMatchObject({
        sessionState: 'CLOSED',
        expiresAt: end,
        dueAt: new Date(end.getTime() + 7 * 86400000),
      });
      expect(
        app.get(SessionStateService).canSendMessage(closed.sessionState),
      ).toBe(false);
      expect(schedule).toHaveBeenCalledWith(room.id);
      for (const user of [host, guests[0]]) {
        const saved = await db.user.findUniqueOrThrow({
          where: { id: user.id },
        });
        expect(saved.mannerScore.toString()).toBe(user.mannerScore.toString());
      }
      await api()
        .post(`/api/applications/${ticket.applications[1].id}/accept-chat`)
        .auth(jwt, auth)
        .expect(409);
      await api()
        .post(`/api/applications/${room.applicationId}/confirm`)
        .auth(jwt, auth)
        .expect(409);
    } finally {
      await sessions?.close();
      await cleanup();
    }
  });

  it('동시 확정과 취소는 한쪽만 성공한다', async () => {
    const { host, guests, ticket, createRoom, cleanup } = await makeTicket(db);
    try {
      sessions = await sessionsFor(app, [host, ...guests]);
      const room = await createRoom();
      const jwt = token(host.id);
      const [confirm, cancel] = await Promise.all([
        api()
          .post(`/api/applications/${room.applicationId}/confirm`)
          .auth(jwt, { type: 'bearer' }),
        api()
          .patch(`/api/tickets/${ticket.id}/cancel`)
          .auth(jwt, { type: 'bearer' }),
      ]);
      expect([
        [201, 409],
        [409, 200],
      ]).toContainEqual([confirm.status, cancel.status]);
      const saved = await db.ticket.findUniqueOrThrow({
        where: { id: ticket.id },
      });
      expect(saved.status).toBe(cancel.status === 200 ? 'CANCELED' : 'MATCHED');
    } finally {
      await sessions?.close();
      await cleanup();
    }
  });
});
