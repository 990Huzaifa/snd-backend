import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets, DataSource, Repository } from 'typeorm';
import { Company } from 'src/tenant-db/entities/company.entity';
import { Distributor } from 'src/tenant-db/entities/distributor.entity';
import { Product } from 'src/tenant-db/entities/product.entity';
import { ActivityLogService } from './activity-log.service';
import { CreateCompanyDto } from '../dto/company/create-company.dto';
import { UpdateCompanyDto } from '../dto/company/update-company.dto';
import { MasterGeoHelperService } from './master-geo-helper.service';

@Injectable()
export class CompanyService {
  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly masterGeoHelperService: MasterGeoHelperService,
  ) {}

  private normalize(value: string) {
    return value.trim();
  }

  private async generateUniqueCode(companyRepo: Repository<Company>): Promise<string> {
    while (true) {
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      const existing = await companyRepo.findOne({ where: { code }, select: ['id'] });
      if (!existing) {
        return code;
      }
    }
  }

  private parseBoolean(value?: string): boolean | undefined {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (value === 'true') {
      return true;
    }
    if (value === 'false') {
      return false;
    }
    return undefined;
  }

  private async attachGeoNames<T extends { countryId?: string | null; stateId?: string | null; cityId?: string | null }>(
    data: T,
  ): Promise<T & { countryName: string | null; stateName: string | null; cityName: string | null }> {
    const [countryName, stateName, cityName] = await Promise.all([
      this.masterGeoHelperService.getCountryNameById(data.countryId),
      this.masterGeoHelperService.getStateNameById(data.stateId),
      this.masterGeoHelperService.getCityNameById(data.cityId),
    ]);

    return {
      ...data,
      countryName,
      stateName,
      cityName,
    };
  }

  async create(tenantDb: DataSource, dto: CreateCompanyDto, user: any) {
    const companyRepo = tenantDb.getRepository(Company);
    const name = this.normalize(dto.name);

    const existingCompany = await companyRepo.findOne({
      where: { name, isDeleted: false },
    });
    if (existingCompany) {
      throw new ConflictException('Company with this name already exists');
    }

    const code = await this.generateUniqueCode(companyRepo);
    const company = companyRepo.create({
      code,
      name,
      email: dto.email ? this.normalize(dto.email).toLowerCase() : null,
      phone: dto.phone ? this.normalize(dto.phone) : null,
      address: dto.address ? this.normalize(dto.address) : null,
      countryId: dto.countryId?.trim() || null,
      stateId: dto.stateId?.trim() || null,
      cityId: dto.cityId?.trim() || null,
      isActive: dto.isActive ?? true,
    });

    const createdCompany = await companyRepo.save(company);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_CREATED',
      description: `Company ${createdCompany.name} created`,
      metadata: { companyId: createdCompany.id, code: createdCompany.code },
    });

    return createdCompany;
  }

  async list(
    tenantDb: DataSource,
    page: number,
    limit: number,
    search: string,
    isActive: string | undefined,
    user: any,
  ) {
    const query = tenantDb
      .getRepository(Company)
      .createQueryBuilder('company')
      .where('company.isDeleted = :isDeleted', { isDeleted: false });

    const normalizedSearch = search.trim();
    if (normalizedSearch) {
      query.andWhere(
        new Brackets((subQuery) => {
          subQuery
            .where('company.name LIKE :search', { search: `%${normalizedSearch}%` })
            .orWhere('company.code LIKE :search', { search: `%${normalizedSearch}%` })
            .orWhere('company.email LIKE :search', { search: `%${normalizedSearch}%` })
            .orWhere('company.phone LIKE :search', { search: `%${normalizedSearch}%` });
        }),
      );
    }

    const activeFilter = this.parseBoolean(isActive);
    if (activeFilter !== undefined) {
      query.andWhere('company.isActive = :isActive', { isActive: activeFilter });
    }

    const [companies, total] = await query
      .orderBy('company.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const companiesWithGeoNames = await Promise.all(
      companies.map((company) => this.attachGeoNames(company)),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_LISTED',
      description: 'Companies listed',
      metadata: { total, page, limit, isActive: activeFilter },
    });

    return { result: companiesWithGeoNames, meta: { total, page, limit } };
  }

  async view(tenantDb: DataSource, id: string, user: any) {
    const company = await tenantDb.getRepository(Company).findOne({
      where: { id, isDeleted: false },
      relations: ['distributors'],
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const companyWithGeoNames = await this.attachGeoNames(company);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_VIEWED',
      description: `Company ${company.name} viewed`,
      metadata: { companyId: company.id },
    });

    return companyWithGeoNames;
  }

  async edit(tenantDb: DataSource, id: string, dto: UpdateCompanyDto, user: any) {
    const companyRepo = tenantDb.getRepository(Company);
    const company = await companyRepo.findOne({
      where: { id, isDeleted: false },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    if (dto.name !== undefined) {
      const nextName = this.normalize(dto.name);
      if (nextName !== company.name) {
        const duplicate = await companyRepo.findOne({
          where: { name: nextName, isDeleted: false },
        });
        if (duplicate && duplicate.id !== company.id) {
          throw new ConflictException('Company with this name already exists');
        }
      }
      company.name = nextName;
    }

    if (dto.email !== undefined) {
      company.email = dto.email ? this.normalize(dto.email).toLowerCase() : null;
    }
    if (dto.phone !== undefined) {
      company.phone = dto.phone ? this.normalize(dto.phone) : null;
    }
    if (dto.address !== undefined) {
      company.address = dto.address ? this.normalize(dto.address) : null;
    }
    if (dto.countryId !== undefined) company.countryId = dto.countryId?.trim() || null;
    if (dto.stateId !== undefined) company.stateId = dto.stateId?.trim() || null;
    if (dto.cityId !== undefined) company.cityId = dto.cityId?.trim() || null;
    if (dto.isActive !== undefined) company.isActive = dto.isActive;

    await companyRepo.save(company);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_UPDATED',
      description: `Company ${company.name} updated`,
      metadata: { companyId: company.id, code: company.code },
    });

    return company;
  }

  async updateStatus(tenantDb: DataSource, id: string, status: boolean, user: any) {
    const company = await tenantDb.getRepository(Company).findOne({
      where: { id, isDeleted: false },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    company.isActive = status;
    await tenantDb.getRepository(Company).save(company);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_STATUS_UPDATED',
      description: `Company ${company.name} status updated to ${status}`,
      metadata: { companyId: company.id, status },
    });

    return {
      message: 'Company status updated successfully',
      company: {
        id: company.id,
        name: company.name,
        status: company.isActive,
      },
    };
  }

  async delete(tenantDb: DataSource, id: string, user: any) {
    const companyRepo = tenantDb.getRepository(Company);
    const distributorRepo = tenantDb.getRepository(Distributor);
    const productRepo = tenantDb.getRepository(Product);

    const company = await companyRepo.findOne({
      where: { id, isDeleted: false },
    });
    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const distributorCount = await distributorRepo.count({
      where: { company: { id: company.id }, isDeleted: false },
    });
    if (distributorCount > 0) {
      throw new ConflictException('Company is in use by distributors and cannot be deleted');
    }

    const productCount = await productRepo.count({
      where: { companyId: company.id, isDelete: false },
    });
    if (productCount > 0) {
      throw new ConflictException('Company is in use by products and cannot be deleted');
    }

    company.isDeleted = true;
    company.isActive = false;
    await companyRepo.save(company);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'COMPANY_DELETED',
      description: `Company ${company.name} deleted`,
      metadata: { companyId: company.id },
    });

    return { message: 'Company deleted successfully' };
  }
}
