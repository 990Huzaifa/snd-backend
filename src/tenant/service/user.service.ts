import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataSource, In, Like, Not, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { MailService } from 'src/common/mail/mail.service';
import { DeviceApprovedStatus, SalesmanDistributor, User, UserLocation, UserType } from 'src/tenant-db/entities/user.entity';
import { Role } from 'src/tenant-db/entities/role.entity';
import { Designation } from 'src/tenant-db/entities/user.entity';
import { Asset, AssetStatus } from 'src/tenant-db/entities/asset.entity';
import { CreateTenantUserDto, UserLocationItemDto } from '../dto/user/create-tenant-user.dto';
import { InviteTenantUserDto } from '../dto/user/invite-tenant-user.dto';
import { UpdateTenantUserDto } from '../dto/user/update-tenant-user.dto';
import { ActivityLogService } from './activity-log.service';
import { MasterGeoHelperService } from './master-geo-helper.service';
import {
  ASSET_RULES,
  AssetEntityType,
  AssetPurpose,
} from '../config/asset-rules.config';
import { Distributor } from 'src/tenant-db/entities/distributor.entity';
import { S3Service } from 'src/common/s3/s3.service';
import {
  parseGeoCoordinate,
  parseMaxRadiusKm,
} from 'src/common/geo/geo.util';

@Injectable()
export class UserService {
  constructor(
    private readonly mailService: MailService,
    private readonly jwtService: JwtService,
    private readonly activityLogService: ActivityLogService,
    private readonly masterGeoHelperService: MasterGeoHelperService,
    private readonly s3Service: S3Service,
  ) {}

  private async generateUniqueUserCode(userRepo: Repository<User>): Promise<string> {
    while (true) {
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      const existing = await userRepo.findOne({ where: { code }, select: ['id'] });
      if (!existing) {
        return code;
      }
    }
  }

  private buildUserSetupUrl(
    userCode: string,
    token: string,
    tenantCode?: string,
    requestBaseUrl?: string,
    tenantSubdomain?: string,
  ) {
    let baseUrl =
      (requestBaseUrl || process.env.TENANT_SETUP_BASE_URL || '')
        .replace(/\/+$/, '');

    if (!baseUrl && tenantSubdomain && process.env.DOMAIN) {
      baseUrl = `https://${tenantSubdomain}.${process.env.DOMAIN}`;
    }
    const query = new URLSearchParams();
    query.set('token', token);
    if (tenantCode) {
      query.set('tenantCode', tenantCode);
    }
    return `${baseUrl}/user/${userCode}/setup?${query.toString()}`;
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

  private async resolveAvatarAsset(
    tenantDb: DataSource,
    tenantCode: string,
    assetId: string,
    user: { userId: string },
  ): Promise<string> {
    const assetRepo = tenantDb.getRepository(Asset);
    const asset = await assetRepo.findOne({ where: { id: assetId } });

    if (!asset) {
      throw new NotFoundException(`Asset ${assetId} not found`);
    }
    if (asset.uploadedById !== user.userId) {
      throw new ForbiddenException(`Not allowed to use asset ${assetId}`);
    }
    if (asset.status !== AssetStatus.APPROVED) {
      throw new BadRequestException(
        `Asset ${assetId} must be confirmed (APPROVED) before use as avatar`,
      );
    }
    if (asset.purpose !== AssetPurpose.USER_AVATAR) {
      throw new BadRequestException(`Asset ${assetId} is not a user avatar`);
    }
    if (asset.entityId != null || asset.attachedAt != null) {
      throw new BadRequestException(`Asset ${assetId} is already linked to an entity`);
    }

    const avatarRules = ASSET_RULES[AssetPurpose.USER_AVATAR];
    const tempPrefix = `tenants/${tenantCode}/temp/uploads/${asset.id}.`;
    const finalPrefix = `tenants/${tenantCode}/${avatarRules.folder}/${asset.id}.`;
    if (!asset.s3Key.startsWith(tempPrefix) && !asset.s3Key.startsWith(finalPrefix)) {
      throw new BadRequestException(`Asset ${assetId} has an unexpected storage key`);
    }

    return this.s3Service.getObjectUrl(asset.s3Key);
  }

  private normalizeUserLocations(
    locations: UserLocationItemDto[] | undefined,
  ): Array<{
    locationTitle: string | null;
    latitude: string;
    longitude: string;
    maxRadius: string;
  }> {
    if (!locations?.length) {
      return [];
    }

    return locations.map((item, index) => {
      try {
        parseGeoCoordinate(item.latitude, `locations[${index}].latitude`);
        parseGeoCoordinate(item.longitude, `locations[${index}].longitude`);
        parseMaxRadiusKm(item.maxRadius);
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error
            ? error.message
            : `Invalid location at index ${index}`,
        );
      }

      return {
        locationTitle: item.locationTitle?.trim() || null,
        latitude: item.latitude.trim(),
        longitude: item.longitude.trim(),
        maxRadius: item.maxRadius.trim(),
      };
    });
  }

