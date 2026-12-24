import { ApiProperty } from '@nestjs/swagger';

/**
 * The request to compute the audit hash for a policy input or result. Exactly
 * one of `input` or `result` must be supplied: the input is digested as
 * canonical JSON, while the result is digested as plain JSON, matching how the
 * audit log records each.
 */
export class PolicyAuditHashDto {
  /**
   * The candidate policy input to compute the audit hash for.
   */
  @ApiProperty({
    description: 'The candidate policy input to compute the audit hash for',
    required: false,
  })
  input?: unknown;

  /**
   * The candidate policy result to compute the audit hash for.
   */
  @ApiProperty({
    description: 'The candidate policy result to compute the audit hash for',
    required: false,
  })
  result?: unknown;
}

/**
 * The computed audit hash for a policy input or result.
 */
export class PolicyAuditHashResultDto {
  /**
   * The computed audit hash, in the form `algorithm:hex`.
   */
  @ApiProperty({
    description: 'The computed audit hash, in the form algorithm:hex',
    example: 'hmac-sha256:0123abcd',
  })
  digest: string;
}
