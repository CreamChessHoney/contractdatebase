import { Gender } from '../../generated/prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class KakaoLoginDto {
  /** 카카오 access token — 서버가 /v2/user/me로 검증 */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  @Matches(/^\S+$/)
  accessToken: string;

  /** 카카오 프로필 닉네임 미동의 시 클라이언트가 직접 전달 */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  nickname?: string;

  /** 카카오 성별 미동의 시 클라이언트가 직접 전달 (필수 항목) */
  @IsOptional()
  @IsEnum(Gender)
  gender?: Gender;

  @IsOptional()
  @IsBoolean()
  verifyEmail?: boolean;
}