  private async syncUserLocations(
    tenantDb: DataSource,
    userId: string,
    locations: UserLocationItemDto[] | undefined,
  ) {
    if (locations === undefined) {
      return;
    }

    const locationRepo = tenantDb.getRepository(UserLocation);
    await locationRepo.delete({ userId });

    const normalized = this.normalizeUserLocations(locations);
    if (!normalized.length) {
      return;
    }

    await locationRepo.save(
      normalized.map((item) =>
        locationRepo.create({
          userId,
          locationTitle: item.locationTitle,
          latitude: item.latitude,
          longitude: item.longitude,
          maxRadius: item.maxRadius,
        }),
      ),
    );
  }

  async updateUserAvatar(
    tenantDb: DataSource,
    tenantCode: string,
    userId: string,
    assetId: string | null,
    authUser: { userId: string },
  ) {
    const userRepo = tenantDb.getRepository(User);
    const user = await userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    let avatarUrl: string | null = null;

    if (assetId) {
      avatarUrl = await this.resolveAvatarAsset(tenantDb, tenantCode, assetId, authUser);

      const assetRepo = tenantDb.getRepository(Asset);
      await assetRepo.update(
        { id: assetId },
        {
          entityType: AssetEntityType.USER,
          entityId: userId,
          attachedAt: new Date(),
        },
      );
    }

    user.avatar = avatarUrl;
    await userRepo.save(user);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: authUser.userId,
      action: 'USER_AVATAR_UPDATED',
      description: `User ${user.email} avatar updated`,
      metadata: { userId: user.id, assetId },
    });

    delete user.password;
    return user;
  }

  async listUsers(tenantDb: DataSource, page: number, limit: number, search: string, sort: string, sortDirection: string, roleId: string, designationId: string, user: any) {
    const userRepo = tenantDb.getRepository(User);
    const roleRepo = tenantDb.getRepository(Role);
    const designationRepo = tenantDb.getRepository(Designation);
    const totalUsers = await userRepo.count({
      where: {
        isDeleted: false,
      },
    });
    const totalActiveUsers = await userRepo.count({
      where: {
        isDeleted: false,
        isActive: true,
      },
    });
    const totalInactiveUsers = await userRepo.count({
      where: {
        isDeleted: false,
        isActive: false,
      },
    });
    const [users, total] = await userRepo.findAndCount({
      relations: ['role', 'designation', 'assignedDistributors', 'userLocations'],
      where: {
        name: Like(`%${search}%`),
        id: Not(user.userId),
        role: roleId ? await roleRepo.findOne({ where: { id: roleId } }) : undefined,
        designation: designationId ? await designationRepo.findOne({ where: { id: Number(designationId) } }) : undefined,
        isDeleted: false,
      },
      order: { [sort]: sortDirection },
      skip: (page - 1) * limit,
      take: limit,
    });
    users.forEach(user => {
      delete user.password;
    });

    // remove admin role user from the list
    // const filteredusers = users.filter(user => user.role.code !== 'SUPER_ADMIN');
    
    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'USER_LISTED',
      description: `Users listed`,
      metadata: { total, page, limit },
    });

    return {
      result: users,
      totalUsers,
      totalActiveUsers,
      totalInactiveUsers,
      meta: {
        total: total,
        page,
        limit,
      },
    };
  }

  async getUserById(tenantDb: DataSource, id: string, Authuser: any) {
    const userRepo = tenantDb.getRepository(User);
    const user = await userRepo.findOne({
      where: { id },
      relations: ['role', 'designation', 'assignedDistributors', 'userLocations'],
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const userWithGeoNames = await this.attachGeoNames(user);
    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser.userId,
      action: 'USER_VIEWED',
      description: `User ${user.email} viewed`,
      metadata: { userId: user.id },
    });
    return userWithGeoNames;
  }

  async createUser(tenantDb: DataSource, tenantCode: string, dto: CreateTenantUserDto, Authuser: any) {
    const userRepo = tenantDb.getRepository(User);
    const roleRepo = tenantDb.getRepository(Role);
    const designationRepo = tenantDb.getRepository(Designation);
    const code = await this.generateUniqueUserCode(userRepo);
    const email = dto.email.trim().toLowerCase();

    const existingByEmail = await userRepo.findOne({
      where: { email },
      select: ['id'],
    });
    if (existingByEmail) {
      throw new ConflictException('User with this email already exists');
    }

    const existingByCode = await userRepo.findOne({
      where: { code },
      select: ['id'],
    });
    if (existingByCode) {
      throw new ConflictException('User with this code already exists');
    }

    const role = await roleRepo.findOne({
      where: { id: dto.roleId },
    });
    if (!role) {
      throw new NotFoundException('Role not found');
    }

    let designation: Designation | null = null;
    if (dto.designationId !== undefined && dto.designationId !== null) {
      designation = await designationRepo.findOne({
        where: { id: dto.designationId },
      });
      if (!designation) {
        throw new NotFoundException('Designation not found');
      }
    }

    let avatarUrl: string | null = null;
    if (dto.avatarAssetId) {
      avatarUrl = await this.resolveAvatarAsset(
        tenantDb,
        tenantCode,
        dto.avatarAssetId,
        Authuser,
      );
    }

    const user = userRepo.create({
      code,
      type: dto.type ?? UserType.USER,
      name: dto.name.trim(),
      email,
      password: await bcrypt.hash(dto.password, 10),
      phone: dto.phone?.trim(),
      role,
      designation,
      avatar: avatarUrl,
      joiningDate: dto.joiningDate ?? new Date(),
      leavingDate: dto.leavingDate ?? null,
      cnic: dto.cnic?.trim() ?? null,
      address: dto.address ?? null,
      countryId: dto.countryId ?? null,
      stateId: dto.stateId ?? null,
      cityId: dto.cityId ?? null,
      deviceId: dto.deviceId ?? null,
      fcmToken: dto.fcmToken ?? null,
      isActive: dto.isActive ?? false,
      isDeleted: false,
      allowRetailerCheckin: dto.allowRetailerCheckin ?? false,
    });

    const createdUser = await userRepo.save(user);
    await this.syncUserLocations(tenantDb, createdUser.id, dto.locations);

    if (dto.avatarAssetId) {
      const assetRepo = tenantDb.getRepository(Asset);
      await assetRepo.update(
        { id: dto.avatarAssetId },
        {
          entityType: AssetEntityType.USER,
          entityId: createdUser.id,
          attachedAt: new Date(),
        },
      );
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser.userId,
      action: 'USER_CREATED',
      description: `User ${createdUser.email} created`,
      metadata: { userId: createdUser.id, roleId: role.id },
    });

    delete createdUser.password;

    const withRelations = await userRepo.findOne({
      where: { id: createdUser.id },
      relations: ['role', 'designation', 'assignedDistributors', 'userLocations'],
    });
    return this.attachGeoNames(withRelations ?? createdUser);
  }

  async updateUserStatus(tenantDb: DataSource, id: string, status: boolean, Authuser: any) {
    const userRepo = tenantDb.getRepository(User);
    const user = await userRepo.findOne({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    user.isActive = status;
    await userRepo.save(user);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser.userId,
      action: 'USER_STATUS_UPDATED',
      description: `User ${user.email} status updated`,
      metadata: { userId: user.id, isActive: user.isActive },
    });

    return {
      message: 'User status updated successfully',
      user,
    };
  }

  async updateUser(
    tenantDb: DataSource,
    id: string,
    dto: UpdateTenantUserDto,
    authUser: { userId: string },
  ) {
    const userRepo = tenantDb.getRepository(User);
    const roleRepo = tenantDb.getRepository(Role);
    const designationRepo = tenantDb.getRepository(Designation);

    const user = await userRepo.findOne({
      where: { id, isDeleted: false },
      relations: ['role', 'designation'],
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();
      const existingByEmail = await userRepo.findOne({
        where: { email },
        select: ['id'],
      });
      if (existingByEmail && existingByEmail.id !== id) {
        throw new ConflictException('User with this email already exists');
      }
      user.email = email;
    }

    if (dto.roleId !== undefined) {
      const role = await roleRepo.findOne({ where: { id: dto.roleId } });
      if (!role) {
        throw new NotFoundException('Role not found');
      }
      user.role = role;
    }

    if (dto.designationId !== undefined) {
      if (dto.designationId === null) {
        user.designation = null;
      } else {
        const designation = await designationRepo.findOne({
          where: { id: dto.designationId },
        });
        if (!designation) {
          throw new NotFoundException('Designation not found');
        }
        user.designation = designation;
      }
    }

    if (dto.name !== undefined) user.name = dto.name.trim();
    if (dto.type !== undefined) user.type = dto.type;
    if (dto.phone !== undefined) user.phone = dto.phone?.trim() ?? null;
    if (dto.cnic !== undefined) user.cnic = dto.cnic?.trim() ?? null;
    if (dto.address !== undefined) user.address = dto.address?.trim() ?? null;
    if (dto.countryId !== undefined) user.countryId = dto.countryId?.trim() || null;
    if (dto.stateId !== undefined) user.stateId = dto.stateId?.trim() || null;
    if (dto.cityId !== undefined) user.cityId = dto.cityId?.trim() || null;
    if (dto.allowRetailerCheckin !== undefined) {
      user.allowRetailerCheckin = dto.allowRetailerCheckin;
    }

    if (dto.password !== undefined && dto.password.trim()) {
      user.password = await bcrypt.hash(dto.password.trim(), 10);
    }

    const updatedUser = await userRepo.save(user);
    await this.syncUserLocations(tenantDb, updatedUser.id, dto.locations);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: authUser.userId,
      action: 'USER_UPDATED',
      description: `User ${updatedUser.email} updated`,
      metadata: { userId: updatedUser.id },
    });

    const refreshed = await userRepo.findOne({
      where: { id: updatedUser.id },
      relations: ['role', 'designation', 'assignedDistributors', 'userLocations'],
    });
    const userWithGeoNames = await this.attachGeoNames(refreshed ?? updatedUser);
    delete userWithGeoNames.password;
    return userWithGeoNames;
  }
  
  async inviteUser(
    tenantDb: DataSource,
    dto: InviteTenantUserDto,
    tenantCode?: string,
    tenantName?: string,
    requestBaseUrl?: string,
    Authuser?: any,
    tenantSubdomain?: string,
  ) {
    const userRepo = tenantDb.getRepository(User);
    const roleRepo = tenantDb.getRepository(Role);
    const designationRepo = tenantDb.getRepository(Designation);
    const email = dto.email.trim().toLowerCase();

    const role = await roleRepo.findOne({ where: { id: dto.roleId } });
    if (!role) {
      throw new NotFoundException('Role not found');
    }

    let designation: Designation | null = null;
    if (dto.designationId !== undefined && dto.designationId !== null) {
      designation = await designationRepo.findOne({
        where: { id: dto.designationId },
      });
      if (!designation) {
        throw new NotFoundException('Designation not found');
      }
    }

    let user = await userRepo.findOne({
      where: { email },
      relations: ['role', 'designation'],
    });

    if (!user) {
      user = userRepo.create({
        code: await this.generateUniqueUserCode(userRepo),
        name: email.split('@')[0],
        email,
        password: null,
        roleId: role.id,
        role,
        designationId: designation?.id ?? null,
        designation: designation ?? undefined,
        isActive: true,
        isDeleted: false,
      });
    } else {
      if (user.password) {
        throw new ConflictException('User already has an active account');
      }
      user.roleId = role.id;
      user.role = role;
      user.designationId = designation?.id ?? null;
      user.designation = designation ?? undefined;
      user.isActive = true;
      user.isDeleted = false;
    }

    const savedUser = await userRepo.save(user);
    const token = this.jwtService.sign(
      {
        type: 'tenant_user_invite',
        userId: savedUser.id,
        userCode: savedUser.code,
        email: savedUser.email,
      },
      { expiresIn: '7d' },
    );

    const setupUrl = this.buildUserSetupUrl(
      savedUser.code,
      token,
      tenantCode,
      requestBaseUrl,
      tenantSubdomain,
    );
    const emailHtml = this.mailService.renderTenantUserInviteTemplate({
      logoUrl: process.env.APP_LOGO_URL || 'https://snd.com/logo.png',
      invitedByName: 'your administrator',
      tenantName: tenantName || 'your tenant',
      setupUrl,
      year: new Date().getFullYear(),
    });

    await this.mailService.sendEmail(
      savedUser.email,
      `You're invited to ${tenantName || 'SalesVince'}`,
      emailHtml,
      'noreply@salesvince.com',
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser?.userId ?? null,
      action: 'USER_INVITED',
      description: `Invitation sent to ${savedUser.email}`,
      metadata: { userId: savedUser.id, email: savedUser.email, roleId: role.id },
    });

    return {
      message: 'Invitation sent successfully',
      userCode: savedUser.code,
      email: savedUser.email,
      setupUrl,
    };
  }

  async assignDistributorsToUser(tenantDb: DataSource, userId: string, distributorIds: string[], Authuser: any) {
    const userRepo = tenantDb.getRepository(User);
    const distributorRepo = tenantDb.getRepository(Distributor);
    const user = await userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const salesmanDistributorRepo = tenantDb.getRepository(SalesmanDistributor);
    const salesmanDistributors = await salesmanDistributorRepo.find({ where: { userId } });
    if (salesmanDistributors.length > 0) {
      for (const salesmanDistributor of salesmanDistributors) {
        await salesmanDistributorRepo.remove(salesmanDistributor);
      }
    }
    const distributors = await distributorRepo.find({ where: { id: In(distributorIds) } });
    if (distributors.length !== distributorIds.length) {
      throw new NotFoundException('Some distributors not found');
    }
    for (const distributor of distributors) {
      const salesmanDistributor = salesmanDistributorRepo.create({
        userId,
        distributorId: distributor.id,
      });
      await salesmanDistributorRepo.save(salesmanDistributor);
    }

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser.userId,
      action: 'DISTRIBUTORS_ASSIGNED_TO_USER',
      description: `Distributors ${distributorIds.join(', ')} assigned to user ${userId}`,
      metadata: { userId: userId, distributorIds: distributorIds },
    });
    return {
      message: 'Distributors assigned to user successfully',
      user,
      distributors,
    };
  }

  async approveDevice(tenantDb: DataSource, userId: string, status: DeviceApprovedStatus, Authuser: any) {
    const userRepo = tenantDb.getRepository(User);
    const user = await userRepo.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    user.deviceApprovedStatus = status;
    if (status === DeviceApprovedStatus.REJECTED) {
      user.deviceId = null;
    }
    await userRepo.save(user);

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: Authuser.userId,
      action: 'DEVICE_APPROVED',
      description: `Device approved for user ${userId}`,
      metadata: { userId: userId },
    });
    return {
      message: 'Device approved successfully',
      user,
    };
  }
}

