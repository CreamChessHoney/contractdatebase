import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { connectAsync, type MqttClient } from 'mqtt';
import { setTimeout as pause } from 'node:timers/promises';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { RoomAccess } from '../src/mqtt/room-access';
import { BrokerControl } from '../src/mqtt/broker-control';
import { AccessSessions } from '../src/auth/access-sessions';
import { SessionStateService } from '../src/session/session-state.service';
import { SessionQueue } from '../src/session/session-queue';
import { PrismaService } from '../src/prisma/prisma.service';
import { makeTicket, mysql } from './support/mysql';
import { sessionsFor } from './support/sessions';

type Grant = {
  username: string;
  clientId: string;
  password: string;
  topic: string;
  sessionTopic: string;
  expiresAt: string;
};
const live =
  process.env.MQTT_TEST_ADMIN_PASSWORD &&
  process.env.MQTT_TEST_DYNAMIC_URL &&
  process.env.MQTT_TEST_DYNAMIC_READER_URL
    ? mysql
    : describe.skip;
live('채팅방 구독권 발급·회수 (실제 Mosquitto)', () => {
  const original = { ...process.env };
  let app: INestApplication<App>;
  let db: PrismaService;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let reader: MqttClient | undefined;
  let id: bigint;
  const api = () => request(app.getHttpServer());
  const room = () => '/api/chat-rooms/' + id;
  const subscribe = (uid = fixture.host.id) =>
    api()
      .post(room() + '/subscription')
      .auth(sessions.token(uid), { type: 'bearer' });
  const open = ({ username, password, clientId }: Grant) =>
    connectAsync(
      process.env.MQTT_TEST_DYNAMIC_READER_URL!,
      {
        username,
        password,
        clientId,
        protocolVersion: 5,
        reconnectPeriod: 0,
        connectTimeout: 2000,
      },
      false,
    );
  async function grant() {
    const r = await subscribe().expect(201).expect('cache-control', 'no-store');
    const credentials = r.body as Grant;
    expect(credentials.topic).toBe('couple/' + id + '/chat');
    expect(credentials.password).not.toBe(process.env.MQTT_PASSWORD);
    expect(credentials.password).not.toBe(process.env.MQTT_ADMIN_PASSWORD);
    expect(Date.parse(credentials.expiresAt)).toBeGreaterThan(Date.now());
    reader = await open(credentials);
    await reader.subscribeAsync(credentials.topic, { qos: 1 });
    return credentials;
  }
  async function expectRevoked(credentials: Grant) {
    for (let i = 0; i < 30 && reader?.connected; i++) await pause(50);
    expect(reader?.connected).toBe(false);
    await expect(open(credentials)).rejects.toThrow(/not authorized/i);
  }
  beforeAll(async () => {
    if (!process.env.MQTT_TEST_PUBLISH_PASSWORD)
      throw new Error('MQTT_TEST_PUBLISH_PASSWORD is required');
    process.env.MQTT_PASSWORD = process.env.MQTT_TEST_PUBLISH_PASSWORD;
    process.env.MQTT_ADMIN_PASSWORD = process.env.MQTT_TEST_ADMIN_PASSWORD!;
    process.env.MQTT_URL = process.env.MQTT_TEST_DYNAMIC_URL!;
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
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
    sessions = await sessionsFor(app, [
      fixture.host,
      ...fixture.guests,
      { id: fixture.host.id, track: 'HIGH_SCHOOL' },
    ]);
    id = (await fixture.createRoom()).id;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await reader?.endAsync(true);
    reader = undefined;
    await sessions.close();
    await fixture.cleanup();
  });
  afterAll(async () => {
    await app.close();
    process.env = original;
  });

  it('인증한 참여자에게만 권한을 준다', async () => {
    await api()
      .post(room() + '/subscription')
      .expect(401);
    await subscribe(fixture.guests[1].id).expect(403);
    await api()
      .post(room() + '/subscription')
      .auth(sessions.token(fixture.host.id, 'HIGH_SCHOOL'), { type: 'bearer' })
      .expect(404);
    await db.chatRoom.update({
      where: { id },
      data: { sessionState: 'CLOSED' },
    });
    await subscribe().expect(409);
  });
  it('방별 구독만 허용하고 REST 저장 후 QoS 1 수신, 종료 시 접속과 재연결을 차단한다', async () => {
    const credentials = await grant();
    const client = reader!;
    await expect(client.subscribeAsync('couple/+/chat')).rejects.toThrow();
    await expect(
      client.subscribeAsync('couple/' + (id + 1n) + '/chat'),
    ).rejects.toThrow();
    await expect(
      client.publishAsync(credentials.topic, 'denied', { qos: 1 }),
    ).rejects.toThrow(/not authorized/i);
    const messages: { topic: string; id: string; qos: number }[] = [];
    client.on('message', (topic, body, packet) =>
      messages.push({
        topic,
        id: (JSON.parse(body.toString()) as { messageId: string }).messageId,
        qos: packet.qos,
      }),
    );
    const r = await api()
      .post(room() + '/messages')
      .auth(sessions.token(fixture.guests[0].id), { type: 'bearer' })
      .send({ content: 'hello' })
      .expect(201);
    for (let n = 0; !messages.length && n < 20; n++) await pause(50);
    expect(messages).toEqual([
      { topic: credentials.topic, id: (r.body as { id: string }).id, qos: 1 },
    ]);
    await api()
      .post('/api/applications/' + fixture.ticket.applications[0].id + '/close')
      .auth(sessions.token(fixture.host.id), { type: 'bearer' })
      .expect(201);
    await expectRevoked(credentials);
    await subscribe().expect(409);
  });
  it('로그아웃하면 이 로그인 세션의 구독권을 회수한다', async () => {
    const credentials = await grant();
    await api()
      .post('/api/auth/logout')
      .auth(sessions.token(fixture.host.id), { type: 'bearer' })
      .expect(204);
    await expectRevoked(credentials);
  });
  it('구독 권한 확인이 밀려도 연장 확정 뒤 이전 투표 시작 알림을 보내지 않는다', async () => {
    const { sessionTopic } = await grant();
    const client = reader!;
    await client.subscribeAsync(sessionTopic, { qos: 1 });
    const states: string[] = [];
    client.on('message', (_topic, payload) =>
      states.push(
        (JSON.parse(payload.toString()) as { sessionState: string })
          .sessionState,
      ),
    );
    const access = app.get(RoomAccess);
    const queue = app.get(SessionQueue);
    let resume!: () => void;
    let notify!: () => void;
    const entered = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const check = access.beforePublish.bind(
      access,
    ) as RoomAccess['beforePublish'];
    jest
      .spyOn(access, 'beforePublish')
      .mockImplementationOnce(async (roomId) => {
        await check(roomId);
        notify();
        await waiting;
      });
    await db.chatRoom.update({
      where: { id },
      data: {
        sessionState: 'ENDING_PROMPT',
        dueAt: new Date(Date.now() + 60000),
      },
    });
    const slow = queue.schedule(id);
    await entered;
    try {
      await db.chatRoom.update({
        where: { id },
        data: { sessionState: 'EXTENDED', dueAt: null },
      });
      await queue.schedule(id);
    } finally {
      resume();
      await slow;
    }
    await pause(120);
    expect(states).toEqual(['EXTENDED']);
  });
  it('양측 체크인, 투표 시작과 연장 확정만 별도 토픽에 알리고 개인 투표는 공개하지 않는다', async () => {
    const { sessionTopic } = await grant();
    expect(sessionTopic).toBe('couple/' + id + '/session');
    const events: unknown[] = [];
    const client = reader!;
    await client.subscribeAsync(sessionTopic, { qos: 1 });
    await expect(client.subscribeAsync('couple/+/session')).rejects.toThrow();
    await expect(
      client.subscribeAsync('couple/' + (id + 1n) + '/session'),
    ).rejects.toThrow();
    await expect(
      client.publishAsync(sessionTopic, 'denied', { qos: 1 }),
    ).rejects.toThrow();
    client.on('message', (topic, payload, packet) => {
      if (topic === sessionTopic && packet.qos === 1 && !packet.retain)
        events.push(JSON.parse(payload.toString()));
    });
    const host = fixture.host.id,
      guest = fixture.guests[0].id;
    const action = (uid: bigint, vote?: string) =>
      api()
        .post(room() + (vote ? '/vote' : '/check-in'))
        .auth(sessions.token(uid), { type: 'bearer' })
        .send(vote ? { vote } : {})
        .expect(201);
    const detail = async () =>
      (
        await api()
          .get(room())
          .auth(sessions.token(host), { type: 'bearer' })
          .expect(200)
      ).body as { passActive: boolean; voteDeadline: string };
    const expectEvents = async (n: number) => {
      for (let i = 0; i < 20 && events.length < n; i++) await pause(50);
      expect(events).toHaveLength(n);
    };
    const event = { type: 'SESSION_CHANGED', roomId: String(id) };
    await db.chatRoom.update({
      where: { id },
      data: {
        sessionState: 'MATCHED',
        dueAt: new Date(Date.now() + 30000),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    await action(host);
    expect((await detail()).passActive).toBe(false);
    await action(guest);
    expect((await detail()).passActive).toBe(true);
    await expectEvents(1);
    expect(events[0]).toEqual({
      ...event,
      sessionState: 'ACTIVE_DATE',
      voteDeadline: null,
    });
    const expired = new Date(Date.now() - 100);
    await db.chatRoom.update({
      where: { id },
      data: { expiresAt: expired, dueAt: expired },
    });
    expect((await detail()).passActive).toBe(false);
    await app.get(SessionStateService).transition(id, 'EXPIRE');
    const { voteDeadline } = await detail();
    await expectEvents(2);
    expect(events[1]).toEqual({
      ...event,
      sessionState: 'ENDING_PROMPT',
      voteDeadline,
    });
    await action(guest, 'EXTEND');
    await pause(50);
    expect(events).toHaveLength(2);
    await action(host, 'EXTEND');
    await expectEvents(3);
    expect(events[2]).toEqual({
      ...event,
      sessionState: 'EXTENDED',
      voteDeadline: null,
    });
    expect((await detail()).passActive).toBe(false);
  });
  it('관리 연결 장애로 회수에 실패해도 로그아웃한 사람이 새 메시지를 받지 않는다', async () => {
    const credentials = await grant();
    const messages: unknown[] = [];
    reader!.on('message', (_topic, payload) => messages.push(payload));
    const unavailable = jest
      .spyOn(app.get(BrokerControl), 'request')
      .mockRejectedValue(new Error('offline'));
    await api()
      .post('/api/auth/logout')
      .auth(sessions.token(fixture.host.id), { type: 'bearer' })
      .expect(204);
    const guest = () =>
      api()
        .post(room() + '/messages')
        .auth(sessions.token(fixture.guests[0].id), { type: 'bearer' })
        .send({ content: '관리 연결 장애 중에도 보존' });
    const stored = await guest().expect(201);
    await pause(100);
    expect(messages).toHaveLength(0);
    expect(
      await db.chatMessage.count({
        where: { roomId: id, id: BigInt((stored.body as { id: string }).id) },
      }),
    ).toBe(1);
    unavailable.mockRestore();
    await guest().expect(201);
    await expectRevoked(credentials);
    expect(messages).toHaveLength(0);
  });
  it('만료된 권한은 주기 점검에서 회수하며 갱신한 권한으로 재접속할 수 있다', async () => {
    const credentials = await grant();
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(credentials.expiresAt));
    await app.get(RoomAccess).reconcile();
    now.mockRestore();
    await expectRevoked(credentials);
    await reader?.endAsync(true);
    const next = await grant();
    expect(next.username).not.toBe(credentials.username);
    await api()
      .delete(room() + '/subscription')
      .auth(sessions.token(fixture.host.id), { type: 'bearer' })
      .expect(204);
    await expectRevoked(next);
  });

  it('한쪽의 구독 해제는 상대 권한을 유지하고 티켓 취소는 양쪽 모두 차단한다', async () => {
    const host = await grant();
    const guestGrant = (await subscribe(fixture.guests[0].id).expect(201))
      .body as Grant;
    const guest = await open(guestGrant);
    try {
      await api()
        .delete(room() + '/subscription')
        .auth(sessions.token(fixture.host.id), { type: 'bearer' })
        .expect(204);
      await expectRevoked(host);
      expect(guest.connected).toBe(true);
      await api()
        .patch('/api/tickets/' + fixture.ticket.id + '/cancel')
        .auth(sessions.token(fixture.host.id), { type: 'bearer' })
        .expect(200);
      for (let i = 0; i < 30 && guest.connected; i++) await pause(50);
      expect(guest.connected).toBe(false);
      await expect(open(guestGrant)).rejects.toThrow(/not authorized/i);
    } finally {
      await guest.endAsync(true);
    }
  });
  it('로그아웃 중 회수 작업을 놓쳐도 DB·Redis 점검으로 남은 권한을 제거한다', async () => {
    const credentials = await grant();
    await sessions.close();
    await app.get(RoomAccess).reconcile();
    await expectRevoked(credentials);
  });

  it('직접 해제에 실패하면 성공을 알리지 않고 재시도할 수 있다', async () => {
    const credentials = await grant();
    const unsubscribe = () =>
      api()
        .delete(room() + '/subscription')
        .auth(sessions.token(fixture.host.id), { type: 'bearer' });
    jest
      .spyOn(app.get(BrokerControl), 'request')
      .mockRejectedValueOnce(new Error('offline'));
    await unsubscribe().expect(503);
    expect(reader?.connected).toBe(true);
    await unsubscribe().expect(204);
    await expectRevoked(credentials);
  });
  it('세션 기한에 도달하면 다음 주기 점검 전에 연결을 끊는다', async () => {
    jest
      .spyOn(app.get(AccessSessions), 'deadline')
      .mockResolvedValueOnce(Date.now() + 900);
    const credentials = await grant();
    await pause(Math.max(0, Date.parse(credentials.expiresAt) - Date.now()));
    await expectRevoked(credentials);
  });
});
