import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Gender, User } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DevLoginDto } from './dto/dev-login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';
import { KakaoService } from './kakao.service';
import { resolveTrack } from './track.util';

interface SignupFields {
  kakaoId: string;
  nickname?: string;
  gender?: Gender;
  birthyear?: string;
  birthday?: string;
  ageRange?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kakao: KakaoService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async kakaoLogin(dto: KakaoLoginDto) {
    const profile = await this.kakao.fetchProfile(dto.accessToken);
    return this.login({
      kakaoId: profile.kakaoId,
      nickname: dto.nickname ?? profile.nickname,
      gender: dto.gender ?? profile.gender,
      birthyear: profile.birthyear,
      birthday: profile.birthday,
      ageRange: profile.ageRange,
    });
  }

  /** 카카오 앱 키 없이 로컬에서 플로우를 테스트하는 개발 전용 로그인 */
  async devLogin(dto: DevLoginDto) {
    if (this.config.get('ENABLE_DEV_AUTH') !== 'true') {
      throw new NotFoundException();
    }
    return this.login(dto);
  }

  private async login(fields: SignupFields) {
    const user = await this.upsertUser(fields);
    const accessToken = await this.jwt.signAsync({
      sub: user.id.toString(),
      track: user.track,
    });
    return { accessToken, user: serializeUser(user) };
  }

  private async upsertUser(fields: SignupFields): Promise<User> {
    const existing = await this.prisma.user.findUnique({
      where: { kakaoId: fields.kakaoId },
    });
    if (existing) return existing; // track은 가입 시 확정 후 수정 불가

    if (!fields.gender) {
      throw new BadRequestException(
        '성별 동의 항목이 없습니다. gender를 함께 보내주세요.',
      );
    }
    return this.prisma.user.create({
      data: {
        kakaoId: fields.kakaoId,
        nickname:
          fields.nickname ??
          `게스트${fields.kakaoId.slice(-6).padStart(6, '0')}`,
        gender: fields.gender,
        birthyear: fields.birthyear ?? null,
        birthday: fields.birthday ?? null,
        ageRange: fields.ageRange ?? null,
        track: resolveTrack(fields),
      },
    });
  }
}

export function serializeUser(user: User) {
  return {
    id: user.id.toString(),
    nickname: user.nickname,
    gender: user.gender,
    track: user.track,
    adultRole: user.adultRole,
    isVerified: user.isVerified,
    mannerScore: user.mannerScore.toString(),
    noShowCount: user.noShowCount,
    createdAt: user.createdAt,
  };
}
