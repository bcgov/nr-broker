import { ApiProperty } from '@nestjs/swagger';
import { IsDefined } from 'class-validator';

/**
 * The request to compute the audit hash for a policy input.
 */
export class PolicyAuditHashDto {
  /**
   * The candidate policy input to compute the audit hash for.
   */
  @ApiProperty({
    description: 'The candidate policy input to compute the audit hash for',
  })
  @IsDefined()
  input: unknown;
}

/**
 * The computed audit hash for a policy input.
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
