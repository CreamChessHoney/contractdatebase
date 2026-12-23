import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { sessionsFor } from './support/sessions';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { SessionQueue } from '../src/session/session-queue';
import { Timers } from '../src/session/timers';
import { makeTicket, mysql } from './support/mysql';

mysql('세션 체크인 및 비밀 투표', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  let id: bigint;
  const schedule = jest.fn();
  const room = () => db.chatRoom.findUniqueOrThrow({ where: { id } });
  const post = (userId: bigint, vote?: string) => {
    const jwt = sessions.token(userId);
    return request(app.getHttpServer())
      .post(`/api/chat-rooms/${id}/${vote ? 'vote' : 'check-in'}`)
      .auth(jwt, { type: 'bearer' })
      .send(vote ? { vote } : {});
  };
  function prepare(sessionState: 'MATCHED' | 'ENDING_PROMPT', delta = 600000) {
    const now = Date.now();
    return db.chatRoom.update({
      where: { id },
      data: {
        sessionState,
        dueAt: new Date(now + delta),
        expiresAt: new Date(
          now + (sessionState === 'MATCHED' ? 3600000 : -1200000),
        ),
      },
    });
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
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
    fixture = await makeTicket(db, 2);
    sessions = await sessionsFor(app, [fixture.host, ...fixture.guests]);
    id = (await fixture.createRoom()).id;
    schedule.mockClear();
  });
  afterEach(async () => {
    await sessions?.close();
    await fixture.cleanup();
  });
  afterAll(async () => {
    await app.close();
  });

  it('인증, 참여자, 상태, 입력 및 마감 시각을 검사한다', async () => {
    const { host, guests } = fixture;
    for (const action of ['check-in', 'vote'])
      await request(app.getHttpServer())
        .post(`/api/chat-rooms/${id}/${action}`)
        .expect(401);
    await post(host.id).expect(409);
    await post(host.id, 'END').expect(409);
    await prepare('MATCHED', 3600000);
    await post(host.id).expect(409);
    await prepare('MATCHED', -1);
    await post(host.id).expect(409);
    await prepare('MATCHED');
    await post(guests[1].id).expect(403);
    await prepare('ENDING_PROMPT');
    await post(guests[1].id, 'EXTEND').expect(403);
    await post(host.id, 'NONE').expect(400);
    await prepare('ENDING_PROMPT', -1);
    await post(host.id, 'END').expect(409);
    expect(await room()).toMatchObject({
      hostCheckedAt: null,
      guestCheckedAt: null,
      hostVote: 'NONE',
      guestVote: 'NONE',
    });
    expect(schedule).not.toHaveBeenCalled();
  });

  it('첫 도착 후 중복은 거절하고 두 번째 도착으로 체크인을 완료한다', async () => {
    await prepare('MATCHED');
    const { host, guests } = fixture;
    await post(host.id).expect(201, { sessionState: 'MATCHED' });
    const first = await room();
    expect(first.hostCheckedAt).toBeInstanceOf(Date);
    expect(first).toMatchObject({
      guestCheckedAt: null,
      checkedInAt: null,
    });
    await post(host.id).expect(409);
    await post(guests[0].id).expect(201, { sessionState: 'ACTIVE_DATE' });
    const saved = await room();
    expect(saved.checkedInAt).toEqual(saved.guestCheckedAt);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it('행사 종료 전에는 투표로 방을 닫을 수 없다', async () => {
    await prepare('ENDING_PROMPT');
    await db.chatRoom.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() + 60000) },
    });
    await post(fixture.host.id, 'END').expect(409);
    expect(await room()).toMatchObject({
      sessionState: 'ENDING_PROMPT',
      hostVote: 'NONE',
    });
    expect(schedule).not.toHaveBeenCalled();
  });

  it('첫 연장 표는 마감 예약을 유지하고 중복 표를 거절한다', async () => {
    const { dueAt } = await prepare('ENDING_PROMPT');
    const { host, guests } = fixture;
    await post(guests[0].id, 'EXTEND').expect(201, {
      sessionState: 'ENDING_PROMPT',
    });
    await post(guests[0].id, 'END').expect(409);
    expect(await room()).toMatchObject({
      hostVote: 'NONE',
      guestVote: 'EXTEND',
      dueAt,
    });
    expect(schedule).not.toHaveBeenCalled();
    await post(host.id, 'END').expect(201, { sessionState: 'CLOSED' });
    expect(await room()).toMatchObject({
      hostVote: 'END',
      guestVote: 'EXTEND',
      sessionState: 'CLOSED',
    });
    expect(schedule).toHaveBeenCalledWith(id);
  });

  it.each([
    ['MATCHED', undefined, 'ACTIVE_DATE'],
    ['ENDING_PROMPT', 'EXTEND', 'EXTENDED'],
    ['ENDING_PROMPT', 'END', 'CLOSED'],
  ] as const)(
    '동시 요청 %s / %s로 한 번만 전이한다',
    async (state, vote, final) => {
      await prepare(state);
      const results = await Promise.all([
        post(fixture.host.id, vote),
        post(fixture.guests[0].id, vote),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(
        vote === 'END' ? [201, 409] : [201, 201],
      );
      expect((await room()).sessionState).toBe(final);
      expect(schedule).toHaveBeenCalledTimes(1);
    },
  );
});
