import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '../../common/decorators/public.decorator.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

const raw = 'synthetic.valid.refresh.token';
const hash = createHash('sha256').update(raw).digest('hex');

function fixture(status = 'ACTIVE') {
  let claimed = false;
  const updateMany = vi.fn(async () => {
    if (claimed) return { count: 0 };
    claimed = true;
    return { count: 1 };
  });
  const create = vi.fn(async () => ({}));
  const refreshSession = {
    updateMany,
    create,
    findUnique: vi.fn(async () => ({
      id: 'old-session',
      userId: 'test-user',
      user: { id: 'test-user', roles: ['PATIENT'], status },
      expiresAt: new Date(Date.now() + 60 * 1000),
      revokedAt: null,
      tokenHash: hash,
    })),
  };
  const database = {
    refreshSession,
    $transaction: vi.fn(async (fn: (tx: { refreshSession: typeof refreshSession }) => Promise<void>) =>
      fn({ refreshSession }),
    ),
  };
  const jwt = {
    verifyAsync: vi.fn(async () => ({ sub: 'test-user', jti: 'old-session', type: 'refresh' })),
    signAsync: vi.fn(async () => 'synthetic-new-token'),
  };
  const auth = new AuthService(
    ...([database, {}, jwt, { getOrThrow: () => 'test-secret' }, {}, {}] as unknown as ConstructorParameters<
      typeof AuthService
    >),
  );
  return { auth, refreshSession, jwt };
}

describe('refresh token rotation', () => {
  it('allows just one replacement for simultaneous refresh requests', async () => {
    const { auth, refreshSession } = fixture();
    const results = await Promise.allSettled([auth.refresh(raw), auth.refresh(raw)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(refreshSession.create).toHaveBeenCalledOnce();
    expect(refreshSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'test-user',
          tokenHash: hash,
          revokedAt: null,
          user: { status: { notIn: ['SUSPENDED', 'DELETION_PENDING'] }, emailVerifiedAt: { not: null } },
        }),
      }),
    );
  });

  it('does not renew suspended accounts or accept the wrong token type', async () => {
    const suspended = fixture('SUSPENDED');
    await expect(suspended.auth.refresh(raw)).rejects.toThrow('Invalid refresh token');
    expect(suspended.refreshSession.create).not.toHaveBeenCalled();
    const wrongType = fixture();
    wrongType.jwt.verifyAsync.mockResolvedValueOnce({ sub: 'test-user', jti: 'old-session', type: 'access' });
    await expect(wrongType.auth.refresh(raw)).rejects.toThrow('Invalid refresh token');
    expect(wrongType.refreshSession.findUnique).not.toHaveBeenCalled();
  });

  it('lets the cookie holder revoke only the matching refresh session without an access token', async () => {
    const { auth, refreshSession } = fixture();
    expect(new Reflector().get(IS_PUBLIC, AuthController.prototype.logout)).toBe(true);
    await auth.logout(raw);
    expect(refreshSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'old-session', userId: 'test-user', tokenHash: hash, revokedAt: null },
      }),
    );
  });
});
