import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Not, Repository } from 'typeorm';
import {
  isWithinRadiusKm,
  parseGeoCoordinate,
  parseMaxRadiusKm,
} from 'src/common/geo/geo.util';
import { Tenant } from 'src/master-db/entities/tenant.entity';
import { Distributor } from 'src/tenant-db/entities/distributor.entity';
import {
  Attendence,
  AttendenceStatus,
  TrackingLog,
} from 'src/tenant-db/entities/attendence.entity';
import {
  WeekDay,
} from 'src/tenant-db/entities/system-setting.entity';
import { User, UserType } from 'src/tenant-db/entities/user.entity';
import { TenantConnectionManager } from 'src/tenant-db/services/tenant-connection-manager.service';
import { ActivityLogService } from './activity-log.service';
import { SystemSettingService } from './system-setting.service';
import { AppAttendanceOverviewDto } from '../dto/attendance/app-attendance-overview.dto';
import { AttendanceOverviewDto } from '../dto/attendance/attendance-overview.dto';
import { CheckInAttendanceDto } from '../dto/attendance/check-in-attendance.dto';
import { CheckOutAttendanceDto } from '../dto/attendance/check-out-attendance.dto';
import { ListAttendanceDto } from '../dto/attendance/list-attendance.dto';
import { CreateTrackingLogDto } from '../dto/attendance/create-tracking-log.dto';
import {
  MarkAttendanceDto,
  MarkAttendanceStatus,
} from '../dto/attendance/mark-attendance.dto';

/** JS `Date#getDay()` index for each WeekDay. */
const WEEKDAY_TO_JS_DAY: Record<WeekDay, number> = {
  [WeekDay.SUNDAY]: 0,
  [WeekDay.MONDAY]: 1,
  [WeekDay.TUESDAY]: 2,
  [WeekDay.WEDNESDAY]: 3,
  [WeekDay.THURSDAY]: 4,
  [WeekDay.FRIDAY]: 5,
  [WeekDay.SATURDAY]: 6,
};

type AttendanceDayCode = 'P' | 'A' | 'HD' | 'L' | 'W' | 'NA';

type AttendanceRecordStatus =
  | 'present'
  | 'absent'
  | 'leave'
  | 'weekend'
  | 'future';

