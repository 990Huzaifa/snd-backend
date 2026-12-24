import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { TenantJwtAuthGuard } from 'src/auth/tenant-jwt-auth.guard';
import { TenantPermissionGuard } from 'src/auth/tenant-permission.guard';
import { RequirePermissions } from 'src/auth/require-permission.decorator';
import { TenantConnectionGuard } from 'src/common/guards/tenant-connection.guard';
import { TenantJwtGuard } from 'src/common/guards/tenant-jwt.guard';
import { TenantConnection } from 'src/common/tenant/tenant-connection.decorator';
import { BusinessSettingService } from '../service/business-setting.service';
import { UpdateBusinessSettingDto } from '../dto/business-setting/update-business-setting.dto';

@Controller('tenant/business-settings')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantPermissionGuard,
)
export class BusinessSettingController {
  constructor(private readonly businessSettingService: BusinessSettingService) {}

  @Get()
  get(@TenantConnection() tenantDb: DataSource, @Req() req: Request) {
    return this.businessSettingService.get(tenantDb, req.user);
  }

  @Put()
  @RequirePermissions('UPDATE_SYSTEM_SETTING')
  update(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: UpdateBusinessSettingDto,
    @Req() req: Request,
  ) {
    return this.businessSettingService.update(tenantDb, dto, req.user);
  }
}
