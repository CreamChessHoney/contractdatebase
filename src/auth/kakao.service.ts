import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { Gender } from '../generated/prisma/client';

export interface KakaoProfile {
  kakaoId: string;
  nickname?: string;
  gender?: Gender;
  birthyear?: string;
  birthday?: string;
  ageRange?: string;
}

@Injectable()
export class KakaoService {
  async fetchProfile(accessToken: string): Promise<KakaoProfile> {
    const res = await fetch('https://kapi.kakao.com/v2/user/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      throw new UnauthorizedException('유효하지 않은 카카오 토큰입니다');
    }
    const body = (await res.json()) as {
      id: number;
      kakao_account?: {
        profile?: { nickname?: string };
        gender?: string;
        birthyear?: string;
        birthday?: string;
        age_range?: string;
      };
    };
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
      birthday: account.birthday,
      ageRange: account.age_range,
    };
  }
}
