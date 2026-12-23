import { IsOptional, IsString, Matches, ValidateBy } from 'class-validator';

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
  @ValidateBy({
    name: 'chatText',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        !/[\ud800-\udfff]/u.test(value) &&
        Buffer.byteLength(value, 'utf8') <= 65535,
      defaultMessage: () =>
        '메시지는 65535바이트 이하의 유효한 UTF-8 문자열이어야 합니다',
    },
  })
  content: string;
}
