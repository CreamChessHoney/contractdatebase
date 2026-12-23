import {
  IsBoolean,
  IsString,
  Matches,
  MaxLength,
  IsOptional,
  IsEnum,
} from 'class-validator';
import { Gender } from '../../generated/prisma/client';

export class KakaoCodeDto {
  @IsString()
  @Matches(/^\S+$/)
  @MaxLength(2048)
  code: string;

  @IsString()
  @Matches(/^[\w-]{43}$/)
  state: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  nickname?: string;

  @IsOptional()
  @IsEnum(Gender)
  gender?: Gender;

  @IsOptional()
  @IsBoolean()
  verifyEmail?: boolean;
}
