import { IsOptional, IsString } from 'class-validator';

export class UpdateRetailerChannelDto {
  @IsString()
  @IsOptional()
  name?: string;
}
