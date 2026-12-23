import { PolicyDecisionReason } from './dto/policy-decision.dto';

/**
 * Raised when a policy evaluation could not produce a usable result. It
 * carries the unique identifier of the recorded decision, so the caller can
 * surface the identifier to the user and an administrator can look the
 * decision up in the audit log.
 */
export class PolicyDecisionException extends Error {
  constructor(
    /** The unique identifier of the recorded decision (`event.id`). */
    readonly decisionId: string,
    /** Why the decision did not produce a usable result. */
    readonly reason: PolicyDecisionReason,
    /** The policy entrypoint that was evaluated. */
    readonly entrypoint: string,
  ) {
    super(
      reason === 'no_policy_loaded'
        ? 'No policy is loaded, so the request could not be evaluated. Ask an administrator to configure the policy source.'
        : 'The policy evaluation did not complete. Ask an administrator to look up the decision in the audit log.',
    );
  }
}

/**
 * Raised when no policy is loaded, so the evaluation was skipped.
 */
export class PolicyNotLoadedException extends PolicyDecisionException {
  constructor(decisionId: string, entrypoint: string) {
    super(decisionId, 'no_policy_loaded', entrypoint);
  }
}
