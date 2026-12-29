import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { BusinessSetting } from 'src/tenant-db/entities/business-setting.entity';
import { ActivityLogService } from './activity-log.service';
import { UpdateBusinessSettingDto } from '../dto/business-setting/update-business-setting.dto';

const EMPTY_SETTINGS: Partial<BusinessSetting> = {
  businessName: null,
  logo: null,
  contactPhone: null,
  customerSupportNumber: null,
  address: null,
  ntn: null,
};

@Injectable()
export class BusinessSettingService {
  constructor(private readonly activityLogService: ActivityLogService) {}

  async get(tenantDb: DataSource, user: any) {
    const settings = await this.getOrCreate(tenantDb);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'BUSINESS_SETTING_VIEWED',
      description: 'Business settings viewed',
      metadata: { businessSettingId: settings.id },
    });

    return settings;
  }

  async update(
    tenantDb: DataSource,
    dto: UpdateBusinessSettingDto,
    user: any,
  ) {
    const settings = await this.getOrCreate(tenantDb);

    if (dto.businessName !== undefined) {
      settings.businessName = dto.businessName.trim() || null;
    }
    if (dto.logo !== undefined) {
      settings.logo = dto.logo?.trim() || null;
    }
    if (dto.contactPhone !== undefined) {
      settings.contactPhone = dto.contactPhone.trim() || null;
    }
    if (dto.customerSupportNumber !== undefined) {
      settings.customerSupportNumber = dto.customerSupportNumber.trim() || null;
    }
    if (dto.address !== undefined) {
      settings.address = dto.address.trim() || null;
    }
    if (dto.ntn !== undefined) {
      settings.ntn = dto.ntn?.trim() || null;
    }

    const saved = await tenantDb.getRepository(BusinessSetting).save(settings);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'BUSINESS_SETTING_UPDATED',
      description: 'Business settings updated',
      metadata: { businessSettingId: saved.id },
    });

    return {
      message: 'Business settings updated successfully',
      settings: saved,
    };
  }

  private async getOrCreate(tenantDb: DataSource): Promise<BusinessSetting> {
    const repo = tenantDb.getRepository(BusinessSetting);
    const existing = await repo.find({
      order: { id: 'ASC' },
      take: 1,
    });

    if (existing[0]) {
      return existing[0];
    }

    return repo.save(repo.create(EMPTY_SETTINGS));
  }
}
