import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureHttp } from '../src/http';
import { RuntimeRedis } from '../src/common/runtime-redis';
import { PrismaService } from '../src/prisma/prisma.service';
import { Timers } from '../src/session/timers';
import { SessionQueue } from '../src/session/session-queue';
import { mysql } from './support/mysql';

mysql('운영 HTTP 설정과 상태 확인', () => {
  const original = { ...process.env };
  let app: NestExpressApplication;
  const api = () => request(app.getHttpServer());
  const allowed = 'https://app.example.test';
  beforeEach(async () => {
    process.env = {
      ...original,
      NODE_ENV: 'production',
      CORS_ORIGINS: allowed + ', https://other.example.test',
      LOGIN_RATE_LIMIT: '1',
      REDIS_NAMESPACE: randomUUID(),
      JWT_SECRET: randomUUID(),
      ADMIN_TOKEN: randomUUID(),
      MQTT_PASSWORD: '',
      ENABLE_DEV_AUTH: 'false',
    };
    delete process.env.TRUST_PROXY_CIDR;
    delete process.env.MQTT_ADMIN_PASSWORD;
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Timers)
      .useValue({})
      .overrideProvider(SessionQueue)
      .useValue({})
      .compile();
    app = mod.createNestApplication<NestExpressApplication>();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
    process.env = original;
  });
  const start = async () => {
    configureHttp(app);
    await app.init();
  };
  it('목록과 일치하는 출처만 쿠키를 포함한 요청을 허용한다', async () => {
    await start();
    const preflight = (origin: string) =>
      api()
        .options('/api/auth/kakao/code')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type');
    await preflight(allowed)
      .expect(204)
      .expect('Access-Control-Allow-Origin', allowed)
      .expect('Access-Control-Allow-Credentials', 'true');
    const denied = await preflight(allowed + '.invalid');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    const res = await api()
      .get('/api/')
      .set('Origin', allowed)
      .expect(200)
      .expect('Access-Control-Expose-Headers', /Retry-After/i);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
  it('출처를 지정하지 않으면 교차 출처를 허용하지 않는다', async () => {
    delete process.env.CORS_ORIGINS;
    await start();
    const res = await api().get('/api/').set('Origin', allowed).expect(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
  const post = (ip: string) =>
    api().post('/api/auth/kakao').set('X-Forwarded-For', ip).send({});
  it('기본값은 임의로 보낸 프록시 헤더를 신뢰하지 않는다', async () => {
    await start();
    await post('192.0.2.10').expect(400);
    await post('192.0.2.11').expect(429);
  });
  it('등록한 프록시 뒤에서는 IP별로 횟수를 센다', async () => {
    process.env.TRUST_PROXY_CIDR = '127.0.0.1/32, ::1';
    await start();
    await post('192.0.2.10').expect(400);
    await post('192.0.2.11').expect(400);
    await post('203.0.113.2, 192.0.2.11').expect(429);
  });
  it.each([
    ['CORS_ORIGINS', '*'],
    ['CORS_ORIGINS', allowed + '/callback'],
    ['CORS_ORIGINS', 'http://app.example.test'],
    ['TRUST_PROXY_CIDR', 'true'],
    ['TRUST_PROXY_CIDR', '0.0.0.0/0'],
    ['TRUST_PROXY_CIDR', '::/0'],
    ['JWT_SECRET', 'change-me'],
    ['ADMIN_TOKEN', 'short'],
  ])('운영 설정 %s의 잘못된 값을 기동 전에 거절한다', (key, value) => {
    process.env[key] = value;
    expect(() => configureHttp(app)).toThrow(key);
  });
  it.each(['MQTT_PASSWORD', 'MQTT_ADMIN_PASSWORD'])(
    '운영에서 %s만 설정하고 구동할 수 없다',
    (key) => {
      process.env[key] = randomUUID();
      expect(() => configureHttp(app)).toThrow(/MQTT/);
    },
  );
  it('운영 키를 재사용할 수 없다', () => {
    process.env.ADMIN_TOKEN = process.env.JWT_SECRET;
    expect(() => configureHttp(app)).toThrow('ADMIN_TOKEN');
  });
  it('프로세스와 DB·Redis 상태, 선택한 MQTT 모드를 구분한다', async () => {
    await start();
    await api().get('/api/health/live').expect(200, { status: 'ok' });
    await api()
      .get('/api/health/ready')
      .expect('Cache-Control', 'no-store')
      .expect(200, { status: 'ok' });
    await api().get('/api/health/mqtt').expect(503, { status: 'unavailable' });
  });
  it('Redis 장애 시 내부 주소 없이 503만 노출하고 프로세스는 살아 있다', async () => {
    await start();
    jest
      .spyOn(app.get(RuntimeRedis), 'run')
      .mockRejectedValueOnce(new Error('private host'));
    await api().get('/api/health/ready').expect(503, { status: 'unavailable' });
    await api().get('/api/health/live').expect(200, { status: 'ok' });
    await api().get('/api/health/ready').expect(200, { status: 'ok' });
  });
  it('테이블이 준비되지 않으면 트래픽을 받지 않는다', async () => {
    await start();
    jest
      .spyOn(app.get(PrismaService).user, 'findFirst')
      .mockRejectedValueOnce(new Error('no table'));
    await api().get('/api/health/ready').expect(503, { status: 'unavailable' });
  });
});
