import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Tax } from 'src/tenant-db/entities/tax.entity';
import { ActivityLogService } from './activity-log.service';
import { CreateTaxDto } from '../dto/tax/create-tax.dto';
import { UpdateTaxDto } from '../dto/tax/update-tax.dto';

@Injectable()
export class TaxService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  private formatValue(value: number): string {
    return Number(value).toFixed(2);
  }

  private taxLabel(tax: Pick<Tax, 'type' | 'value'>): string {
    return `${tax.type} ${Number(tax.value)}%`;
  }

  async create(tenantDb: DataSource, dto: CreateTaxDto, user: any) {
    const repo = tenantDb.getRepository(Tax);
    const created = await repo.save(
      repo.create({
        type: dto.type,
        value: this.formatValue(dto.value),
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TAX_CREATED',
      description: `Tax ${this.taxLabel(created)} created`,
      metadata: { taxId: created.id },
    });

    return created;
  }

  async list(
    tenantDb: DataSource,
    page: number,
    limit: number,
    search: string,
    user: any,
  ) {
    const pageNumber = Number(page) || 1;
    const limitNumber = Number(limit) || 10;
    const searchTerm = typeof search === 'string' ? search.trim() : '';

    const query = tenantDb
      .getRepository(Tax)
      .createQueryBuilder('tax')
      .orderBy('tax.createdAt', 'DESC')
      .skip((pageNumber - 1) * limitNumber)
      .take(limitNumber);

    if (searchTerm) {
      query.where(
        'CAST(tax.type AS TEXT) ILIKE :search OR CAST(tax.value AS TEXT) ILIKE :search',
        { search: `%${searchTerm}%` },
      );
    }

    const [taxes, total] = await query.getManyAndCount();

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TAX_LISTED',
      description: 'Taxes listed',
      metadata: { total, page: pageNumber, limit: limitNumber },
    });

    return { result: taxes, meta: { total, page: pageNumber, limit: limitNumber } };
  }

  async view(tenantDb: DataSource, id: string, user: any) {
    const tax = await tenantDb.getRepository(Tax).findOne({ where: { id } });

    if (!tax) {
      throw new NotFoundException('Tax not found');
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TAX_VIEWED',
      description: `Tax ${this.taxLabel(tax)} viewed`,
      metadata: { taxId: tax.id },
    });

    return tax;
  }

  async edit(tenantDb: DataSource, id: string, dto: UpdateTaxDto, user: any) {
    const repo = tenantDb.getRepository(Tax);
    const tax = await repo.findOne({ where: { id } });

    if (!tax) {
      throw new NotFoundException('Tax not found');
    }

    if (dto.type !== undefined) {
      tax.type = dto.type;
    }

    if (dto.value !== undefined) {
      tax.value = this.formatValue(dto.value);
    }

    const updated = await repo.save(tax);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TAX_UPDATED',
      description: `Tax ${this.taxLabel(updated)} updated`,
      metadata: { taxId: updated.id },
    });

    return updated;
  }

  async delete(tenantDb: DataSource, id: string, user: any) {
    const repo = tenantDb.getRepository(Tax);
    const tax = await repo.findOne({ where: { id } });

    if (!tax) {
      throw new NotFoundException('Tax not found');
    }

    await repo.remove(tax);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'TAX_DELETED',
      description: `Tax ${this.taxLabel(tax)} deleted`,
      metadata: { taxId: tax.id },
    });

    return { message: 'Tax deleted successfully' };
  }
}
