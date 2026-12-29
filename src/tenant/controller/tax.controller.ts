import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { TenantJwtAuthGuard } from 'src/auth/tenant-jwt-auth.guard';
import { TenantPermissionGuard } from 'src/auth/tenant-permission.guard';
import { RequirePermissions } from 'src/auth/require-permission.decorator';
import { TenantConnectionGuard } from 'src/common/guards/tenant-connection.guard';
import { TenantJwtGuard } from 'src/common/guards/tenant-jwt.guard';
import { TenantConnection } from 'src/common/tenant/tenant-connection.decorator';
import { TaxService } from '../service/tax.service';
import { CreateTaxDto } from '../dto/tax/create-tax.dto';
import { UpdateTaxDto } from '../dto/tax/update-tax.dto';

@Controller('tenant/taxes')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantPermissionGuard,
)
export class TaxController {
  constructor(private readonly taxService: TaxService) {}

  @Post('create')
  @RequirePermissions('UPDATE_SYSTEM_SETTING')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateTaxDto,
    @Req() req: Request,
  ) {
    return this.taxService.create(tenantDb, dto, req.user);
  }

  @Get()
  @RequirePermissions('VIEW_SYSTEM_SETTING')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search: string = '',
    @Req() req: Request,
  ) {
    return this.taxService.list(tenantDb, page, limit, search, req.user);
  }

  @Get(':id')
  @RequirePermissions('VIEW_SYSTEM_SETTING')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.taxService.view(tenantDb, id, req.user);
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_SYSTEM_SETTING')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Body() dto: UpdateTaxDto,
    @Req() req: Request,
  ) {
    return this.taxService.edit(tenantDb, id, dto, req.user);
  }

  @Delete(':id')
  @RequirePermissions('UPDATE_SYSTEM_SETTING')
  delete(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.taxService.delete(tenantDb, id, req.user);
  }
}
