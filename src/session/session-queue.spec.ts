import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import type { SessionStateService } from './session-state.service';
import { SessionQueue } from './session-queue';
import { Timers } from './timers';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../mqtt/room-access', () => ({ RoomAccess: class {} }));
jest.mock('../mqtt/mqtt.service', () => ({ MqttService: class {} }));
jest.mock('bullmq', () => ({ Queue: jest.fn(), Worker: jest.fn() }));

describe('Redis 연결 전 장애 복구', () => {
  const original = process.env.DATABASE_URL;
  const room = {
    id: 123n,
    sessionState: 'MATCHED',
    dueAt: new Date(Date.now() + 60000),
  };
  const findRoom = jest.fn().mockResolvedValue(room);
  const findRooms = jest
    .fn()
    .mockImplementation(({ where }: { where: { messages?: unknown } }) =>
      Promise.resolve(where.messages ? [] : [room]),
    );
  const db = {
    chatRoom: {
      findUnique: findRoom,
      findMany: findRooms,
    },
  } as unknown as PrismaService;
  const add = jest.fn();
  const redis = new EventEmitter();
  const queueClose = jest.fn();
  const workerClose = jest.fn();
  let ready: () => void;
  let rejectStartup: (reason: Error) => void;
  let queue: SessionQueue;
  let worker: Timers;
  beforeEach(() => {
    process.env.DATABASE_URL = 'mysql://localhost/oneul_test_queue';
    const connecting = new Promise<void>((resolve, reject) => {
      ready = resolve;
      rejectStartup = reject;
    });
    const backend = { client: connecting.then(() => redis), close: queueClose };
    jest.mocked(Queue).mockImplementation(
      () =>
        ({
          add,
          on: jest.fn(),
          getBackend: () => backend,
          close: queueClose,
        }) as unknown as Queue,
    );
    jest
      .mocked(Worker)
      .mockImplementation(
        () => ({ on: jest.fn(), close: workerClose }) as unknown as Worker,
      );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    queue = new SessionQueue(db);
    worker = new Timers(db, {} as SessionStateService, queue);
    worker.onModuleInit();
  });
  afterEach(async () => {
    jest.useRealTimers();
    await worker.onModuleDestroy();
    await queue.beforeApplicationShutdown();
    redis.removeAllListeners();
    jest.restoreAllMocks();
    jest.clearAllMocks();
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  });

  it('최초 연결을 기다리는 add를 요청 경로에서 실행하지 않고 연결 후 DB 기한으로 복구한다', async () => {
    await queue.schedule(room.id);
    expect(add).not.toHaveBeenCalled();
    ready();
    await new Promise((resolve) => setImmediate(resolve));
    expect(add).toHaveBeenCalledWith(
      'session',
      { id: '123', state: 'MATCHED', deadline: room.dueAt.getTime() },
      expect.objectContaining({ jobId: '123-MATCHED-' + room.dueAt.getTime() }),
    );
  });
  it('연결 후 다시 끊기면 예약을 보류하고 재접속 시 누락분을 복원한다', async () => {
    ready();
    await new Promise((resolve) => setImmediate(resolve));
    redis.emit('close');
    add.mockClear();
    await queue.schedule(room.id);
    expect(add).not.toHaveBeenCalled();
    redis.emit('ready');
    await new Promise((resolve) => setImmediate(resolve));
    expect(add).toHaveBeenCalledTimes(1);
  });
  it('기존 CLOSED 예약과 충돌하지 않게 7일 시한 10분 전에 파기를 예약한다', async () => {
    ready();
    await new Promise((resolve) => setImmediate(resolve));
    add.mockClear();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const deadline = now + 11 * 60_000;
    findRoom.mockResolvedValueOnce({
      id: room.id,
      sessionState: 'CLOSED',
      dueAt: new Date(deadline),
    });
    await queue.schedule(room.id);
    expect(add).toHaveBeenCalledWith(
      'session',
      { id: '123', state: 'CLOSED', deadline },
      expect.objectContaining({
        delay: 60_000,
        jobId: `123-CLOSED-${deadline}-${now + 60_000}`,
      }),
    );
  });
  it('워커가 시작되지 않은 상태에서도 종료를 기다리지 않는다', async () => {
    await worker.onModuleDestroy();
    expect(workerClose).toHaveBeenCalledWith(true);
  });
  it('초기 버전 조회가 실패하면 새 큐를 만들고 저장된 기한을 복구한다', async () => {
    jest.useFakeTimers();
    const replacement = new EventEmitter();
    jest.mocked(Queue).mockImplementation(
      () =>
        ({
          add,
          on: jest.fn(),
          getBackend: () => ({
            client: Promise.resolve(replacement),
            close: queueClose,
          }),
        }) as unknown as Queue,
    );
    rejectStartup(new Error('Command timed out'));
    await jest.advanceTimersByTimeAsync(5000);
    expect(queueClose).toHaveBeenCalledWith(true);
    expect(Queue).toHaveBeenCalledTimes(2);
    expect(queue.connected).toBe(true);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ id: String(room.id) }),
      expect.anything(),
    );
  });

  it('종료를 시작하면 대기 중인 초기화 재시도를 취소한다', async () => {
    jest.useFakeTimers();
    rejectStartup(new Error('Command timed out'));
    await jest.advanceTimersByTimeAsync(0);
    await queue.beforeApplicationShutdown();
    await jest.advanceTimersByTimeAsync(60000);
    expect(Queue).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
  });

  it('종료는 진행 중인 DB 복구를 기다리고 다시 예약하지 않는다', async () => {
    let finish!: () => void;
    findRooms.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve([room]);
      }),
    );
    ready();
    await new Promise((resolve) => setImmediate(resolve));
    const closed = jest.fn();
    const shutdown = queue.beforeApplicationShutdown().then(closed);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).not.toHaveBeenCalled();
    finish();
    await shutdown;
    expect(add).not.toHaveBeenCalled();
    redis.emit('ready');
    expect(queue.connected).toBe(false);
  });

  it('종료는 실행 중인 파기를 기다리고 이후에는 새 파기를 시작하지 않는다', async () => {
    await worker.purgeOverdue();
    let finish!: () => void;
    findRooms.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
    );
    const sweep = worker.purgeOverdue();
    const closed = jest.fn();
    const shutdown = worker.onModuleDestroy().then(closed);
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).not.toHaveBeenCalled();
    finish();
    await Promise.all([shutdown, sweep]);
    findRooms.mockClear();
    await worker.purgeOverdue();
    expect(findRooms).not.toHaveBeenCalled();
  });
});
