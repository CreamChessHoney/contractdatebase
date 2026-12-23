import { randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { RuntimeRedis } from '../src/common/runtime-redis';
import { PrismaService } from '../src/prisma/prisma.service';
import { SessionQueue } from '../src/session/session-queue';
import { Timers } from '../src/session/timers';
import { mysql } from './support/mysql';

mysql('로그인, 갱신, 로그아웃', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  const uid = Number.parseInt(
    randomUUID().replaceAll('-', '').slice(0, 12),
    16,
  );
  const api = () => request(app.getHttpServer());
  const post = (name: string, body: object) =>
    api()
      .post('/api/auth/' + name)
      .send(body);
  const login = () =>
    post('kakao', {
      accessToken: 'test-kakao',
      ageRange: '20~29',
      gender: 'F',
    });
  const previous = { ...process.env };
  const info = { id: uid, app_id: 12345, expires_in: 3600 };
  const profile = {
    id: uid,
    kakao_account: { gender: 'male', age_range: '20~29' },
  };
  function kakao(token: object = info, user: object = profile) {
    return jest.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = input;
      if (url === 'https://kapi.kakao.com/v1/user/access_token_info')
        return Promise.resolve(Response.json(token));
      if (url === 'https://kapi.kakao.com/v2/user/me')
        return Promise.resolve(Response.json(user));
      throw new Error('unexpected request');
    });
  }
  beforeAll(async () => {
    process.env.KAKAO_APP_ID = '12345';
    process.env.KAKAO_REST_API_KEY = 'rest-key-qa';
    process.env.KAKAO_CLIENT_SECRET = 'qa-secret';
    process.env.KAKAO_REDIRECT_URI = 'https://client.example.test/callback';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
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
  beforeEach(() => {
    const namespace = randomUUID();
    const redis = app.get(RuntimeRedis);
    const key = redis.key.bind(redis) as RuntimeRedis['key'];
    jest
      .spyOn(redis, 'key')
      .mockImplementation((k) =>
        key(k.startsWith('rate:') ? namespace + ':' + k : k),
      );
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await db.user.deleteMany({ where: { kakaoId: String(uid) } });
    process.env.KAKAO_APP_ID = '12345';
    delete process.env.LOGIN_RATE_LIMIT;
    delete process.env.KAKAO_BADGE_DOMAINS;
  });
  afterAll(async () => {
    await app.close();
    process.env = previous;
  });
  it('동시 로그인 제한은 요청 헤더로 IP를 바꿔도 적용된다', async () => {
    process.env.LOGIN_RATE_LIMIT = '2';
    const call = kakao({ ...info, app_id: 999 });
    const attempts = await Promise.all(
      [1, 2, 3, 4].map((n) => login().set('X-Forwarded-For', '192.0.2.' + n)),
    );
    expect(attempts.map((r) => r.status).sort()).toEqual([401, 401, 429, 429]);
    for (const r of attempts.filter((r) => r.status === 429))
      expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ...info, app_id: 99999 },
    { ...info, expires_in: 0 },
    { ...info, id: uid + 1 },
  ])('다른 앱, 만료, 회원번호 불일치는 거절한다 %j', async (token) => {
    kakao(token);
    await login().expect(401);
    expect(await db.user.count({ where: { kakaoId: String(uid) } })).toBe(0);
  });
  it('설정 누락과 카카오 장애를 구별하고 회원을 만들지 않는다', async () => {
    const call = kakao();
    delete process.env.KAKAO_APP_ID;
    await login().expect(503);
    expect(call).not.toHaveBeenCalled();
    process.env.KAKAO_APP_ID = '12345';
    call.mockRejectedValueOnce(new Error('offline'));
    await login().expect(503);
    expect(await db.user.count({ where: { kakaoId: String(uid) } })).toBe(0);
  });
  it('클라이언트가 보낸 연령으로 학생 트랙이나 성인 트랙에 진입할 수 없다', async () => {
    kakao(info, { id: uid, kakao_account: { gender: 'male' } });
    await login().expect(403);
    expect(await db.user.count({ where: { kakaoId: String(uid) } })).toBe(0);
  });
  it('음력 생일을 양력으로 간주해 만 19세 경계를 판정하지 않는다', async () => {
    const birthyear = String(
      new Date(Date.now() + 9 * 3600000).getUTCFullYear() - 19,
    );
    kakao(info, {
      id: uid,
      kakao_account: {
        gender: 'male',
        birthyear,
        birthday: '0101',
        birthday_type: 'LUNAR',
      },
    });
    await login().expect(403);
  });
  it('배지는 신청과 카카오 인증 및 허용 도메인이 모두 필요하고 동의가 사라지면 회수한다', async () => {
    const account = {
      ...profile.kakao_account,
      email: 'person@Example.ac.kr',
      email_needs_agreement: false,
      is_email_valid: true,
      is_email_verified: true,
    };
    const requestBadge = (verifyEmail: boolean) =>
      post('kakao', {
        accessToken: 'test-kakao',
        verifyEmail,
        isVerified: true,
        email: 'fake@company.test',
      });
    kakao(info, { id: uid, kakao_account: account });
    delete process.env.KAKAO_BADGE_DOMAINS;
    expect((await requestBadge(true).expect(200)).body).toMatchObject({
      user: { isVerified: false },
    });
    process.env.KAKAO_BADGE_DOMAINS = 'company.test, example.ac.kr';
    expect((await login().expect(200)).body).toMatchObject({
      user: { isVerified: false },
    });
    const approved = await requestBadge(true).expect(200);
    expect(approved.body).toMatchObject({ user: { isVerified: true } });
    expect(approved.text).not.toContain(account.email);
    expect((await login().expect(200)).body).toMatchObject({
      user: { isVerified: true },
    });
    expect((await requestBadge(false).expect(200)).body).toMatchObject({
      user: { isVerified: false },
    });
    await requestBadge(true).expect(200);
    account.email_needs_agreement = true;
    expect((await login().expect(200)).body).toMatchObject({
      user: { isVerified: false },
    });
  });
  it.each([
    { is_email_valid: false },
    { is_email_verified: false },
    { email: 'person@example.ac.kr.invalid' },
    { email: 'person@otherexample.ac.kr' },
  ])(
    '유효성 또는 도메인 근거가 없으면 배지를 제공하지 않는다 %j',
    async (invalid) => {
      process.env.KAKAO_BADGE_DOMAINS = 'example.ac.kr';
      kakao(info, {
        id: uid,
        kakao_account: {
          ...profile.kakao_account,
          email: 'person@example.ac.kr',
          is_email_valid: true,
          is_email_verified: true,
          ...invalid,
        },
      });
      const response = await post('kakao', {
        accessToken: 'test-kakao',
        verifyEmail: true,
        isVerified: true,
        email: 'fake@example.ac.kr',
      }).expect(200);
      expect(response.body).toMatchObject({ user: { isVerified: false } });
    },
  );
  it('기존 트랙과 카카오의 연령이 다르면 토큰을 발급하지 않는다', async () => {
    await db.user.create({
      data: {
        kakaoId: String(uid),
        gender: 'M',
        track: 'HIGH_SCHOOL',
        nickname: 'test',
      },
    });
    kakao();
    await login().expect(403);
  });
  it('인가 코드를 처음 요청한 브라우저에서만 한 번 교환한다', async () => {
    const call = kakao();
    const start = await post('kakao/start', {})
      .expect(200)
      .expect('cache-control', 'no-store');
    const url = new URL(
      (start.body as { authorizationUrl: string }).authorizationUrl,
    );
    expect(url.origin + url.pathname).toBe(
      'https://kauth.kakao.com/oauth/authorize',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      process.env.KAKAO_REDIRECT_URI,
    );
    expect(url.searchParams.get('client_secret')).toBeNull();
    const state = url.searchParams.get('state')!;
    const cookie = (start.get('Set-Cookie') as unknown as string[])[0];
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const exchange = () =>
      post('kakao/code', {
        state,
        code: 'qa-code',
        redirectUri: 'https://other.example.test',
      });
    await exchange().expect(401);
    expect(call).not.toHaveBeenCalled();
    call.mockImplementationOnce((input, options) => {
      expect(input).toBe('https://kauth.kakao.com/oauth/token');
      const data = options!.body as URLSearchParams;
      expect(data.get('code')).toBe('qa-code');
      expect(data.get('redirect_uri')).toBe(process.env.KAKAO_REDIRECT_URI);
      expect(data.get('client_secret')).toBe(process.env.KAKAO_CLIENT_SECRET);
      return Promise.resolve(Response.json({ access_token: 'mock-access' }));
    });
    const submit = () => exchange().set('Cookie', cookie.split(';')[0]);
    const results = await Promise.all([submit(), submit()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(call).toHaveBeenCalledTimes(3);
    const body = results.find((r) => r.status === 200)!.body as {
      accessToken: string;
    };
    expect(body.accessToken).not.toBe('mock-access');
    await api()
      .post('/api/auth/logout')
      .auth(body.accessToken, { type: 'bearer' })
      .expect(204);
  });
  it('첫 로그인 동시 요청도 회원 한 명만 생성한다', async () => {
    kakao();
    const attempts = await Promise.all(
      Array.from({ length: 4 }, () => login()),
    );
    expect(attempts.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await db.user.count({ where: { kakaoId: String(uid) } })).toBe(1);
    for (const r of attempts)
      await api()
        .post('/api/auth/logout')
        .auth((r.body as { accessToken: string }).accessToken, {
          type: 'bearer',
        })
        .expect(204);
  });
  it('동시 갱신은 한 번만 성공하고 로그아웃하면 해당 기기의 토큰은 모두 만료된다', async () => {
    kakao();
    const first = await login().expect(200).expect('cache-control', 'no-store');
    const tokens = first.body as { accessToken: string; refreshToken: string };
    expect(first.body).toMatchObject({ user: { gender: 'M', track: 'ADULT' } });
    const other = (await login().expect(200)).body as typeof tokens;
    const me = (jwt: string) =>
      api().get('/api/users/me').auth(jwt, { type: 'bearer' });
    await me(tokens.accessToken).expect(200);
    const refresh = (refreshToken: string) => post('refresh', { refreshToken });
    const pair = await Promise.all([
      refresh(tokens.refreshToken),
      refresh(tokens.refreshToken),
    ]);
    expect(pair.map((x) => x.status).sort()).toEqual([200, 401]);
    const rotated = pair.find((x) => x.status === 200)!.body as typeof tokens;
    expect(rotated.refreshToken).not.toBe(tokens.refreshToken);
    await refresh(tokens.refreshToken).expect(401);
    await me(rotated.accessToken).expect(200);
    await api()
      .post('/api/auth/logout')
      .auth(rotated.accessToken, { type: 'bearer' })
      .expect(204);
    await me(tokens.accessToken).expect(401);
    await me(rotated.accessToken).expect(401);
    await refresh(rotated.refreshToken).expect(401);
    await me(other.accessToken).expect(200);
    await api()
      .post('/api/auth/logout')
      .auth(other.accessToken, { type: 'bearer' })
      .expect(204);
  });
  it('운영 환경에서는 플래그가 잘못 켜져도 개발 로그인을 막는다', async () => {
    const old = process.env.NODE_ENV;
    const dev = process.env.ENABLE_DEV_AUTH;
    try {
      process.env.NODE_ENV = 'production';
      process.env.ENABLE_DEV_AUTH = 'true';
      await post('dev', {
        kakaoId: String(uid),
        nickname: 'qa',
        gender: 'M',
        ageRange: '20~29',
      }).expect(404);
    } finally {
      process.env.NODE_ENV = old;
      if (dev === undefined) delete process.env.ENABLE_DEV_AUTH;
      else process.env.ENABLE_DEV_AUTH = dev;
    }
  });
});
