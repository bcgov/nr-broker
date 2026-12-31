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
 * The details of a policy decision that do not depend on whether the input may
 * be recorded.
 */
export interface PolicyDecisionAuditBase {
  /** The unique identifier of the decision. Recorded as `event.id`. */
  id: string;
  /**
   * When true, the input is never recorded, even when it would fit. Recorded
   * on the decision so a reader can tell why `input` is missing when only its
   * digest is present.
   */
  secure?: boolean;
  /** The identifier of the policy that made the decision. */
  revision: string;
  /** Where the policy was loaded from. */
  source: string;
  /**
   * How long the evaluation took. Recorded as `event.duration` (rounded to
   * milliseconds) and `event.duration_ns`.
   */
  duration: Temporal.Duration;

  entrypoint: string;
  /** When the evaluation began. Recorded as `event.start`. */
  start: Temporal.Instant;
  /** When the evaluation ended. Recorded as `event.end`. */
  end: Temporal.Instant;
  /** Why the decision did not produce a usable result. */
  reason?: PolicyDecisionReason;
  /** The result the policy returned, when it was small enough to record. */
  result?: unknown;
  /** A digest of the result, when the result was too large to record. */
  resultDigest?: string;
  /** The algorithm the `resultDigest` was produced with. */
  resultDigestAlgorithm?: string;
  /**
   * The digest of the input. Recorded for every decision that has an input, so
   * a secure decision still carries a verifiable fingerprint of what was asked.
   */
  inputDigest?: string;
  /** The algorithm the `inputDigest` was produced with. */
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

/**
 * A decision whose input may be recorded when small enough to record.
 */
export interface OpenPolicyDecisionAuditDetails extends PolicyDecisionAuditBase {
  secure?: false;
  /** The evaluation input, when it was small enough to record. */
  input?: unknown;
}

/**
 * A decision whose input is never recorded, even when it would fit. The input
 * must not be supplied; supply `inputDigest` to keep a fingerprint of it.
 */
export interface SecurePolicyDecisionAuditDetails extends PolicyDecisionAuditBase {
  secure: true;
  input?: never;
}

/**
 * The details of a single policy decision, as passed to the audit service.
 * Discriminated by `secure`: a secure decision can never carry its input.
 */
export type PolicyDecisionAuditDetails =
  OpenPolicyDecisionAuditDetails | SecurePolicyDecisionAuditDetails;
