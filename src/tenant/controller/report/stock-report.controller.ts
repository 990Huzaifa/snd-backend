import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import { TenantJwtAuthGuard } from 'src/auth/tenant-jwt-auth.guard';
import { TenantPermissionGuard } from 'src/auth/tenant-permission.guard';
import { RequirePermissions } from 'src/auth/require-permission.decorator';
import { TenantConnectionGuard } from 'src/common/guards/tenant-connection.guard';
import { TenantJwtGuard } from 'src/common/guards/tenant-jwt.guard';
import { TenantConnection } from 'src/common/tenant/tenant-connection.decorator';
import { StockReportDto } from '../../dto/report/stock-report.dto';
import { StockReportService } from '../../service/report/stock-report.service';

@Controller('tenant/reports/stock')
@UseGuards(
  TenantJwtAuthGuard,
  TenantJwtGuard,
  TenantConnectionGuard,
  TenantPermissionGuard,
)
export class StockReportController {
  constructor(private readonly stockReportService: StockReportService) {}

  @Get('overview')
  @RequirePermissions('VIEW_STOCK_REPORT')
  overview(
    @TenantConnection() tenantDb: DataSource,
    @Query() query: StockReportDto,
    @Req() req: Request,
  ) {
    return this.stockReportService.getOverview(
      tenantDb,
      query,
      req.user as { userId: string },
    );
  }
}
