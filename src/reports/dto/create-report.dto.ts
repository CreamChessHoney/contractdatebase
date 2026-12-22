import { IsString, Matches, MaxLength } from 'class-validator';

export class CreateReportDto {
  @IsString()
  @Matches(/\S/, { message: '신고 사유를 입력해 주세요' })
  @MaxLength(255)
  reason: string;
}
