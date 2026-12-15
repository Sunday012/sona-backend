import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  InternalServerErrorException,
  Patch,
  Put,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AccountStatus, OnboardingStage, UserRole } from '../../../prisma/generated/client/client.js';
import { Audited } from '../../common/decorators/audit.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { AuthenticatedRequest } from '../../common/security/request-user.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { EncryptionService } from '../../infrastructure/encryption/encryption.service.js';
import {
  latestAdultBirthDate,
  parsePatientOnboarding,
  patientOnboarding,
  preferredCommunication,
} from './patient-onboarding.js';
import { UpdatePatientProfileDto } from './patients.dto.js';

@ApiTags('patients')
@ApiBearerAuth()
@Controller('patients')
@Roles(UserRole.PATIENT)
export class PatientsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly encryption: EncryptionService,
  ) {}
  @Put('me/onboarding')
  @HttpCode(204)
  @Audited({ action: 'patient.onboarding.save', resourceType: 'patient', phi: true })
  async putOnboarding(@Req() request: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    const input = parsePatientOnboarding(body);
    const now = new Date();
    const result = await this.database.patient.updateMany({
      where: this.onboardingOwner(request, now),
      data: {
        ageRange: input.ageRange,
        supportGoals: input.supportGoals,
        communicationPreference: preferredCommunication(input.preferences.sessionFormat),
        onboardingIntakeCiphertext: this.encryption.encrypt(JSON.stringify(input)),
        onboardingStage: OnboardingStage.COMPLETE,
        onboardingCompletedAt: now,
      },
    });
    if (result.count !== 1) throw new ForbiddenException('An eligible verified patient account is required');
  }

  @Get('me/onboarding')
  @Header('Cache-Control', 'no-store')
  @Audited({ action: 'patient.onboarding.read', resourceType: 'patient', phi: true })
  async getOnboarding(@Req() request: AuthenticatedRequest) {
    const patient = await this.database.patient.findFirst({
      where: this.onboardingOwner(request),
      select: { onboardingIntakeCiphertext: true, onboardingCompletedAt: true },
    });
    if (!patient) throw new ForbiddenException('An eligible verified patient account is required');
    if (!patient.onboardingIntakeCiphertext)
      return { answers: null, completedAt: patient.onboardingCompletedAt };
    try {
      const answers = patientOnboarding.parse(
        JSON.parse(this.encryption.decrypt(patient.onboardingIntakeCiphertext)),
      );
      return { answers, completedAt: patient.onboardingCompletedAt };
    } catch {
      // Do not propagate decryption/parser diagnostics for sensitive intake data.
      throw new InternalServerErrorException('Unable to read onboarding answers');
    }
  }

  private onboardingOwner(request: AuthenticatedRequest, now = new Date()) {
    return {
      userId: request.user!.sub,
      user: {
        roles: { has: UserRole.PATIENT },
        status: AccountStatus.ACTIVE,
        emailVerifiedAt: { not: null },
        dateOfBirth: { lte: latestAdultBirthDate(now) },
      },
    };
  }

  @Get('me')
  @Audited({ action: 'patient.read', resourceType: 'patient', phi: true })
  findMe(@Req() request: AuthenticatedRequest) {
    return this.database.patient.findUnique({
      where: { userId: request.user!.sub },
      select: {
        id: true,
        medicalRecordNumber: true,
        ageRange: true,
        communicationPreference: true,
        supportGoals: true,
        emailNotifications: true,
        pushNotifications: true,
        onboardingStage: true,
        onboardingCompletedAt: true,
        createdAt: true,
      },
    });
  }

  @Patch('me')
  @Audited({ action: 'patient.update', resourceType: 'patient', phi: true })
  updateMe(@Req() request: AuthenticatedRequest, @Body() input: UpdatePatientProfileDto) {
    const { preferredDisplayName, completeOnboarding, ...profile } = input;
    return this.database.patient.update({
      where: { userId: request.user!.sub },
      data: {
        ...profile,
        preferredDisplayNameCiphertext: preferredDisplayName
          ? this.encryption.encrypt(preferredDisplayName)
          : undefined,
        onboardingStage: completeOnboarding ? OnboardingStage.COMPLETE : OnboardingStage.PREFERENCES,
        onboardingCompletedAt: completeOnboarding ? new Date() : undefined,
      },
      select: {
        id: true,
        ageRange: true,
        communicationPreference: true,
        supportGoals: true,
        emailNotifications: true,
        pushNotifications: true,
        onboardingStage: true,
        onboardingCompletedAt: true,
      },
    });
  }
}
