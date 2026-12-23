import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { RuntimeRedis } from '../common/runtime-redis';
import type { KakaoCodeDto } from './dto/kakao-code.dto';

const ttl = 300;
const cookie = 'oneul_kakao';
const path = '/api/auth/kakao';
function config() {
  const {
    KAKAO_REST_API_KEY: client_id,
    KAKAO_REDIRECT_URI: redirect_uri,
    KAKAO_CLIENT_SECRET: client_secret,
  } = process.env;
  if (
    !client_id ||
    !redirect_uri ||
    !client_secret ||
    !/^[1-9]\d*$/.test(process.env.KAKAO_APP_ID ?? '') ||
    !URL.canParse(redirect_uri) ||
    !['http:', 'https:'].includes(new URL(redirect_uri).protocol) ||
    (process.env.NODE_ENV === 'production' &&
      !redirect_uri.startsWith('https://'))
  )
    throw new ServiceUnavailableException('카카오 인가 설정을 확인해 주세요');
  return { client_id, redirect_uri, client_secret };
}

@Injectable()
export class KakaoOAuth {
  constructor(private readonly redis: RuntimeRedis) {}

  async start(response: Response) {
    const { client_id, redirect_uri } = config();
    const state = randomBytes(32).toString('base64url');
    const binding = randomBytes(32).toString('base64url');
    const key = this.redis.key('kakao:' + state + ':' + binding);
    await this.redis.run((c) => c.set(key, '1', 'EX', ttl));
    response.cookie(cookie, binding, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path,
      maxAge: ttl * 1000,
    });
    const params = new URLSearchParams({
      response_type: 'code',
      client_id,
      redirect_uri,
      state,
    });
    return {
      authorizationUrl:
        'https://kauth.kakao.com/oauth/authorize?' + params.toString(),
    };
  }

  async exchange(
    dto: KakaoCodeDto,
    cookies: string | undefined,
    response: Response,
  ) {
    const settings = config();
    const binding = /(?:^|;\s*)oneul_kakao=([\w-]{43})(?:;|$)/.exec(
      cookies ?? '',
    )?.[1];
    const key = this.redis.key('kakao:' + dto.state + ':' + binding);
    if (!binding || !(await this.redis.run((c) => c.getdel(key))))
      throw new UnauthorizedException(
        '로그인 요청이 만료됐습니다. 다시 시도해 주세요',
      );
    response.clearCookie(cookie, { path });
    try {
      const res = await fetch('https://kauth.kakao.com/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({
          ...settings,
          code: dto.code,
          grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(4000),
        redirect: 'error',
      });
      if ([400, 401, 403].includes(res.status))
        throw new UnauthorizedException('카카오 인가 코드를 확인해 주세요');
      if (!res.ok) throw new ServiceUnavailableException();
      const result = (await res.json()) as { access_token?: unknown };
      if (typeof result?.access_token !== 'string' || !result.access_token)
        throw new ServiceUnavailableException();
      return result.access_token;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException(
        '카카오 인증을 잠시 후 다시 시도해 주세요',
      );
    }
  }
}
