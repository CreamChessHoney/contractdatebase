import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { PrismaService } from '../prisma/prisma.service';
import type { SessionStateService } from './session-state.service';
import { SessionQueue } from './session-queue';
import { Timers } from './timers';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('bullmq', () => ({ Queue: jest.fn(), Worker: jest.fn() }));

describe('Redis 연결 전 장애 복구', () => {
  const original = process.env.DATABASE_URL;
  const room = {
    id: 123n,
    sessionState: 'MATCHED',
    dueAt: new Date(Date.now() + 60000),
  };
  const db = {
    chatRoom: {
      findUnique: jest.fn().mockResolvedValue(room),
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { messages?: unknown } }) =>
          Promise.resolve(where.messages ? [] : [room]),
        ),
    },
  } as unknown as PrismaService;
  const add = jest.fn();
  const redis = new EventEmitter();
  const queueClose = jest.fn();
  const workerClose = jest.fn();
  let ready: () => void;
  let queue: SessionQueue;
  let worker: Timers;
  beforeEach(() => {
    process.env.DATABASE_URL = 'mysql://localhost/oneul_test_queue';
    const connecting = new Promise<void>((resolve) => {
      ready = resolve;
    });
    jest.mocked(Queue).mockImplementation(
      () =>
        ({
          add,
          on: jest.fn(),
          getBackend: () => ({
            client: connecting.then(() => redis),
            close: queueClose,
          }),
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
    await worker.onModuleDestroy();
    await queue.onApplicationShutdown();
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
  it('워커가 시작되지 않은 상태에서도 종료를 기다리지 않는다', async () => {
    await worker.onModuleDestroy();
    expect(workerClose).toHaveBeenCalledWith(true);
  });
});
