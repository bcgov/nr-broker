import { Injectable } from '@nestjs/common';

import { digestPolicyInput } from './policy-digest.util';
import { PolicyAuditHashResultDto } from './dto/policy-decision-input-verify.dto';

/**
 * Computes the audit hash for a policy input.
 *
 * The audit log records a digest of each evaluation input rather than the input
 * itself, so an administrator can confirm what a decision was made about without
 * the log revealing it. This service computes the digest for a candidate input,
 * so an administrator can compare it against the recorded digest in the audit
 * log.
 */
@Injectable()
export class PolicyInputVerifyService {
  /**
   * Computes the audit hash for a policy input.
   *
   * @param input The policy input
   * @returns The computed audit hash, in the form `algorithm:hex`
   */
  auditHash(input: unknown): PolicyAuditHashResultDto {
    return {
      digest: digestPolicyInput(input),
    };
  }
}