type AttendanceGeofence = {
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  source: 'user_location' | 'distributor';
  sourceId?: string | number | null;
  sourceLabel?: string | null;
};

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);
  private autoCheckoutRunning = false;

  constructor(
    private readonly activityLogService: ActivityLogService,
    private readonly systemSettingService: SystemSettingService,
    private readonly tenantConnectionManager: TenantConnectionManager,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
  ) {}

  private normalizePage(value?: number): number {
    const n = Number(value);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
  }

  private normalizeLimit(value?: number): number {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1) {
      return 10;
    }
    return Math.min(Math.floor(n), 100);
  }

  private parseOptionalDayBoundary(iso?: string): Date | undefined {
    if (!iso?.trim()) {
      return undefined;
    }
    const d = new Date(iso.trim());
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid date: ${iso}`);
    }
    return d;
  }

  private parseRequiredDateTime(value: string, fieldName: string): Date {
    const d = new Date(value.trim().replace(' ', 'T'));
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid ${fieldName}: ${value}`);
    }
    return d;
  }

  private getDayRange(reference: Date) {
    const start = this.startOfDay(reference);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start, end };
  }

  private startOfDay(date: Date): Date {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  private parseAutoCheckoutTime(value?: string | null): { hours: number; minutes: number } {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((value ?? '').trim());
    if (!match) {
      return { hours: 18, minutes: 0 };
    }
    return { hours: Number(match[1]), minutes: Number(match[2]) };
  }

  private buildAutoCheckoutAt(
    attendenceDate: Date,
    autoCheckoutTime: string,
  ): Date {
    const { hours, minutes } = this.parseAutoCheckoutTime(autoCheckoutTime);
    const checkoutAt = this.startOfDay(attendenceDate);
    checkoutAt.setHours(hours, minutes, 0, 0);
    return checkoutAt;
  }

  private resolveAutoCheckoutTime(
    attendance: Attendence,
    scheduledAt: Date,
    now: Date,
  ): Date {
    if (attendance.checkInTime && attendance.checkInTime.getTime() > scheduledAt.getTime()) {
      return now.getTime() < attendance.checkInTime.getTime()
        ? attendance.checkInTime
        : now;
    }
    return scheduledAt;
  }

  private endOfDay(date: Date): Date {
    const d = new Date(date);
    d.setHours(23, 59, 59, 999);
    return d;
  }

  private getMonthDateRange(year: number, month: number) {
    const start = this.startOfDay(new Date(year, month - 1, 1));
    const end = this.endOfDay(new Date(year, month, 0));
    return { start, end, daysInMonth: end.getDate() };
  }

  private holidayJsDays(weeklyHolidays: WeekDay[]): Set<number> {
    return new Set(
      (weeklyHolidays?.length
        ? weeklyHolidays
        : [WeekDay.SATURDAY, WeekDay.SUNDAY]
      ).map((day) => WEEKDAY_TO_JS_DAY[day]),
    );
  }

  private countWorkableDaysInMonth(
    year: number,
    month: number,
    weeklyHolidays: WeekDay[],
  ): number {
    const daysInMonth = new Date(year, month, 0).getDate();
    const holidays = this.holidayJsDays(weeklyHolidays);
    let count = 0;
    for (let day = 1; day <= daysInMonth; day += 1) {
      const dayOfWeek = new Date(year, month - 1, day).getDay();
      if (!holidays.has(dayOfWeek)) {
        count += 1;
      }
    }
    return count;
  }

  private countElapsedWorkableDaysInMonth(
    year: number,
    month: number,
    weeklyHolidays: WeekDay[],
  ): number {
    const today = this.startOfDay(new Date());
    const monthStart = this.startOfDay(new Date(year, month - 1, 1));
    const monthEnd = this.endOfDay(new Date(year, month, 0));

    if (today < monthStart) {
      return 0;
    }

    const lastDay =
      today > monthEnd ? new Date(year, month, 0).getDate() : today.getDate();

    const holidays = this.holidayJsDays(weeklyHolidays);
    let count = 0;
    for (let day = 1; day <= lastDay; day += 1) {
      const dayOfWeek = new Date(year, month - 1, day).getDay();
      if (!holidays.has(dayOfWeek)) {
        count += 1;
      }
    }
    return count;
  }

  private isFutureDay(year: number, month: number, day: number): boolean {
    const today = this.startOfDay(new Date());
    const target = this.startOfDay(new Date(year, month - 1, day));
    return target > today;
  }

  private toDateKey(date: Date): string {
    const d = new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  /** True when the calendar day is a configured weekly holiday (shown as W). */
  private isWeeklyHoliday(
    year: number,
    month: number,
    day: number,
    weeklyHolidays: WeekDay[],
  ): boolean {
    const dayOfWeek = new Date(year, month - 1, day).getDay();
    return this.holidayJsDays(weeklyHolidays).has(dayOfWeek);
  }

  private weekdayLabel(year: number, month: number, day: number): string {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][
      new Date(year, month - 1, day).getDay()
    ];
  }

  private isPresentLikeStatus(status: AttendenceStatus): boolean {
    return (
      status === AttendenceStatus.PRESENT ||
      status === AttendenceStatus.WORK_FROM_HOME ||
      status === AttendenceStatus.REMOTE
    );
  }

  private isHalfDayRecord(record: Attendence): boolean {
    return (
      record.status === AttendenceStatus.PRESENT &&
      Boolean(record.checkInTime) &&
      !record.checkOutTime
    );
  }

  private parseAttendanceDay(value: string): Date {
    const trimmed = value.trim();
    const dayOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dayOnly) {
      const year = Number(dayOnly[1]);
      const month = Number(dayOnly[2]);
      const day = Number(dayOnly[3]);
      return this.startOfDay(new Date(year, month - 1, day));
    }
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException(`Invalid attendanceDate: ${value}`);
    }
    return this.startOfDay(d);
  }

  private parseTimeOnDate(date: Date, value: string, fieldName: string): Date {
    const trimmed = value.trim();

    const amPm = /^(\d{1,2}):([0-5]\d)\s*([AaPp][Mm])$/.exec(trimmed);
    if (amPm) {
      let hours = Number(amPm[1]);
      const minutes = Number(amPm[2]);
      const meridiem = amPm[3].toUpperCase();
      if (hours < 1 || hours > 12) {
        throw new BadRequestException(`Invalid ${fieldName}: ${value}`);
      }
      if (meridiem === 'AM') {
        hours = hours === 12 ? 0 : hours;
      } else {
        hours = hours === 12 ? 12 : hours + 12;
      }
      const result = new Date(date);
      result.setHours(hours, minutes, 0, 0);
      return result;
    }

    const hhmm = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(trimmed);
    if (hhmm) {
      const result = new Date(date);
      result.setHours(
        Number(hhmm[1]),
        Number(hhmm[2]),
        hhmm[3] ? Number(hhmm[3]) : 0,
        0,
      );
      return result;
    }

    return this.parseRequiredDateTime(trimmed, fieldName);
  }

  private resolveDayCode(
    records: Attendence[],
    weekend: boolean,
    isFuture = false,
  ): AttendanceDayCode {
    if (!records.length) {
      if (isFuture) {
        return weekend ? 'W' : 'NA';
      }
      return weekend ? 'W' : 'A';
    }

    if (records.some((record) => record.status === AttendenceStatus.LEAVE)) {
      return 'L';
    }

    if (records.every((record) => record.status === AttendenceStatus.ABSENT)) {
      return 'A';
    }

    const presentLike = records.filter((record) =>
      this.isPresentLikeStatus(record.status),
    );
    if (presentLike.length) {
      const hasFullPresent = presentLike.some(
        (record) => !this.isHalfDayRecord(record),
      );
      if (hasFullPresent) {
        return 'P';
      }
      return 'HD';
    }

    return weekend ? 'W' : 'A';
  }

  private pickPrimaryAttendanceRecord(
    records: Attendence[],
  ): Attendence | null {
    if (!records.length) {
      return null;
    }

    return [...records].sort(
      (left, right) =>
        (right.checkInTime?.getTime() ?? 0) - (left.checkInTime?.getTime() ?? 0),
    )[0];
  }

  private isAttendanceExcludedUser(user: {
    type?: UserType | string | null;
    role?: { code?: string | null } | null;
  }): boolean {
    const type = String(user.type ?? '')
      .trim()
      .toUpperCase();
    const roleCode = String(user.role?.code ?? '')
      .trim()
      .toUpperCase();
    return type === UserType.ADMIN || roleCode === 'SUPER_ADMIN';
  }

  private roundAttendanceRate(value: number): number {
    return Math.round(value * 10) / 10;
  }

  private mapDayCodeToStatus(code: AttendanceDayCode): AttendanceRecordStatus {
    if (code === 'P' || code === 'HD') {
      return 'present';
    }
    if (code === 'A') {
      return 'absent';
    }
    if (code === 'L') {
      return 'leave';
    }
    if (code === 'W') {
      return 'weekend';
    }
    return 'future';
  }

  private formatTime(date: Date): string {
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }

  private formatWorkingHours(checkIn: Date, checkOut: Date): string {
    const diffMs = checkOut.getTime() - checkIn.getTime();
    const totalMinutes = Math.max(0, Math.floor(diffMs / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${minutes}m`;
  }

  private resolveAttendanceMessage(rate: number): string {
    if (rate >= 90) {
      return 'Excellent attendance! Keep it up.';
    }
    if (rate >= 75) {
      return 'Good attendance. Keep improving.';
    }
    if (rate >= 50) {
      return 'Attendance needs improvement.';
    }
    return 'Poor attendance. Please be more regular.';
  }

  private tryBuildGeofence(
    latitude: string | null | undefined,
    longitude: string | null | undefined,
    maxRadius: string | null | undefined,
    source: AttendanceGeofence['source'],
    sourceId?: string | number | null,
    sourceLabel?: string | null,
  ): AttendanceGeofence | null {
    const lat = latitude?.trim();
    const lng = longitude?.trim();
    const radius = maxRadius?.trim();
    if (!lat || !lng || !radius) {
      return null;
    }

    try {
      return {
        centerLat: parseGeoCoordinate(lat, 'latitude'),
        centerLng: parseGeoCoordinate(lng, 'longitude'),
        radiusKm: parseMaxRadiusKm(radius),
        source,
        sourceId: sourceId ?? null,
        sourceLabel: sourceLabel ?? null,
      };
    } catch {
      return null;
    }
  }

  private assertWithinAnyAttendanceArea(
    checkLat: number,
    checkLng: number,
    geofences: AttendanceGeofence[],
  ): AttendanceGeofence {
    if (!geofences.length) {
      throw new BadRequestException(
        'No check-in geofence configured. Assign a distributor with location or add user locations.',
      );
    }

    for (const geofence of geofences) {
      if (
        isWithinRadiusKm(
          checkLat,
          checkLng,
          geofence.centerLat,
          geofence.centerLng,
          geofence.radiusKm,
        )
      ) {
        return geofence;
      }
    }

    throw new BadRequestException('You are outside the allowed check-in area');
  }

  private async findTodayAttendance(
    tenantDb: DataSource,
    userId: string,
    distributorId: string | null,
    referenceDate: Date = new Date(),
  ): Promise<Attendence | null> {
    const { start, end } = this.getDayRange(referenceDate);

    const qb = tenantDb
      .getRepository(Attendence)
      .createQueryBuilder('a')
      .where('a."userId" = :userId', { userId })
      .andWhere('a."attendenceDate" >= :start', { start })
      .andWhere('a."attendenceDate" < :end', { end });

    if (distributorId) {
      qb.andWhere('a."distributorId" = :distributorId', {
        distributorId,
      });
    } else {
      qb.andWhere('a."distributorId" IS NULL');
    }

    return qb.getOne();
  }

  private async findLatestTodayAttendance(
    tenantDb: DataSource,
    userId: string,
    referenceDate: Date = new Date(),
  ): Promise<Attendence | null> {
    const { start, end } = this.getDayRange(referenceDate);

    return tenantDb
      .getRepository(Attendence)
      .createQueryBuilder('a')
      .where('a."userId" = :userId', { userId })
      .andWhere('a."attendenceDate" >= :start', { start })
      .andWhere('a."attendenceDate" < :end', { end })
      .andWhere('a."checkInTime" IS NOT NULL')
      .orderBy('a."checkInTime"', 'DESC')
      .getOne();
  }

  private async assertDistributor(
    tenantDb: DataSource,
    distributorId: string,
  ): Promise<Pick<Distributor, 'id' | 'name' | 'latitude' | 'longitude' | 'maxRadius'>> {
    const distributor = await tenantDb.getRepository(Distributor).findOne({
      where: { id: distributorId, isDeleted: false },
      select: ['id', 'name', 'latitude', 'longitude', 'maxRadius'],
    });
    if (!distributor) {
      throw new NotFoundException('Distributor not found');
    }
    return distributor;
  }

  private async resolveOwnedAttendance(
    tenantDb: DataSource,
    attendanceId: string,
    userId: string,
  ): Promise<Attendence> {
    const attendance = await tenantDb.getRepository(Attendence).findOne({
      where: { id: attendanceId },
    });
    if (!attendance) {
      throw new NotFoundException('Attendance record not found');
    }
    return attendance;
  }

  async markAttendance(
    tenantDb: DataSource,
    dto: MarkAttendanceDto,
    actor: { userId: string },
  ) {
    const targetUser = await tenantDb.getRepository(User).findOne({
      where: { id: dto.userId, isDeleted: false },
      relations: ['role'],
      select: {
        id: true,
        type: true,
        role: { id: true, code: true },
      },
    });
    if (!targetUser) {
      throw new NotFoundException('User not found');
    }
    if (this.isAttendanceExcludedUser(targetUser)) {
      throw new BadRequestException(
        'Attendance cannot be marked for this user',
      );
    }

    const attendanceDate = this.parseAttendanceDay(dto.attendanceDate);
    const normalizedDistributorId = dto.distributorId?.trim() || null;

    if (normalizedDistributorId) {
      await this.assertDistributor(tenantDb, normalizedDistributorId);
    }

    let checkInTime: Date | null = null;
    let checkOutTime: Date | null = null;
    const status =
      dto.status === MarkAttendanceStatus.LEAVE
        ? AttendenceStatus.LEAVE
        : AttendenceStatus.PRESENT;

    if (dto.status === MarkAttendanceStatus.PRESENT) {
      if (!dto.checkInTime?.trim() || !dto.checkOutTime?.trim()) {
        throw new BadRequestException(
          'checkInTime and checkOutTime are required for PRESENT',
        );
      }
      checkInTime = this.parseTimeOnDate(
        attendanceDate,
        dto.checkInTime,
        'checkInTime',
      );
      checkOutTime = this.parseTimeOnDate(
        attendanceDate,
        dto.checkOutTime,
        'checkOutTime',
      );
      if (checkOutTime.getTime() < checkInTime.getTime()) {
        throw new BadRequestException(
          'Check-out time cannot be before check-in time',
        );
      }
    }

    const repo = tenantDb.getRepository(Attendence);
    const existing = await this.findTodayAttendance(
      tenantDb,
      dto.userId,
      normalizedDistributorId,
      attendanceDate,
    );

    const payload: Partial<Attendence> = {
      userId: dto.userId,
      distributorId: normalizedDistributorId,
      attendenceDate: attendanceDate,
      status,
      checkInTime,
      checkOutTime,
      checkInLocation:
        dto.status === MarkAttendanceStatus.LEAVE
          ? null
          : dto.checkInLocation?.trim() || null,
      checkOutLocation:
        dto.status === MarkAttendanceStatus.LEAVE
          ? null
          : dto.checkOutLocation?.trim() || null,
      checkInLatitude: null,
      checkInLongitude: null,
      checkOutLatitude: null,
      checkOutLongitude: null,
    };

    const attendance = existing
      ? await repo.save(
          Object.assign(existing, {
            ...payload,
            id: existing.id,
          }),
        )
      : await repo.save(repo.create(payload));

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: actor.userId,
      action: 'ATTENDANCE_MARKED',
      description: 'Attendance marked by admin',
      metadata: {
        attendanceId: attendance.id,
        targetUserId: dto.userId,
        status,
        attendanceDate: this.toDateKey(attendanceDate),
        distributorId: normalizedDistributorId,
        updated: Boolean(existing),
      },
    });

    return attendance;
  }

  async checkIn(
    tenantDb: DataSource,
    dto: CheckInAttendanceDto,
    user: { userId: string },
  ) {
    const attendanceUser = await tenantDb.getRepository(User).findOne({
      where: { id: user.userId, isDeleted: false },
      relations: [
        'userLocations',
        'assignedDistributors',
        'assignedDistributors.distributor',
      ],
    });
    if (!attendanceUser) {
      throw new NotFoundException('User not found');
    }

    const normalizedDistributorId = dto.distributorId?.trim() || null;
    const assignedDistributorIds = new Set(
      (attendanceUser.assignedDistributors ?? [])
        .map((row) => row.distributorId)
        .filter((id): id is string => Boolean(id)),
    );

    if (normalizedDistributorId && !assignedDistributorIds.has(normalizedDistributorId)) {
      throw new ForbiddenException(
        'Distributor is not assigned to this user',
      );
    }

    const checkInTime = this.parseRequiredDateTime(
      dto.checkInTime,
      'checkInTime',
    );
    const attendanceDate = this.startOfDay(checkInTime);

    const existingToday = await this.findTodayAttendance(
      tenantDb,
      user.userId,
      normalizedDistributorId,
      attendanceDate,
    );

    if (existingToday) {
      if (!existingToday.checkOutTime) {
        throw new BadRequestException(
          normalizedDistributorId
            ? 'Already checked in for this distributor today. Check out first.'
            : 'Already checked in today. Check out first.',
        );
      }
      throw new BadRequestException(
        normalizedDistributorId
          ? 'Attendance for this distributor is already completed today'
          : 'Attendance is already completed today',
      );
    }

    const geofences: AttendanceGeofence[] = [];

    if (normalizedDistributorId) {
      const distributor = await this.assertDistributor(
        tenantDb,
        normalizedDistributorId,
      );
      const fence = this.tryBuildGeofence(
        distributor.latitude,
        distributor.longitude,
        distributor.maxRadius,
        'distributor',
        distributor.id,
        distributor.name,
      );
      if (fence) {
        geofences.push(fence);
      }
    } else {
      for (const assignment of attendanceUser.assignedDistributors ?? []) {
        const distributor = assignment.distributor;
        if (!distributor || distributor.isDeleted) {
          continue;
        }
        const fence = this.tryBuildGeofence(
          distributor.latitude,
          distributor.longitude,
          distributor.maxRadius,
          'distributor',
          distributor.id,
          distributor.name,
        );
        if (fence) {
          geofences.push(fence);
        }
      }
    }

    for (const location of attendanceUser.userLocations ?? []) {
      const fence = this.tryBuildGeofence(
        location.latitude,
        location.longitude,
        location.maxRadius,
        'user_location',
        location.id,
        location.locationTitle,
      );
      if (fence) {
        geofences.push(fence);
      }
    }

    const matchedGeofence = this.assertWithinAnyAttendanceArea(
      dto.checkInLatitude,
      dto.checkInLongitude,
      geofences,
    );

    const repo = tenantDb.getRepository(Attendence);
    const attendance = await repo.save(
      repo.create({
        userId: user.userId,
        distributorId: normalizedDistributorId,
        attendenceDate: attendanceDate,
        checkInLocation: dto.checkInLocation?.trim() || null,
        checkInTime,
        checkInLatitude: dto.checkInLatitude,
        checkInLongitude: dto.checkInLongitude,
        status: dto.status ?? AttendenceStatus.PRESENT,
      }),
    );

    await tenantDb.getRepository(TrackingLog).save(
      tenantDb.getRepository(TrackingLog).create({
        userId: user.userId,
        attendenceId: attendance.id,
        latitude: dto.checkInLatitude,
        longitude: dto.checkInLongitude,
        logTime: checkInTime,
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_CHECKED_IN',
      description: 'Attendance check-in recorded',
      metadata: {
        attendanceId: attendance.id,
        distributorId: normalizedDistributorId,
        geofenceSource: matchedGeofence.source,
        geofenceSourceId: matchedGeofence.sourceId,
        geofenceSourceLabel: matchedGeofence.sourceLabel,
      },
    });

    return attendance;
  }

  async checkOut(
    tenantDb: DataSource,
    dto: CheckOutAttendanceDto,
    user: { userId: string },
  ) {
    const normalizedDistributorId = dto.distributorId?.trim() || null;
    const checkOutTime = this.parseRequiredDateTime(
      dto.checkOutTime,
      'checkOutTime',
    );
    const attendanceDate = this.startOfDay(checkOutTime);

    const repo = tenantDb.getRepository(Attendence);
    const attendance = normalizedDistributorId
      ? await this.findTodayAttendance(
          tenantDb,
          user.userId,
          normalizedDistributorId,
          attendanceDate,
        )
      : await this.findLatestTodayAttendance(
          tenantDb,
          user.userId,
          attendanceDate,
        );

    if (!attendance) {
      throw new NotFoundException(
        normalizedDistributorId
          ? 'No check-in found for this distributor today'
          : 'No check-in found for today',
      );
    }

    if (!attendance.checkInTime) {
      throw new BadRequestException('Attendance has no check-in time');
    }

    if (checkOutTime.getTime() < attendance.checkInTime.getTime()) {
      throw new BadRequestException(
        'Check-out time cannot be before check-in time',
      );
    }

    attendance.checkOutLocation = dto.checkOutLocation?.trim() || null;
    attendance.checkOutTime = checkOutTime;
    attendance.checkOutLatitude = dto.checkOutLatitude;
    attendance.checkOutLongitude = dto.checkOutLongitude;

    await repo.save(attendance);

    await tenantDb.getRepository(TrackingLog).save(
      tenantDb.getRepository(TrackingLog).create({
        userId: user.userId,
        attendenceId: attendance.id,
        latitude: dto.checkOutLatitude,
        longitude: dto.checkOutLongitude,
        logTime: checkOutTime,
      }),
    );

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_CHECKED_OUT',
      description: 'Attendance check-out recorded',
      metadata: {
        attendanceId: attendance.id,
        distributorId: normalizedDistributorId,
      },
    });

    return this.viewAttendance(tenantDb, attendance.id, user, {
      recordActivityLog: false,
    });
  }

  async listHistory(
    tenantDb: DataSource,
    filters: ListAttendanceDto,
    user: { userId: string },
  ) {
    const page = this.normalizePage(filters.page);
    const limit = this.normalizeLimit(filters.limit);
    const dateFrom = this.parseOptionalDayBoundary(filters.dateFrom);
    const dateTo = this.parseOptionalDayBoundary(filters.dateTo);

    const qb = tenantDb
      .getRepository(Attendence)
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.distributor', 'distributor')
      .where('a."userId" = :userId', { userId: user.userId });

    if (filters.distributorId) {
      qb.andWhere('a."distributorId" = :distributorId', {
        distributorId: filters.distributorId,
      });
    }

    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw new BadRequestException('dateFrom must be before or equal to dateTo');
    }

    if (dateFrom) {
      qb.andWhere('a."attendenceDate" >= :dateFrom', {
        dateFrom: this.startOfDay(dateFrom),
      });
    }
    if (dateTo) {
      qb.andWhere('a."attendenceDate" <= :dateTo', {
        dateTo: this.endOfDay(dateTo),
      });
    }

    const total = await qb.clone().getCount();

    const rows = await qb
      .clone()
      .select([
        'a.id',
        'a.attendenceDate',
        'a.checkInTime',
        'a.checkOutTime',
        'a.checkInLocation',
        'a.checkOutLocation',
        'a.status',
        'a.createdAt',
        'distributor.id',
        'distributor.name',
      ])
      .orderBy('a.attendenceDate', 'DESC')
      .addOrderBy('a.checkInTime', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_LISTED',
      description: 'Attendance history listed',
      metadata: { total, page, limit },
    });

    return {
      result: rows,
      meta: { total, page, limit },
    };
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async autoCheckoutOpenAttendancesCron() {
    if (this.autoCheckoutRunning) {
      return;
    }

    this.autoCheckoutRunning = true;
    try {
      const tenants = await this.tenantRepo.find({
        where: { isActive: true },
        select: { id: true, code: true },
      });

      for (const tenant of tenants) {
        try {
          const tenantDb = await this.tenantConnectionManager.getConnection(tenant.id);
          await this.autoCheckoutOpenAttendances(tenantDb);
        } catch (error) {
          this.logger.error(
            `Attendance auto checkout failed for tenant ${tenant.code}`,
            error instanceof Error ? error.stack : undefined,
          );
        }
      }
    } finally {
      this.autoCheckoutRunning = false;
    }
  }

  async autoCheckoutOpenAttendances(tenantDb: DataSource) {
    const settings = await this.systemSettingService.ensure(tenantDb);
    const autoCheckoutTime = settings.autoCheckoutTime || '18:00';
    const now = new Date();

    const openRecords = await tenantDb.getRepository(Attendence).find({
      where: {
        checkInTime: Not(IsNull()),
        checkOutTime: IsNull(),
      },
    });

    for (const attendance of openRecords) {
      const scheduledAt = this.buildAutoCheckoutAt(
        attendance.attendenceDate,
        autoCheckoutTime,
      );
      if (now.getTime() < scheduledAt.getTime()) {
        continue;
      }

      try {
        await this.applyAutoCheckout(
          tenantDb,
          attendance,
          this.resolveAutoCheckoutTime(attendance, scheduledAt, now),
          autoCheckoutTime,
        );
      } catch (error) {
        this.logger.error(
          `Attendance auto checkout failed for record ${attendance.id}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
  }

  private async applyAutoCheckout(
    tenantDb: DataSource,
    attendance: Attendence,
    checkOutTime: Date,
    autoCheckoutTime: string,
  ) {
    if (attendance.checkOutTime || !attendance.checkInTime) {
      return;
    }

    if (checkOutTime.getTime() < attendance.checkInTime.getTime()) {
      checkOutTime = attendance.checkInTime;
    }

    const lastLog = await tenantDb.getRepository(TrackingLog).findOne({
      where: { attendenceId: attendance.id },
      order: { logTime: 'DESC' },
    });

    const checkOutLatitude =
      lastLog?.latitude ?? attendance.checkInLatitude ?? null;
    const checkOutLongitude =
      lastLog?.longitude ?? attendance.checkInLongitude ?? null;

    attendance.checkOutTime = checkOutTime;
    attendance.checkOutLocation = attendance.checkInLocation ?? null;
    attendance.checkOutLatitude = checkOutLatitude;
    attendance.checkOutLongitude = checkOutLongitude;

    await tenantDb.getRepository(Attendence).save(attendance);

    if (checkOutLatitude != null && checkOutLongitude != null) {
      await tenantDb.getRepository(TrackingLog).save(
        tenantDb.getRepository(TrackingLog).create({
          userId: attendance.userId,
          attendenceId: attendance.id,
          latitude: checkOutLatitude,
          longitude: checkOutLongitude,
          logTime: checkOutTime,
        }),
      );
    }

    await this.activityLogService.recordSystemActivity(tenantDb, 'ATTENDANCE_AUTO_CHECKED_OUT', {
      description: 'Attendance auto checked out',
      metadata: {
        attendanceId: attendance.id,
        userId: attendance.userId,
        autoCheckoutTime,
        checkOutTime: checkOutTime.toISOString(),
      },
    });
  }

  async viewAttendance(
    tenantDb: DataSource,
    id: string,
    user: { userId: string },
    options?: { recordActivityLog?: boolean },
  ) {
    const attendance = await tenantDb.getRepository(Attendence).findOne({
      where: { id },
      relations: ['distributor', 'user'],
    });

    if (!attendance) {
      throw new NotFoundException('Attendance record not found');
    }

    if (attendance.userId !== user.userId) {
      throw new ForbiddenException('Not allowed to view this attendance record');
    }

    if (options?.recordActivityLog !== false) {
      await this.activityLogService.recordActivityLog(tenantDb, {
        actorId: user.userId,
        action: 'ATTENDANCE_VIEWED',
        description: 'Attendance record viewed',
        metadata: { attendanceId: attendance.id },
      });
    }

    return attendance;
  }

  async getTrackingLogs(
    tenantDb: DataSource,
    attendanceId: string,
    user: { userId: string },
  ) {
    await this.resolveOwnedAttendance(tenantDb, attendanceId, user.userId);

    const logs = await tenantDb.getRepository(TrackingLog).find({
      where: { attendenceId: attendanceId },
      order: { createdAt: 'ASC' },
    });

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_TRACKING_LOGS_LISTED',
      description: 'Attendance tracking logs listed',
      metadata: { attendanceId, count: logs.length },
    });

    return logs;
  }

  async addTrackingLog(
    tenantDb: DataSource,
    attendanceId: string,
    dto: CreateTrackingLogDto,
    user: { userId: string },
  ) {
    const attendance = await this.resolveOwnedAttendance(
      tenantDb,
      attendanceId,
      user.userId,
    );

    if (!attendance.checkInTime) {
      throw new BadRequestException('Attendance is not checked in');
    }

    if (attendance.checkOutTime) {
      throw new BadRequestException(
        'Cannot add tracking logs after check-out',
      );
    }

    const repo = tenantDb.getRepository(TrackingLog);
    const logs = await repo.save(
      dto.logs.map((entry) =>
        repo.create({
          userId: user.userId,
          attendenceId: attendanceId,
          latitude: entry.latitude,
          longitude: entry.longitude,
          logTime: this.parseRequiredDateTime(entry.logTime, 'logTime'),
        }),
      ),
    );

    return logs;
  }

  async getAppOverview(
    tenantDb: DataSource,
    filters: AppAttendanceOverviewDto,
    user: { userId: string },
  ) {
    const { year, month } = filters;
    const { start, end, daysInMonth } = this.getMonthDateRange(year, month);
    const settings = await this.systemSettingService.ensure(tenantDb);
    const weeklyHolidays = settings.weeklyHolidays ?? [];
    const working = this.countWorkableDaysInMonth(year, month, weeklyHolidays);

    const attendanceRows = await tenantDb
      .getRepository(Attendence)
      .createQueryBuilder('a')
      .where('a."userId" = :userId', { userId: user.userId })
      .andWhere('a."attendenceDate" >= :start', { start })
      .andWhere('a."attendenceDate" <= :end', { end })
      .getMany();

    const byDate = new Map<string, Attendence[]>();
    for (const row of attendanceRows) {
      const dateKey = this.toDateKey(row.attendenceDate);
      if (!byDate.has(dateKey)) {
        byDate.set(dateKey, []);
      }
      byDate.get(dateKey)!.push(row);
    }

    let present = 0;
    let absent = 0;
    let leave = 0;
    const records: Array<{
      id: string | null;
      date: string;
      day: number;
      weekday: string;
      status: AttendanceRecordStatus;
      checkIn?: string;
      checkOut?: string;
      workingHours?: string;
      location?: string;
    }> = [];

    for (let day = 1; day <= daysInMonth; day += 1) {
      const weekend = this.isWeeklyHoliday(year, month, day, weeklyHolidays);
      const isFuture = this.isFutureDay(year, month, day);
      const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayRecords = byDate.get(dateKey) ?? [];
      const code = this.resolveDayCode(dayRecords, weekend, isFuture);

      if (code === 'NA') {
        continue;
      }

      if (code === 'P' || code === 'HD') {
        present += 1;
      } else if (code === 'A') {
        absent += 1;
      } else if (code === 'L') {
        leave += 1;
      }

      const primaryRecord = this.pickPrimaryAttendanceRecord(dayRecords);
      const status = this.mapDayCodeToStatus(code);
      const record: (typeof records)[number] = {
        id: primaryRecord?.id ?? null,
        date: dateKey,
        day,
        weekday: this.weekdayLabel(year, month, day),
        status,
      };

      if ((code === 'P' || code === 'HD') && primaryRecord?.checkInTime) {
        record.checkIn = this.formatTime(primaryRecord.checkInTime);
        if (primaryRecord.checkOutTime) {
          record.checkOut = this.formatTime(primaryRecord.checkOutTime);
          record.workingHours = this.formatWorkingHours(
            primaryRecord.checkInTime,
            primaryRecord.checkOutTime,
          );
        }
        if (primaryRecord.checkInLocation?.trim()) {
          record.location = primaryRecord.checkInLocation.trim();
        }
      }

      records.push(record);
    }

    records.sort((left, right) => right.day - left.day);

    const attendanceRate =
      working > 0 ? Math.round((present / working) * 100) : 0;

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_APP_OVERVIEW_VIEWED',
      description: 'App attendance overview viewed',
      metadata: { year, month, present, absent, leave, working },
    });

    return {
      filters: { month, year },
      summary: {
        present,
        absent,
        leave,
        working,
        attendanceRate,
        message: this.resolveAttendanceMessage(attendanceRate),
      },
      records,
    };
  }

  async getOverview(
    tenantDb: DataSource,
    filters: AttendanceOverviewDto,
    user: { userId: string },
  ) {
    const { year, month } = filters;
    const { start, end, daysInMonth } = this.getMonthDateRange(year, month);
    const settings = await this.systemSettingService.ensure(tenantDb);
    const weeklyHolidays = settings.weeklyHolidays ?? [];
    const workableDays = this.countWorkableDaysInMonth(
      year,
      month,
      weeklyHolidays,
    );
    const elapsedWorkableDays = this.countElapsedWorkableDaysInMonth(
      year,
      month,
      weeklyHolidays,
    );

    const userQb = tenantDb
      .getRepository(User)
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.designation', 'designation')
      .leftJoin('u.role', 'role')
      .where('u."isDeleted" = false')
      .andWhere('u."isActive" = true')
      .andWhere('u.type != :excludedAdminType', {
        excludedAdminType: UserType.ADMIN,
      })
      .andWhere('(role.code IS NULL OR role.code != :excludedSuperAdminRole)', {
        excludedSuperAdminRole: 'SUPER_ADMIN',
      });

    if (filters.designationId) {
      userQb.andWhere('u."designationId" = :designationId', {
        designationId: filters.designationId,
      });
    }

    if (filters.userType) {
      userQb.andWhere('u.type = :userType', {
        userType: filters.userType as UserType,
      });
    }

    const search = filters.search?.trim();
    if (search) {
      userQb.andWhere('u.name ILIKE :search', { search: `%${search}%` });
    }

    const users = await userQb
      .leftJoinAndSelect('u.userLocations', 'userLocations')
      .select([
        'u.id',
        'u.name',
        'u.type',
        'designation.id',
        'designation.name',
        'designation.slug',
        'userLocations.id',
        'userLocations.locationTitle',
      ])
      .orderBy('u.name', 'ASC')
      .getMany();

    const userIds = users.map((row) => row.id);
    const attendanceByUserAndDate = new Map<string, Map<string, Attendence[]>>();

    if (userIds.length) {
      const attendanceRows = await tenantDb
        .getRepository(Attendence)
        .createQueryBuilder('a')
        .where('a."userId" IN (:...userIds)', { userIds })
        .andWhere('a."attendenceDate" >= :start', { start })
        .andWhere('a."attendenceDate" <= :end', { end })
        .getMany();

      for (const row of attendanceRows) {
        const dateKey = this.toDateKey(row.attendenceDate);
        if (!attendanceByUserAndDate.has(row.userId)) {
          attendanceByUserAndDate.set(row.userId, new Map());
        }
        const byDate = attendanceByUserAndDate.get(row.userId)!;
        if (!byDate.has(dateKey)) {
          byDate.set(dateKey, []);
        }
        byDate.get(dateKey)!.push(row);
      }
    }

    let presentDays = 0;
    let absentDays = 0;
    let halfDays = 0;

    const employees = users.map((employee) => {
      const byDate = attendanceByUserAndDate.get(employee.id) ?? new Map();
      let employeePresent = 0;
      let employeeAbsent = 0;
      let employeeHalfDays = 0;
      let employeeLeave = 0;

      const days = Array.from({ length: daysInMonth }, (_, index) => {
        const day = index + 1;
        const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const weekend = this.isWeeklyHoliday(year, month, day, weeklyHolidays);
        const isFuture = this.isFutureDay(year, month, day);
        const dayRecords = byDate.get(dateKey) ?? [];
        const primaryRecord = this.pickPrimaryAttendanceRecord(dayRecords);
        const code = this.resolveDayCode(dayRecords, weekend, isFuture);

        if (code === 'P') {
          presentDays += 1;
          employeePresent += 1;
        } else if (code === 'A') {
          absentDays += 1;
          employeeAbsent += 1;
        } else if (code === 'HD') {
          halfDays += 1;
          employeeHalfDays += 1;
        } else if (code === 'L') {
          employeeLeave += 1;
        }

        return {
          id: primaryRecord?.id ?? null,
          day,
          weekday: this.weekdayLabel(year, month, day),
          code,
        };
      });

      return {
        id: employee.id,
        name: employee.name,
        zone: employee.userLocations?.[0]?.locationTitle ?? null,
        userType: employee.type,
        designation: employee.designation
          ? {
              id: employee.designation.id,
              name: employee.designation.name,
              slug: employee.designation.slug,
            }
          : null,
        days,
        summary: {
          present: employeePresent,
          absent: employeeAbsent,
          halfDays: employeeHalfDays,
          leave: employeeLeave,
        },
      };
    });

    const totalUsers = users.length;
    const expectedWorkSlots = totalUsers * elapsedWorkableDays;
    const attendanceRate =
      expectedWorkSlots > 0
        ? this.roundAttendanceRate((presentDays / expectedWorkSlots) * 100)
        : 0;

    await this.activityLogService.recordActivityLog(tenantDb, {
      actorId: user.userId,
      action: 'ATTENDANCE_OVERVIEW_VIEWED',
      description: 'Attendance overview viewed',
      metadata: {
        year,
        month,
        designationId: filters.designationId ?? null,
        userType: filters.userType ?? null,
        totalUsers,
      },
    });

    return {
      filters: {
        year,
        month,
        designationId: filters.designationId ?? null,
        userType: filters.userType ?? null,
        search: search ?? null,
      },
      summary: {
        totalUsers,
        presentDays,
        absentDays,
        halfDays,
        attendanceRate,
      },
      meta: {
        daysInMonth,
        workableDays,
        weeklyHolidays,
      },
      employees,
    };
  }
}
