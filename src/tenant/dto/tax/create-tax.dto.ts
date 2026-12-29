import { Type } from 'class-transformer';
import { IsEnum, IsNumber, Max, Min } from 'class-validator';
import { TaxType } from 'src/tenant-db/entities/tax.entity';

export class CreateTaxDto {
  @IsEnum(TaxType)
  type: TaxType;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  value: number;
}
