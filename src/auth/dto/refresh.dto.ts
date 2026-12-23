import { IsString, Matches } from 'class-validator';

export class RefreshDto {
  @IsString()
  @Matches(/^[0-9a-f-]{36}\.[\w-]{43}$/)
  refreshToken: string;
}
