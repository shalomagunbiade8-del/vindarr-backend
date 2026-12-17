
import {
  IsString,
  IsOptional,
  IsNumber,
  Min,
  MinLength,
  MaxLength,
} from 'class-validator';

import { Type } from 'class-transformer';

export class CreateCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  text: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  time?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  parentId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  videoId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  storyId?: number;
}
