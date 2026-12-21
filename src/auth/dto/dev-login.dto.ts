import { Gender } from '../../generated/prisma/client';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class DevLoginDto {
  @IsString()
  @IsNotEmpty()
  kakaoId: string;

  @IsString()
  @MaxLength(30)
  nickname: string;

  @IsEnum(Gender)
  gender: Gender;

  @IsOptional()
  @Matches(/^\d{4}$/)
  birthyear?: string;

  @IsOptional()
  @Matches(/^\d{4}$/)
  birthday?: string;

  @IsOptional()
  @IsString()
  ageRange?: string;
}
