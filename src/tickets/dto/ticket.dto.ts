import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  CallingRule,
  Region,
  SkinshipRule,
  TicketStatus,
} from '../../generated/prisma/client';

const eventDates = ['2026-12-24', '2026-12-25'];

export class CreateTicketDto {
  @IsEnum(Region)
  region: Region;

  @IsString()
  @Matches(/\S/)
  @MaxLength(30)
  placeName: string;

  @IsIn(eventDates)
  eventDate: string;

  @IsString()
  @MaxLength(20)
  timeRange: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  story: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(20)
  costLabel: string;

  @IsEnum(SkinshipRule)
  skinshipRule: SkinshipRule;

  @IsEnum(CallingRule)
  callingRule: CallingRule;

  @IsBoolean()
  isUrgent = false;

  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @Matches(/\S/, { each: true })
  preQuestions: string[] = [];
}

export class TicketQueryDto {
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  @IsOptional()
  @IsIn(eventDates)
  eventDate?: string;

  @IsOptional()
  @IsEnum(Region)
  region?: Region;
}
