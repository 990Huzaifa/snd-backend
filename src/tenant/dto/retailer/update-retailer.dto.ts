import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateIf,
} from 'class-validator';
import { RetailerClass, Status } from 'src/tenant-db/entities/retailer.entity';

export class UpdateRetailerDto {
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

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  locationTitle?: string | null;

  @IsOptional()
  @IsString()
  latitude?: string;

  @IsOptional()
  @IsString()
  longitude?: string;

  @IsOptional()
  @IsString()
  maxRadius?: string;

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

  @IsOptional()
  @IsString()
  creditLimit?: string;

  @IsOptional()
  @Transform(({ value }) => (value === '' || value === undefined ? null : value))
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  creditDays?: number | null;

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

  @IsOptional()
  @IsUUID()
  approvedBy?: string;
}
