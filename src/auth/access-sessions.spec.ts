import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { RuntimeRedis } from '../common/runtime-redis';
import { AccessSessions } from './access-sessions';
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

describe('생일 경계에서의 로그인 세션', () => {
  afterEach(() => jest.useRealTimers());
  it('Redis 저장을 기다리다가 만 19세가 되면 학생 세션을 발급하지 않는다', async () => {
    const birthday = Date.parse('2026-12-24T00:00:00+09:00');
    jest.useFakeTimers({ now: birthday - 100 });
    const set = jest.fn(() => {
      jest.advanceTimersByTime(150);
      return Promise.resolve('OK');
    });
    const redis = {
      key: (key: string) => key,
      run: (fn: (r: unknown) => unknown) =>
        fn({ set, del: jest.fn().mockResolvedValue(1) }),
    } as unknown as RuntimeRedis;
    const service = new AccessSessions(redis, {
      signAsync: jest.fn().mockResolvedValue('jwt'),
    } as unknown as JwtService);
    await expect(
      service.open({
        id: 1n,
        track: 'HIGH_SCHOOL',
        birthyear: '2007',
        birthday: '1224',
      }),
    ).rejects.toThrow(UnauthorizedException);
    expect(set).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'PXAT',
      birthday,
    );
  });
});
