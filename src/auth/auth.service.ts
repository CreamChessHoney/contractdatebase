import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AccessSessions } from './access-sessions';
import {
  Prisma,
  type Gender,
  type Track,
  type User,
} from '../generated/prisma/client';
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
    private readonly sessions: AccessSessions,
    private readonly config: ConfigService,
  ) {}

  async kakaoLogin(dto: KakaoLoginDto) {
    const profile = await this.kakao.fetchProfile(dto.accessToken);
    return this.login(
      {
        kakaoId: profile.kakaoId,
        nickname: dto.nickname ?? profile.nickname,
        gender: profile.gender ?? dto.gender,
        birthyear: profile.birthyear,
        birthday: profile.birthday,
        ageRange: profile.ageRange,
      },
      profile.eligibleForBadge ? (dto.verifyEmail ?? undefined) : false,
    );
  }

  /** 카카오 앱 키 없이 로컬에서 플로우를 테스트하는 개발 전용 로그인 */
  async devLogin(dto: DevLoginDto) {
    if (
      process.env.NODE_ENV === 'production' ||
      this.config.get('ENABLE_DEV_AUTH') !== 'true'
    ) {
      throw new NotFoundException();
    }
    return this.login(dto);
  }

  private async login(fields: SignupFields, badge?: boolean) {
    const track = resolveTrack(fields);
    if (!track)
      throw new ForbiddenException(
        '연령을 확인할 수 없습니다. 생년월일 제공에 동의해 주세요',
      );
    let user = await this.upsertUser(fields, track);
    if (user.track !== track)
      throw new ForbiddenException('기존 가입 정보와 연령 구분이 다릅니다');
    if (badge !== undefined && badge !== user.isVerified) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: { isVerified: badge },
      });
    }
    const tokens = await this.sessions.open({ ...fields, id: user.id, track });
    return { ...tokens, user: serializeUser(user) };
  }

  private async upsertUser(fields: SignupFields, track: Track): Promise<User> {
    const existing = await this.prisma.user.findUnique({
      where: { kakaoId: fields.kakaoId },
    });
    if (existing) return existing; // track은 가입 시 확정 후 수정 불가

    if (!fields.gender) {
      throw new BadRequestException(
        '성별 동의 항목이 없습니다. gender를 함께 보내주세요.',
      );
    }
    try {
      return await this.prisma.user.create({
        data: {
          kakaoId: fields.kakaoId,
          nickname:
            fields.nickname ??
            `게스트${fields.kakaoId.slice(-6).padStart(6, '0')}`,
          gender: fields.gender,
          birthyear: fields.birthyear ?? null,
          birthday: fields.birthday ?? null,
          ageRange: fields.ageRange ?? null,
          track,
        },
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      )
        throw error;
      // Another request registered the same Kakao account while we were waiting.
      return this.prisma.user.findUniqueOrThrow({
        where: { kakaoId: fields.kakaoId },
      });
    }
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
