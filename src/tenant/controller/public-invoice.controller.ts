import { Controller, Get, Param, StreamableFile } from '@nestjs/common';
import { PublicInvoiceService } from '../service/public-invoice.service';

@Controller('public/invoices')
export class PublicInvoiceController {
  constructor(private readonly publicInvoiceService: PublicInvoiceService) {}

  @Get(':tenantCode/:orderId/pdf')
  async downloadPdf(
    @Param('tenantCode') tenantCode: string,
    @Param('orderId') orderId: string,
  ) {
    const { buffer, fileName } = await this.publicInvoiceService.getInvoicePdf(
      tenantCode,
      orderId,
    );

    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
    });
  }

  @Get(':tenantCode/:orderId')
  getInvoice(
    @Param('tenantCode') tenantCode: string,
    @Param('orderId') orderId: string,
  ) {
    return this.publicInvoiceService.getInvoice(tenantCode, orderId);
  }
}
