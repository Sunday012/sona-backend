import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AccessTokenGuard } from '../../common/guards/access-token.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { DatabaseService } from '../../infrastructure/database/database.service.js';
import { EncryptionService } from '../../infrastructure/encryption/encryption.service.js';
import { latestAdultBirthDate, parsePatientOnboarding } from './patient-onboarding.js';
import { PatientsController } from './patients.controller.js';

const fakeKey = Buffer.alloc(32, 7).toString('base64');
const encryption = new EncryptionService(new ConfigService({ FIELD_ENCRYPTION_KEY: fakeKey }));
const jwt = new JwtService({ secret: 'synthetic-test-signing-key' });
const patientToken = (sub: string, role = 'PATIENT') => jwt.sign({ sub, roles: [role], type: 'access' });

const sample = {
  ageRange: '18–24',
  supportGoals: ['Anxiety', 'Stress', 'Anxiety'],
  preferences: {
    countryCode: 'NG',
    gender: 'Prefer not to say',
    languages: ['English', 'Igbo'],
    sessionFormat: 'Audio calls',
    availability: ['Morning'],
    concernDuration: 'A few weeks',
  },
  story: 'Synthetic note for the onboarding test.',
};
const profileRows = new Map<string, { onboardingIntakeCiphertext?: string; onboardingCompletedAt?: Date }>();
const verifiedIds = new Set(['patient-a', 'patient-b']);
const patient = {
  updateMany: vi.fn(
    async ({ where, data }: { where: { userId: string }; data: Parameters<typeof profileRows.set>[1] }) => {
      if (!verifiedIds.has(where.userId)) return { count: 0 };
      profileRows.set(where.userId, data);
      return { count: 1 };
    },
  ),
  findFirst: vi.fn(async ({ where }: { where: { userId: string } }) =>
    verifiedIds.has(where.userId) ? (profileRows.get(where.userId) ?? {}) : null,
  ),
};
let app: NestFastifyApplication;

beforeAll(async () => {
  // Vitest's TS transform does not emit the constructor's dependency metadata.
  Reflect.defineMetadata('design:paramtypes', [DatabaseService, EncryptionService], PatientsController);
  @Module({
    controllers: [PatientsController],
    providers: [
      { provide: DatabaseService, useValue: { patient } },
      { provide: EncryptionService, useValue: encryption },
    ],
  })
  class TestModule {}
  app = await NestFactory.create<NestFastifyApplication>(TestModule, new FastifyAdapter(), { logger: false });
  const reflector = new Reflector();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalGuards(new AccessTokenGuard(reflector, jwt), new RolesGuard(reflector));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app?.close();
});

const url = '/api/v1/patients/me/onboarding';
function read(token?: string) {
  return app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });
}
function save(token: string, payload: object) {
  return app.inject({ method: 'PUT', url, headers: { authorization: `Bearer ${token}` }, payload });
}

describe('patient onboarding', () => {
  it('rejects guests, provider accounts and ineligible patient accounts', async () => {
    expect((await read()).statusCode).toBe(401);
    expect((await save(patientToken('provider', 'THERAPIST'), sample)).statusCode).toBe(403);
    expect((await save(patientToken('unverified'), sample)).statusCode).toBe(403);
    expect((await read(patientToken('unverified'))).statusCode).toBe(403);
  });

  it('saves encrypted answers under the authenticated subject and returns them privately', async () => {
    const token = patientToken('patient-a');
    const saved = await save(token, sample);
    expect(saved.statusCode).toBe(204);
    expect(saved.payload).toBe('');
    const stored = profileRows.get('patient-a')!;
    expect(stored.onboardingIntakeCiphertext).toMatch(/^aesgcm:/);
    expect(stored.onboardingIntakeCiphertext).not.toContain(sample.story);
    expect(patient.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          userId: 'patient-a',
          user: {
            roles: { has: 'PATIENT' },
            status: 'ACTIVE',
            emailVerifiedAt: { not: null },
            dateOfBirth: { lte: expect.any(Date) },
          },
        },
        data: expect.objectContaining({ onboardingStage: 'COMPLETE', communicationPreference: 'AUDIO' }),
      }),
    );
    const result = await read(token);
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.json().answers).toEqual({ ...sample, supportGoals: ['Anxiety', 'Stress'] });
    expect((await read(patientToken('patient-b'))).json().answers).toBeNull();
  });

  it('rejects malformed sensitive input and identity overrides without echoing them', async () => {
    const token = patientToken('patient-a');
    const overlongStory = 'private'.repeat(500);
    for (const bad of [
      { ...sample, userId: 'patient-b' },
      { ...sample, ageRange: 'Under 18' },
      { ...sample, story: overlongStory },
      { ...sample, preferences: { ...sample.preferences, email: 'test@example.com' } },
    ]) {
      const result = await save(token, bad);
      expect(result.statusCode).toBe(400);
      expect(result.json().message).toBe('Invalid onboarding answers');
      expect(result.payload).not.toContain('test@example.com');
      expect(result.payload).not.toContain(overlongStory);
    }
  });

  it('replaces the intake and clears an omitted story without fabricating a session format', async () => {
    const token = patientToken('patient-a');
    expect((await save(token, sample)).statusCode).toBe(204);
    const { story: _story, ...rest } = sample;
    expect((await save(token, { ...rest, preferences: { sessionFormat: 'No preference' } })).statusCode).toBe(
      204,
    );
    expect((await read(token)).json().answers).not.toHaveProperty('story');
    expect(patient.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ communicationPreference: null }) }),
    );
  });

  it('allows skipped answers and applies a strict adult birthday cutoff', () => {
    expect(
      parsePatientOnboarding({ ageRange: '55+', supportGoals: [], preferences: {}, story: '  ' }).story,
    ).toBeUndefined();
    expect(latestAdultBirthDate(new Date('2028-02-29T10:00:00Z')).toISOString()).toBe(
      '2010-02-28T23:59:59.999Z',
    );
  });
});
