import { ProvenanceType } from '../persistence/dto/provenance.dto';

/**
 * A provenance record as it appears in the graph update provenance policy
 * input. Mirrors the `#/definitions/provenance` schema in
 * `opa/policies/graph/provenance.rego`.
 */
export interface ProvenancePolicyRecord {
  type: ProvenanceType;

  /**
   * Catalog only: SCM URL of the repository containing the catalog file.
   */
  repository?: string;

  /**
   * Catalog only: path of the catalog file relative to the repository root.
   */
  path?: string;
}

/**
 * Input for the `broker/graph/provenance/allow` entrypoint. Mirrors the input
 * JSON schema in `opa/policies/graph/provenance.rego`.
 */
export interface ProvenanceAllowInput {
  /**
   * Existing provenance records; `null` or omitted when none exist.
   */
  records?: ProvenancePolicyRecord[] | null;

  /**
   * The incoming provenance record.
   */
  update: ProvenancePolicyRecord;
}

/**
 * The entrypoints of the compiled Rego policy, mapped to their input and
 * output contracts. Add an entry here whenever a new entrypoint is added to
 * the policy, so callers get compile-time input/output checking.
 */
export interface PolicyEntrypointContracts {
  'broker/graph/provenance/allow': {
    input: ProvenanceAllowInput;
    output: boolean;
  };
}

/**
 * The name of a registered policy entrypoint.
 */
export type PolicyEntrypoint = keyof PolicyEntrypointContracts;

/**
 * The input document of the given entrypoint.
 */
export type PolicyEntrypointInput<E extends PolicyEntrypoint> =
  PolicyEntrypointContracts[E]['input'];

/**
 * The result of the given entrypoint, or `undefined` when no policy is loaded
 * or the evaluation failed.
 */
export type PolicyEntrypointOutput<E extends PolicyEntrypoint> =
  PolicyEntrypointContracts[E]['output'] | undefined;
