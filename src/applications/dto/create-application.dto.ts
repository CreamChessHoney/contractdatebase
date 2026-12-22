import { IsArray, IsIn, IsString, MaxLength } from 'class-validator';

export class CreateApplicationDto {
  @IsArray()
  @IsIn(['O', 'X'], { each: true })
  answers: string[];

  @IsString()
  @MaxLength(50)
  message: string;
}
