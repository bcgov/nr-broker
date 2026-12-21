import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * The outcome of a policy evaluation. `skipped` means the evaluation never ran,
 * because no policy was loaded.
 */
export type PolicyDecisionOutcome = 'success' | 'failure' | 'skipped';

/**
 * Why a policy decision did not produce a usable result. Recorded alongside a
 * failure or a skipped decision so failure modes can be aggregated in the audit
 * log rather than read out of free-form error text.
 */
export type PolicyDecisionReason =
  /** No policy was loaded when the evaluation was requested. */
  | 'no_policy_loaded'
  /** The policy returned no result for the entrypoint. */
  | 'no_result'
  /** The policy evaluator reported an evaluation error. */
  | 'evaluation_error'
  /** The evaluator threw. */
  | 'evaluation_exception';

/**
 * The audit record of a single policy decision. This is the shape of the
 * `policy` object at the root of the audit document. The decision identity is
 * recorded on the event itself (`event.id`), so it is not repeated here.
 */
export class PolicyDecisionDto {
  /**
   * The policy entrypoint that was evaluated.
   */
  @ApiProperty({ description: 'The policy entrypoint that was evaluated' })
  entrypoint: string;

  /**
   * Why the decision did not produce a usable result, when it did not.
   */
  @ApiPropertyOptional({
    description: 'Why the decision did not produce a usable result',
    enum: [
      'no_policy_loaded',
      'no_result',
      'evaluation_error',
      'evaluation_exception',
    ],
  })
  reason?: PolicyDecisionReason;

  /**
   * The identifier of the policy that made the decision, so a decision can be
   * tied to the bundle that produced it.
   */
  @ApiProperty({ description: 'Identifier of the policy that decided' })
  revision: string;

  /**
   * Where the policy was loaded from.
   */
  @ApiProperty({ description: 'Where the policy was loaded from' })
  source: string;

  /**
   * The result the policy returned, when it was small enough to record.
   */
  @ApiPropertyOptional({
    description: 'The result the policy returned, when small enough to record',
  })
  result?: unknown;

  /**
   * A digest of the recorded result, when the result was too large to record.
   */
  @ApiPropertyOptional({
    description: 'Digest of the result when it was too large to record',
  })
  resultDigest?: string;

  /**
   * The evaluation input, when it was small enough to record. When the input
   * was not recorded, an administrator can compute the digest of a candidate
   * input with `POST /v1/policy/audit-hash` and compare it against the
   * recorded digest. The digest is always recorded alongside the input, when
   * there is one.
   */
  @ApiPropertyOptional({
    description: 'The evaluation input, when small enough to record',
  })
  input?: unknown;

  /**
   * The salted digest of the evaluation input. Always recorded when the
   * decision has an input, so the input can be verified even when it was too
   * large to record.
   */
  @ApiPropertyOptional({
    description: 'Salted digest of the input, always recorded when there is one',
  })
  inputDigest?: string;

  /**
   * The algorithm the input digest was produced with.
   */
  @ApiPropertyOptional({
    description: 'The algorithm the input digest was produced with',
  })
  inputDigestAlgorithm?: string;
}

/**
 * The details of a single policy decision, as passed to the audit service.
 */
export interface PolicyDecisionAuditDetails {
  /** The identifier of the policy that made the decision. */
  revision?: string;
  /** Where the policy was loaded from. */
  source?: string;
  /** How long the evaluation took, in milliseconds. Recorded as `event.duration`. */
  durationMs?: number;
  /** Why the decision did not produce a usable result. */
  reason?: PolicyDecisionReason;
  /** The evaluation input, recorded when small enough to record. */
  input?: unknown;
  /** When true, the input is never recorded, even when it would fit. */
  secure?: boolean;
  /**
   * A precomputed digest of the input. Recorded in place of the input, so a
   * secure decision still carries a verifiable fingerprint of what was asked.
   * When supplied, it is copied to the emitted policy object as is.
   */
  inputDigest?: string;
  /** The algorithm the precomputed `inputDigest` was produced with. */
  inputDigestAlgorithm?: string;
  /** The intention or action the decision belongs to, for tracing. */
  trace?: {
    /** The intention transaction identifier, when the decision belongs to one. */
    transactionId?: string;
    /** The action trace identifier, when the decision belongs to an action. */
    traceId?: string;
  };
  /** The initiating http request, for the audit source fields. */
  request?: any;
  /** The token claims of the caller, for the audit auth fields. */
  jwt?: any;
}
