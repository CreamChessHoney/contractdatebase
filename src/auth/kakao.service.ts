import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Gender } from '../generated/prisma/client';

export interface KakaoProfile {
  kakaoId: string;
  nickname?: string;
  gender?: Gender;
  birthyear?: string;
  birthday?: string;
  ageRange?: string;
  eligibleForBadge: boolean;
}

interface KakaoUser {
  id: number;
  kakao_account?: {
    profile?: { nickname?: string };
    gender?: string;
    birthyear?: string;
    birthday?: string;
    birthday_type?: string;
    age_range?: string;
    email?: string;
    is_email_valid?: boolean;
    is_email_verified?: boolean;
    email_needs_agreement?: boolean;
  };
}

// Use the provider's verification result. Never persist an email or trust a client address.
function badgeEligible(account: NonNullable<KakaoUser['kakao_account']>) {
  if (
    account.email_needs_agreement ||
    account.is_email_valid !== true ||
    account.is_email_verified !== true ||
    typeof account.email !== 'string'
  )
    return false;
  const domain = /^[^@\s]+@([^@\s]+)$/.exec(account.email)?.[1].toLowerCase();
  if (!domain) return false;
  return (process.env.KAKAO_BADGE_DOMAINS ?? '')
    .split(',')
    .some((item) => item.trim().toLowerCase() === domain);
}

@Injectable()
export class KakaoService {
  private async get<T>(path: string, accessToken: string): Promise<T> {
    try {
      const res = await fetch('https://kapi.kakao.com' + path, {
        headers: { Authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(4000),
        redirect: 'error',
      });
      if ([400, 401, 403].includes(res.status))
        throw new UnauthorizedException('유효하지 않은 카카오 토큰입니다');
      if (!res.ok) throw new ServiceUnavailableException();
      const result = (await res.json()) as T;
      if (!result || typeof result !== 'object')
        throw new ServiceUnavailableException();
      return result;
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException(
        '카카오 인증을 잠시 후 다시 시도해 주세요',
      );
    }
  }

  async fetchProfile(accessToken: string): Promise<KakaoProfile> {
    const appId = process.env.KAKAO_APP_ID;
    if (!appId || !/^[1-9]\d*$/.test(appId))
      throw new ServiceUnavailableException('카카오 로그인 설정이 필요합니다');
    const info = await this.get<{
      app_id: number;
      id: number;
      expires_in: number;
    }>('/v1/user/access_token_info', accessToken);
    if (
      !Number.isSafeInteger(info.app_id) ||
      String(info.app_id) !== appId ||
      !Number.isSafeInteger(info.id) ||
      info.id <= 0 ||
      !Number.isSafeInteger(info.expires_in) ||
      info.expires_in <= 0
    )
      throw new UnauthorizedException('유효하지 않은 카카오 토큰입니다');

    const body = await this.get<KakaoUser>('/v2/user/me', accessToken);
    if (body.id !== info.id)
      throw new UnauthorizedException('카카오 계정을 확인할 수 없습니다');
    const account = body.kakao_account ?? {};
    return {
      kakaoId: String(body.id),
      nickname: account.profile?.nickname,
      gender:
        account.gender === 'male'
          ? 'M'
          : account.gender === 'female'
            ? 'F'
            : undefined,
      birthyear: account.birthyear,
      // resolveTrack and session expiry use Gregorian calendar dates.
      birthday:
        !account.birthday_type || account.birthday_type === 'SOLAR'
          ? account.birthday
          : undefined,
      ageRange: account.age_range,
      eligibleForBadge: badgeEligible(account),
    };
  }
}
