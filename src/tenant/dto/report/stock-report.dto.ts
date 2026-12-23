import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';

export enum StockReportView {
  DETAIL = 'DETAIL',
  SUMMARY = 'SUMMARY',
}

export class StockReportDto {
  @IsDateString()
  fromDate: string;

  @IsDateString()
  tillDate: string;

  @IsUUID()
  distributorId: string;

  @IsOptional()
  @IsUUID()
  cityId?: string;

  @IsOptional()
  @IsUUID()
  productId?: string;

  @IsOptional()
  @IsUUID()
  flavourId?: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsOptional()
  @IsEnum(StockReportView)
  view?: StockReportView;
}
