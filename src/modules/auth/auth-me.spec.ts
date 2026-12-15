import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { EncryptionService } from '../../infrastructure/encryption/encryption.service.js';
import { AuthService } from './auth.service.js';

const encryption = new EncryptionService(
  new ConfigService({ FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }),
);
function testAuth(encryptedFirstName: string) {
  const findUniqueOrThrow = vi.fn().mockResolvedValue({
    id: 'self-test-user',
    alias: 'SyntheticAlias',
    patient: {
      onboardingStage: 'COMPLETE',
      onboardingCompletedAt: new Date('2026-12-15T00:00:00Z'),
      preferredDisplayNameCiphertext: encryption.encrypt('Preferred test name'),
      encryptedFirstName,
    },
  });
  const args = [
    { user: { findUniqueOrThrow } },
    encryption,
    {},
    {},
    {},
    {},
  ] as unknown as ConstructorParameters<typeof AuthService>;
  return { auth: new AuthService(...args), findUniqueOrThrow };
}

describe('self profile patient greeting', () => {
  it('returns the decrypted first name only in the authenticated self response', async () => {
    const { auth, findUniqueOrThrow } = testAuth(encryption.encrypt('  Ada  '));
    const profile = await auth.me('self-test-user');
    expect(findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'self-test-user' },
        select: expect.objectContaining({
          patient: { select: expect.objectContaining({ encryptedFirstName: true }) },
        }),
      }),
    );
    expect(profile.patient).toEqual({
      firstName: 'Ada',
      displayName: 'Preferred test name',
      onboardingStage: 'COMPLETE',
      onboardingCompletedAt: new Date('2026-12-15T00:00:00Z'),
    });
    expect(profile.alias).toBe('SyntheticAlias');
    expect(JSON.stringify(profile)).not.toContain('encryptedFirstName');
  });

  it.each(['', 'malformed older value', encryption.encrypt('   ')])(
    'keeps self profile available for unavailable first names',
    async (encrypted) => {
      const { auth } = testAuth(encrypted);
      expect((await auth.me('self-test-user')).patient?.firstName).toBeNull();
    },
  );
});
