import { Type } from 'class-transformer';
import { IsEnum, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { TaxType } from 'src/tenant-db/entities/tax.entity';

export class UpdateTaxDto {
  @IsOptional()
  @IsEnum(TaxType)
  type?: TaxType;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  value?: number;
}
