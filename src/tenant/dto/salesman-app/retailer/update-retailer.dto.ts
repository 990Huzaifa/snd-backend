import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { RetailerClass, Status } from 'src/tenant-db/entities/retailer.entity';
import { parseShopsField } from './create-retailer.dto';

export const SALESMAN_RETAILER_EDIT_SYNC_MAX = 50;

export class UpdateRetailerShopDto {
  @IsUUID()
  id: string;

  @IsOptional()
  @IsString()
  shopName?: string;

  @IsOptional()
  @IsString()
  ownerName?: string;

  @IsOptional()
  @IsString()
  image?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  CNIC?: string;

  @IsOptional()
  @IsString()
  STRN?: string;

  @IsOptional()
  @IsString()
  NTN?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  locationTitle?: string;

  @IsOptional()
  @IsString()
  latitude?: string;

  @IsOptional()
  @IsString()
  longitude?: string;

  @IsOptional()
  @IsBoolean()
  locationLock?: boolean;

  @IsOptional()
  @IsBoolean()
  saleTax?: boolean;

  @IsOptional()
  @IsEnum(RetailerClass)
  class?: RetailerClass;

  @IsOptional()
  @IsEnum(Status)
  status?: Status;

  @IsOptional()
  @IsUUID()
  routeId?: string;

  @IsOptional()
  @IsUUID()
  retailerCategoryId?: string;

  @IsOptional()
  @IsUUID()
  retailerChannelId?: string;
}

export class BulkUpdateRetailerDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Transform(({ value }) => parseShopsField(value))
  @Type(() => UpdateRetailerShopDto)
  shops: UpdateRetailerShopDto[];
}
