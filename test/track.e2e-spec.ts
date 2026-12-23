import { sessionsFor } from './support/sessions';
import { randomUUID } from 'node:crypto';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { scope } from '../src/prisma/track';

const integration =
  process.env.DATABASE_URL &&
  new URL(process.env.DATABASE_URL).pathname.startsWith('/oneul_test_')
    ? describe
    : describe.skip;

integration('트랙 격리 (MySQL)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let sessions: Awaited<ReturnType<typeof sessionsFor>>;
  let adult: bigint, student: bigint, ticketId: bigint;
  const key = randomUUID();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    db = app.get(PrismaService);
    adult = (
      await db.user.create({
        data: {
          kakaoId: key + 'A',
          nickname: 'A',
          gender: 'M',
          track: 'ADULT',
        },
      })
    ).id;
    sessions = await sessionsFor(app, [
      { id: adult, track: 'ADULT' },
      { id: adult, track: 'HIGH_SCHOOL' },
    ]);
    student = (
      await db.user.create({
        data: {
          kakaoId: key + 'H',
          nickname: 'H',
          gender: 'F',
          track: 'HIGH_SCHOOL',
        },
      })
    ).id;
    ticketId = (
      await db.ticket.create({
        data: {
          hostId: adult,
          track: 'ADULT',
          region: 'ETC',
          placeName: 'test',
          eventDate: new Date(),
          timeRange: '12:00~14:00',
          story: '',
          costLabel: '',
          skinshipRule: 'NONE',
          callingRule: 'POLITE',
          preQuestions: [],
          applications: {
            create: {
              guestId: student,
              answers: [],
              message: '다른 트랙의 지원서',
            },
          },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await sessions?.close();
    if (ticketId) {
      await db.application.deleteMany({ where: { ticketId } });
      await db.ticket.delete({ where: { id: ticketId } });
    }
    if (db)
      await db.user.deleteMany({
        where: { kakaoId: { in: [key + 'A', key + 'H'] } },
      });
    await app?.close();
  });

  it('서명된 토큰이어도 트랙이 빠지거나 유효하지 않으면 거절한다', async () => {
    for (const track of [undefined, 'UNKNOWN']) {
      const token = app.get(JwtService).sign({ sub: String(adult), track });
      await request(app.getHttpServer())
        .get('/users/me')
        .auth(token, { type: 'bearer' })
        .expect(401);
    }
  });

  it('두 요청의 동일한 ID는 해당 트랙에서만 보인다', async () => {
    await Promise.all(
      (['ADULT', 'HIGH_SCHOOL'] as const).map(async (track) => {
        const token = sessions.token(adult, track);
        await request(app.getHttpServer())
          .get('/users/me')
          .auth(token, { type: 'bearer' })
          .expect(track === 'ADULT' ? 200 : 404);
      }),
    );
  });

  it('중첩 include와 _count에서도 다른 트랙의 지원서를 제외한다', async () => {
    const row = await scope.run('ADULT', async () =>
      db.ticket.findUniqueOrThrow({
        where: { id: ticketId },
        include: { applications: { include: { guest: true } }, _count: true },
      }),
    );
    expect(row.applications).toEqual([]);
    expect(row._count.applications).toBe(0);
    expect(await db.application.count({ where: { ticketId } })).toBe(1);
  });

  it('관계 조건과 선택적 집계로도 다른 트랙의 지원서를 추론할 수 없다', async () => {
    await scope.run('ADULT', async () => {
      expect(
        await db.ticket.count({
          where: {
            id: ticketId,
            OR: [{ applications: { some: { guestId: student } } }],
          },
        }),
      ).toBe(0);
      const result = await db.ticket.findMany({
        where: { id: ticketId, applications: { none: { guestId: student } } },
        select: {
          _count: { select: { applications: { where: { guestId: student } } } },
        },
      });
      expect(result).toEqual([{ _count: { applications: 0 } }]);
    });
  });

  it('잘못 연결된 다른 트랙의 방은 일대일 관계 조건에서도 보이지 않는다', async () => {
    const guest = await db.user.create({
      data: { kakaoId: key + 'B', nickname: 'B', gender: 'F', track: 'ADULT' },
    });
    const application = await db.application.create({
      data: { ticketId, guestId: guest.id, answers: [], message: '정상 지원' },
    });
    try {
      await db.chatRoom.create({
        data: {
          ticketId,
          applicationId: application.id,
          hostId: adult,
          guestId: student,
        },
      });
      await scope.run('ADULT', async () => {
        const where = {
          id: application.id,
          chatRoom: { is: { guestId: student } },
        };
        expect(await db.application.count({ where })).toBe(0);
        expect(
          await db.application.findMany({ where, include: { chatRoom: true } }),
        ).toEqual([]);
      });
    } finally {
      await db.chatRoom.deleteMany({
        where: { applicationId: application.id },
      });
      await db.application.delete({ where: { id: application.id } });
      await db.user.delete({ where: { id: guest.id } });
    }
  });

  it('트랜잭션 및 관계 필터가 있는 목록과 집계에도 적용한다', async () => {
    await scope.run('HIGH_SCHOOL', async () =>
      db.$transaction(async (tx) => {
        expect(
          await tx.application.findMany({ where: { guestId: student } }),
        ).toEqual([]);
        expect(
          await tx.ticket.findUnique({ where: { id: ticketId } }),
        ).toBeNull();
        expect(await tx.user.count({ where: { id: adult } })).toBe(0);
      }),
    );
  });

  it('트랙 조건을 자동 주입할 수 없는 raw SQL은 인증 요청에서 차단한다', async () => {
    await scope.run('ADULT', async () => {
      await expect(db.$queryRaw`SELECT 1`).rejects.toThrow();
    });
  });
  it('인증 문맥의 Prisma 커서를 최상위와 중첩 목록 모두 거절하고 ID 범위 조건은 허용한다', async () => {
    await scope.run('ADULT', async () => {
      await expect(
        db.user.findMany({ cursor: { id: student }, take: 2 }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        db.user.findUnique({
          where: { id: adult },
          include: { tickets: { cursor: { id: ticketId }, take: 2 } },
        }),
      ).rejects.toThrow(ForbiddenException);
      const rows = await db.user.findMany({
        where: { id: { in: [adult, student], lt: student + 1n } },
        orderBy: { id: 'desc' },
        select: { id: true },
      });
      expect(rows).toEqual([{ id: adult }]);
    });
    expect(
      await db.user.findMany({
        where: { id: student },
        cursor: { id: student },
      }),
    ).toHaveLength(1);
  });

  it('다른 트랙이 집계되는 관계 건수 정렬을 최상위와 중첩 목록 모두 거절한다', async () => {
    const orderBy = { applications: { _count: 'desc' } } as const;
    await scope.run('ADULT', async () => {
      await expect(db.ticket.findMany({ orderBy })).rejects.toThrow(
        ForbiddenException,
      );
      await expect(
        db.user.findMany({
          select: { tickets: { orderBy: [orderBy, { id: 'asc' }] } },
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        db.ticket.findMany({
          orderBy: { host: { tickets: { _count: 'desc' } } },
        }),
      ).rejects.toThrow(ForbiddenException);
      const groups = await db.ticket.groupBy({
        by: ['track'],
        where: { id: ticketId },
        orderBy: { _count: { id: 'desc' } },
        _count: { id: true },
      });
      expect(groups).toEqual([{ track: 'ADULT', _count: { id: 1 } }]);
    });
  });

  it('every 조건이 비어 있으면 정상 지원서가 있는 티켓도 반환한다', async () => {
    const guest = await db.user.create({
      data: { kakaoId: key + 'C', nickname: 'C', gender: 'F', track: 'ADULT' },
    });
    const application = await db.application.create({
      data: { ticketId, guestId: guest.id, answers: [], message: '지원' },
    });
    try {
      await scope.run('ADULT', async () => {
        for (const every of [
          {},
          { status: undefined },
          { status: 'PENDING' as const },
          { AND: [] },
        ]) {
          expect(
            await db.ticket.count({
              where: { id: ticketId, applications: { every } },
            }),
          ).toBe(1);
        }
        for (const OR of [[], [{}], [{ status: undefined }]]) {
          for (const op of ['some', 'none', 'every'] as const) {
            expect(
              await db.ticket.count({
                where: { id: ticketId, applications: { [op]: { OR } } },
              }),
            ).toBe(op === 'none' ? 1 : 0);
          }
        }
        expect(
          await db.ticket.count({
            where: {
              id: ticketId,
              applications: { every: { status: 'CLOSED' } },
            },
          }),
        ).toBe(0);
      });
    } finally {
      await db.application.delete({ where: { id: application.id } });
      await db.user.delete({ where: { id: guest.id } });
    }
  });
});
