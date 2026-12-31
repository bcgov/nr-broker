import { BadRequestException, Injectable } from '@nestjs/common';

import { digestPolicyInput, digestPolicyResult } from './policy-digest.util';
import { PolicyAuditHashDto, PolicyAuditHashResultDto } from './dto/policy-decision-input-verify.dto';

/**
 * Computes the audit hash for a policy input or result.
 *
 * The audit log records a digest of each evaluation input and of oversized
 * results rather than the values themselves, so an administrator can confirm
 * what a decision was made about without the log revealing them. This service
 * computes the digest for a candidate value, so an administrator can compare
 * it against the recorded digest in the audit log.
 */
@Injectable()
export class PolicyInputVerifyService {
  /**
   * Computes the audit hash for a candidate input or result. Exactly one of
   * `input` or `result` must be supplied; the input is digested as canonical
   * JSON, while the result is digested as plain JSON, matching how the audit
   * log records each.
   *
   * @param body The candidate input or result
   * @returns The computed audit hash, in the form `algorithm:hex`
   */
  auditHash(body: PolicyAuditHashDto): PolicyAuditHashResultDto {
    const hasInput = body.input !== undefined;
    const hasResult = body.result !== undefined;
    if (hasInput === hasResult) {
      throw new BadRequestException(
        'Supply exactly one of input or result to compute the audit hash for.',
      );
    }
    return {
      digest: hasInput
        ? digestPolicyInput(body.input)
        : digestPolicyResult(body.result),
    };
  }
}
