import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { PolicyInputVerifyService } from './policy-input-verify.service';
import { digestPolicyInput, digestPolicyResult } from './policy-digest.util';

describe('PolicyInputVerifyService', () => {
  it('computes the audit hash for a policy input', () => {
    const service = new PolicyInputVerifyService();
    const input = { update: { type: 'manual' } };
    const result = service.auditHash({ input });

    expect(result.digest).toMatch(/^hmac-sha256:[0-9a-f]{64}$/);
    expect(result.digest).toBe(digestPolicyInput(input));
  });

  it('computes the same hash for inputs with the same content', () => {
    const service = new PolicyInputVerifyService();
    const input1 = { a: 1, b: 2 };
    const input2 = { b: 2, a: 1 };

    expect(service.auditHash({ input: input1 }).digest).toBe(
      service.auditHash({ input: input2 }).digest,
    );
  });

  it('computes different hashes for different inputs', () => {
    const service = new PolicyInputVerifyService();
    const input1 = { type: 'manual' };
    const input2 = { type: 'catalog' };

    expect(service.auditHash({ input: input1 }).digest).not.toBe(
      service.auditHash({ input: input2 }).digest,
    );
  });

  it('computes the audit hash for a policy result', () => {
    const service = new PolicyInputVerifyService();
    const result = [{ result: true }];

    expect(service.auditHash({ result }).digest).toBe(
      digestPolicyResult(result),
    );
  });

  it('rejects a request with neither or both values', () => {
    const service = new PolicyInputVerifyService();

    expect(() => service.auditHash({})).toThrow(BadRequestException);
    expect(() =>
      service.auditHash({ input: { a: 1 }, result: true }),
    ).toThrow(BadRequestException);
  });
});
