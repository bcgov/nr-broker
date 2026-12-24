import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POLICY_DIGEST_ALGORITHM } from './policy-digest.util';

const SALT_ENV = 'OPA_AUDIT_INPUT_SALT';

describe('policy input digest', () => {
  const originalSalt = process.env[SALT_ENV];

  beforeEach(() => {
    process.env[SALT_ENV] = 'test-salt';
    vi.resetModules();
  });

  afterEach(() => {
    if (originalSalt === undefined) {
      delete process.env[SALT_ENV];
    } else {
      process.env[SALT_ENV] = originalSalt;
    }
  });

  it('digests an input as algorithm:hex', async () => {
    const { digestPolicyInput: digest } = await import('./policy-digest.util');
    const value = digest({ type: 'manual' });
    expect(value).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(value.startsWith(`${POLICY_DIGEST_ALGORITHM}:`)).toBe(true);
  });

  it('digests the same input the same way regardless of key order', async () => {
    const { digestPolicyInput: digest } = await import('./policy-digest.util');
    expect(digest({ a: 1, b: 2 })).toBe(digest({ b: 2, a: 1 }));
  });

  it('digests a different input differently', async () => {
    const { digestPolicyInput: digest } = await import('./policy-digest.util');
    expect(digest({ type: 'manual' })).not.toBe(digest({ type: 'catalog' }));
  });

  it('matches a candidate input against its digest', async () => {
    const {
      digestPolicyInput: digest,
      matchesPolicyInputDigest: matches,
    } = await import('./policy-digest.util');
    const input = { update: { type: 'manual' } };
    expect(matches(input, digest(input))).toBe(true);
    expect(matches({ update: { type: 'catalog' } }, digest(input))).toBe(false);
  });

  it('does not match a digest produced with a different algorithm', async () => {
    const {
      digestPolicyInput: digest,
      matchesPolicyInputDigest: matches,
    } = await import('./policy-digest.util');
    const input = { type: 'manual' };
    expect(matches(input, `sha256:${digest(input).slice('hmac-sha256:'.length)}`)).toBe(false);
  });

  it('produces a different digest when the salt changes', async () => {
    const { digestPolicyInput: digest } = await import('./policy-digest.util');
    const input = { type: 'manual' };
    const withSalt = digest(input);
    process.env[SALT_ENV] = 'other-salt';
    vi.resetModules();
    const reloaded = await import('./policy-digest.util');
    expect(reloaded.digestPolicyInput(input)).not.toBe(withSalt);
  });
});
