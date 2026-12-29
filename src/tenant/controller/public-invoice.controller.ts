import { Controller, Get, Param } from '@nestjs/common';
import { PublicInvoiceService } from '../service/public-invoice.service';

@Controller('public/invoices')
export class PublicInvoiceController {
  constructor(private readonly publicInvoiceService: PublicInvoiceService) {}

  @Get(':tenantCode/:orderId')
  getInvoice(
    @Param('tenantCode') tenantCode: string,
    @Param('orderId') orderId: string,
  ) {
    return this.publicInvoiceService.getInvoice(tenantCode, orderId);
  }
}
