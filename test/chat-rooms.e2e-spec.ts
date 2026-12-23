import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { sessionsFor } from './support/sessions';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { MqttService, type ChatMessagePayload } from '../src/mqtt/mqtt.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SessionQueue } from '../src/session/session-queue';
import { Timers } from '../src/session/timers';
import { makeTicket, mysql } from './support/mysql';

mysql('세션 조회와 메시지 전송', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  let roomId: bigint;
  const publish = jest.fn();
  const api = () => request(app.getHttpServer());
  const path = () => `/api/chat-rooms/${roomId}`;
  function auth(id = fixture.host.id) {
    return 'Bearer ' + sessions.token(id);
  }
  function send(content: string, id = fixture.host.id) {
    return api()
      .post(path() + '/messages')
      .set('Authorization', auth(id))
      .send({ content, senderId: '999', msgType: 'SYSTEM' });
  }

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MqttService)
      .useValue({ publish })
      .overrideProvider(SessionQueue)
      .useValue({})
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
    publish.mockReset().mockResolvedValue(undefined);
    fixture = await makeTicket(db, 2);
    sessions = await sessionsFor(app, [fixture.host, ...fixture.guests]);
    roomId = (await fixture.createRoom()).id;
  });
  afterEach(async () => {
    await sessions?.close();
    await fixture.cleanup();
  });
  afterAll(async () => {
    await app.close();
  });

  it('본인 방과 상대 프로필만 노출하고 투표와 비참여자 접근을 차단한다', async () => {
    const { host, guests, createRoom } = fixture;
    await createRoom(1);
    await db.chatRoom.update({
      where: { id: roomId },
      data: { guestVote: 'END', hostVote: 'EXTEND' },
    });
    await api().get(path()).expect(401);
    const list = await api()
      .get('/api/chat-rooms')
      .set('Authorization', auth(guests[0].id))
      .expect(200);
    expect(list.body).toHaveLength(1);
    const [room] = list.body as object[];
    expect(room).toMatchObject({
      id: String(roomId),
      partner: { id: String(host.id) },
    });
    const detail = await api()
      .get(path())
      .set('Authorization', auth())
      .expect(200);
    expect(detail.body).toMatchObject({
      partner: { id: String(guests[0].id) },
      sessionState: 'PRE_CHAT',
      contractCode: null,
      expiresAt: null,
    });
    for (const result of [room, detail.body as object]) {
      expect(result).not.toHaveProperty('guestVote');
      expect(result).not.toHaveProperty('hostVote');
      expect(result).not.toHaveProperty('partner.kakaoId');
    }
    for (const url of [path(), path() + '/messages'])
      await api().get(url).set('Authorization', auth(guests[1].id)).expect(403);
    await send('test', guests[1].id).expect(403);
    expect(publish).not.toHaveBeenCalled();
  });

  it('목록과 상세는 내 도착·투표 여부와 현재 단계의 기한만 제공한다', async () => {
    const { host, guests } = fixture;
    const deadline = new Date(Date.now() + 60000);
    const get = async (id: bigint, list: boolean) => {
      const r = await api()
        .get(list ? '/api/chat-rooms' : path())
        .set('Authorization', auth(id))
        .expect(200);
      return list ? (r.body as object[])[0] : (r.body as object);
    };
    await db.chatRoom.update({
      where: { id: roomId },
      data: {
        sessionState: 'MATCHED',
        hostCheckedAt: new Date(),
        dueAt: deadline,
      },
    });
    expect(await get(host.id, false)).toMatchObject({
      hasCheckedIn: true,
      hasVoted: false,
      passActive: false,
      checkInOpensAt: new Date(deadline.getTime() - 50 * 60_000).toISOString(),
      checkInDeadline: deadline.toISOString(),
      voteDeadline: null,
    });
    expect(await get(guests[0].id, true)).toMatchObject({
      hasCheckedIn: false,
      hasVoted: false,
    });
    await db.chatRoom.update({
      where: { id: roomId },
      data: {
        sessionState: 'ENDING_PROMPT',
        guestCheckedAt: new Date(),
        guestVote: 'EXTEND',
      },
    });
    for (const [id, voted] of [
      [host.id, false],
      [guests[0].id, true],
    ] as const) {
      for (const list of [true, false]) {
        const item = await get(id, list);
        expect(item).toMatchObject({
          hasCheckedIn: true,
          hasVoted: voted,
          checkInDeadline: null,
          voteDeadline: deadline.toISOString(),
        });
        for (const field of [
          'hostVote',
          'guestVote',
          'hostCheckedAt',
          'guestCheckedAt',
          'dueAt',
        ])
          expect(item).not.toHaveProperty(field);
      }
    }
    await db.chatRoom.update({
      where: { id: roomId },
      data: { sessionState: 'CLOSED' },
    });
    expect(await get(host.id, false)).toMatchObject({
      checkInDeadline: null,
      voteDeadline: null,
    });
  });

  it('채팅 빈도 제한은 사용자별로 집계하고 초과 메시지는 저장하거나 발행하지 않는다', async () => {
    const old = process.env.CHAT_RATE_LIMIT;
    process.env.CHAT_RATE_LIMIT = '2';
    try {
      const results = await Promise.all([send('a'), send('b'), send('c')]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 201, 429]);
      await send('guest', fixture.guests[0].id).expect(201);
      expect(await db.chatMessage.count({ where: { roomId } })).toBe(3);
      expect(publish).toHaveBeenCalledTimes(3);
    } finally {
      if (old === undefined) delete process.env.CHAT_RATE_LIMIT;
      else process.env.CHAT_RATE_LIMIT = old;
    }
  });

  it('커밋 후에만 발행하며 브로커 장애가 나도 다음 페이지에서 복구할 수 있다', async () => {
    let visible = false;
    publish.mockImplementationOnce(
      async (_id: bigint, payload: ChatMessagePayload) => {
        visible = !!(await db.chatMessage.findUnique({
          where: { id: BigInt(payload.messageId), roomId },
        }));
        throw new Error('offline');
      },
    );
    const guest = fixture.guests[0].id;
    const first = await send('first', guest).expect(201);
    expect(visible).toBe(true);
    expect(publish).toHaveBeenCalledWith(
      roomId,
      expect.objectContaining({
        type: 'CHAT_MESSAGE',
        senderId: String(guest),
        msgType: 'TEXT',
        messageId: (first.body as { id: string }).id,
      }),
    );
    const second = await send('second').expect(201);
    const get = (query: string) =>
      api()
        .get(path() + '/messages?limit=1&cursor=' + query)
        .set('Authorization', auth())
        .expect(200);
    const page = await get('');
    const cursor = (second.body as { id: string }).id;
    expect(page.body).toEqual({ items: [second.body], nextCursor: cursor });
    await send('third').expect(201);
    expect((await get(cursor)).body).toEqual({
      items: [first.body],
      nextCursor: null,
    });
  });

  it.each(['MATCHED', 'ACTIVE_DATE'] as const)(
    '%s 타이머가 늦어도 기한 이후에는 저장하거나 발행하지 않는다',
    async (sessionState) => {
      const past = new Date(Date.now() - 1000);
      const future = new Date(Date.now() + 600000);
      const where = { id: roomId };
      await db.chatRoom.update({
        where,
        data: {
          sessionState,
          dueAt: past,
          expiresAt: sessionState === 'MATCHED' ? future : past,
        },
      });
      await send('late').expect(409);
      expect(await db.chatMessage.count({ where: { roomId } })).toBe(0);
      expect(publish).not.toHaveBeenCalled();
      await db.chatRoom.update({
        where,
        data: {
          dueAt: future,
          expiresAt:
            sessionState === 'MATCHED'
              ? new Date(future.getTime() + 600000)
              : future,
        },
      });
      await send('on time').expect(201);
      await db.chatRoom.update({
        where,
        data: { sessionState: 'EXTENDED', dueAt: null, expiresAt: past },
      });
      await send('extended').expect(201);
    },
  );

  it('유효하지 않은 유니코드와 TEXT 크기 초과를 400으로 거절한다', async () => {
    await send(String.fromCharCode(0xdfff)).expect(400);
    const content = '가'.repeat(21843) + '𠮷ab';
    expect(Buffer.byteLength(content)).toBe(65535);
    await send(content + 'a').expect(400);
    await send(content).expect(201);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('잘못된 입력과 취소·종료 후 전송을 차단하고 기존 기록은 보존한다', async () => {
    await send('  ').expect(400);
    for (const query of [
      'cursor=-1',
      'cursor=9223372036854775808',
      'limit=0',
      'limit=101',
    ]) {
      await api()
        .get(path() + '/messages?' + query)
        .set('Authorization', auth())
        .expect(400);
    }
    await send('before').expect(201);
    await db.chatRoom.update({
      where: { id: roomId },
      data: { sessionState: 'CLOSED' },
    });
    await send('closed').expect(409);
    await db.chatRoom.update({
      where: { id: roomId },
      data: { sessionState: 'PRE_CHAT' },
    });
    await db.ticket.update({
      where: { id: fixture.ticket.id },
      data: { status: 'CANCELED' },
    });
    await send('canceled').expect(409);
    const history = await api()
      .get(path() + '/messages')
      .set('Authorization', auth())
      .expect(200);
    expect(history.body).toMatchObject({
      items: [{ content: 'before' }],
      nextCursor: null,
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
