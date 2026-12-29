import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';
import { RetailerClass, Status } from 'src/tenant-db/entities/retailer.entity';

export class CreateRetailerDto {
  @IsString()
  shopName: string;

  @IsString()
  ownerName: string;

  @IsOptional()
  @IsString()
  image?: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  assetIds?: string[];

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  CNIC?: string;

  @IsOptional()
  @IsString()
  STRN?: string;

  @IsOptional()
  @IsString()
  NTN?: string;

  @IsString()
  address: string;

  @IsString()
  locationTitle: string;

  @IsString()
  latitude: string;

  @IsString()
  longitude: string;

  @IsString()
  maxRadius: string;

  @IsOptional()
  @IsBoolean()
  locationLock?: boolean;

  @IsOptional()
  @IsBoolean()
  saleTax?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== '')
  @IsUUID()
  taxId?: string | null;

  @IsString()
  creditLimit: string;

  @IsOptional()
  @Transform(({ value }) => (value === '' || value === undefined ? null : value))
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  creditDays?: number | null;

  @IsEnum(RetailerClass)
  class: RetailerClass;

  @IsOptional()
  @IsEnum(Status)
  status?: Status;

  @IsUUID()
  routeId: string;

  @IsUUID()
  retailerCategoryId: string;

  @IsUUID()
  retailerChannelId: string;

  @IsOptional()
  @IsUUID()
  approvedBy?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  openingBalance?: number;
}
