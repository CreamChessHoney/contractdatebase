import { IsByteLength, IsOptional, IsString, Matches } from 'class-validator';

export class MessageQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @Matches(/^(?:[1-9]\d?|100)$/)
  limit = '30';
}

export class SendMessageDto {
  @IsString()
  @Matches(/\S/)
  @IsByteLength(1, 65535)
  content: string;
}
