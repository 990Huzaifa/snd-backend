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
import { CompanyService } from '../service/company.service';
import { CreateCompanyDto } from '../dto/company/create-company.dto';
import { UpdateCompanyDto } from '../dto/company/update-company.dto';

@Controller('tenant/companies')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantPermissionGuard,
)
export class CompanyController {
  constructor(private readonly companyService: CompanyService) {}

  @Post('create')
  @RequirePermissions('CREATE_COMPANY')
  create(
    @TenantConnection() tenantDb: DataSource,
    @Body() dto: CreateCompanyDto,
    @Req() req: Request,
  ) {
    return this.companyService.create(tenantDb, dto, req.user);
  }

  @Get()
  @RequirePermissions('LIST_COMPANY')
  list(
    @TenantConnection() tenantDb: DataSource,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search: string = '',
    @Req() req: Request,
    @Query('isActive') isActive?: string,
  ) {
    return this.companyService.list(
      tenantDb,
      page,
      limit,
      search,
      isActive,
      req.user,
    );
  }

  @Get(':id')
  @RequirePermissions('VIEW_COMPANY')
  view(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.companyService.view(tenantDb, id, req.user);
  }

  @Put('update/:id')
  @RequirePermissions('UPDATE_COMPANY')
  edit(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Body() dto: UpdateCompanyDto,
    @Req() req: Request,
  ) {
    return this.companyService.edit(tenantDb, id, dto, req.user);
  }

  @Put('update/:id/status')
  @RequirePermissions('UPDATE_COMPANY')
  updateStatus(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Query('status') status: boolean,
    @Req() req: Request,
  ) {
    return this.companyService.updateStatus(tenantDb, id, status, req.user);
  }

  @Delete(':id')
  @RequirePermissions('DELETE_COMPANY')
  delete(
    @TenantConnection() tenantDb: DataSource,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.companyService.delete(tenantDb, id, req.user);
  }
}
