import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { makeTicket, mysql } from './support/mysql';

mysql('신고 운영 API (MySQL)', () => {
  const previous = process.env.ADMIN_TOKEN;
  const secret = randomUUID();
  let app: INestApplication<App>;
  let db: PrismaService;
  let fixture: Awaited<ReturnType<typeof makeTicket>>;
  let reportId: string, roomId: string, otherId: bigint;
  const url = '/api/admin/reports';

  beforeAll(async () => {
    process.env.ADMIN_TOKEN = secret;
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
    db = app.get(PrismaService);
    fixture = await makeTicket(db);
    const room = await fixture.createRoom();
    roomId = String(room.id);
    const report = await db.report.create({
      data: {
        roomId: room.id,
        reporterId: room.hostId,
        targetId: room.guestId,
        reason: '처리 테스트',
      },
    });
    reportId = String(report.id);
    const other = await db.report.create({
      data: {
        roomId: room.id,
        reporterId: room.guestId,
        targetId: room.hostId,
        reason: '다른 신고',
      },
    });
    otherId = other.id;
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
    await fixture?.cleanup();
    await app?.close();
  });

  it('자격 증명 미제출은 401, 일반 JWT와 잘못된 토큰은 403', async () => {
    const jwt = app
      .get(JwtService)
      .sign({ sub: String(fixture.host.id), track: 'ADULT' });
    await request(app.getHttpServer()).get(url).expect(401);
    await request(app.getHttpServer())
      .get(url)
      .auth(jwt, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(url + '/' + reportId)
      .auth(randomUUID(), { type: 'bearer' })
      .expect(403);
  });

  it('운영 토큰 미설정 시 접근을 차단한다', async () => {
    delete process.env.ADMIN_TOKEN;
    try {
      await request(app.getHttpServer())
        .get(url)
        .auth(secret, { type: 'bearer' })
        .expect(403);
    } finally {
      process.env.ADMIN_TOKEN = secret;
    }
  });

  it('신고 목록은 캐시하지 않고 ID는 문자열로 반환한다', async () => {
    const res = await request(app.getHttpServer())
      .get(url)
      .auth(secret, { type: 'bearer' })
      .expect('cache-control', 'no-store')
      .expect(200);
    expect(res.body).toContainEqual(
      expect.objectContaining({
        id: reportId,
        roomId,
        reporterId: String(fixture.host.id),
        targetId: String(fixture.guests[0].id),
        handledAt: null,
      }),
    );
  });

  it.each([
    ['0', 400],
    ['-1', 400],
    ['x', 400],
    ['9223372036854775808', 400],
  ] as const)('신고 번호 %s 는 %i', async (id, status) => {
    await request(app.getHttpServer())
      .patch(url + '/' + id)
      .auth(secret, { type: 'bearer' })
      .expect(status);
  });

  async function expectPending(id: bigint) {
    const row = await db.report.findUniqueOrThrow({ where: { id } });
    expect(row.handledAt).toBeNull();
    const res = await request(app.getHttpServer())
      .get(url)
      .auth(secret, { type: 'bearer' })
      .expect(200);
    expect(res.body).toContainEqual(
      expect.objectContaining({ id: String(id), handledAt: null }),
    );
  }

  it('존재하지 않는 신고를 처리해도 기존 신고에 영향이 없다', async () => {
    await request(app.getHttpServer())
      .patch(url + '/9223372036854775807')
      .auth(secret, { type: 'bearer' })
      .expect(404);
    await expectPending(BigInt(reportId));
    await expectPending(otherId);
  });

  it('동시 처리와 재시도 시 최초 처리 시각을 보존하고 목록에서 제외한다', async () => {
    const patch = () =>
      request(app.getHttpServer())
        .patch(url + '/' + reportId)
        .auth(secret, { type: 'bearer' })
        .expect(200);
    const [first, second] = await Promise.all([patch(), patch()]);
    const retry = await patch();
    await expectPending(otherId);
    expect(first.body).toEqual(second.body);
    expect(first.body).toEqual(retry.body);
    const row = await db.report.findUniqueOrThrow({
      where: { id: BigInt(reportId) },
    });
    expect(row.handledAt).toBeInstanceOf(Date);
    expect(first.body).toEqual({
      id: reportId,
      handledAt: row.handledAt?.toISOString(),
    });
    const res = await request(app.getHttpServer())
      .get(url)
      .auth(secret, { type: 'bearer' })
      .expect(200);
    expect(res.body).not.toContainEqual(
      expect.objectContaining({ id: reportId }),
    );
  });
});
