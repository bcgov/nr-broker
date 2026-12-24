import { createHmac } from 'node:crypto';
import { OPA_AUDIT_INPUT_SALT } from '../constants';

/**
 * The digest algorithm used for policy decision inputs and oversized results.
 * Named in the audit record so a verifier knows what it is checking.
 */
export const POLICY_DIGEST_ALGORITHM = 'hmac-sha256';

/**
 * Digests a value with the configured salt, so the audit log can carry a
 * fingerprint of a policy input that was too large to record.
 *
 * The salt is held only by the broker process. The digest is returned in the
 * form `algorithm:hex` so a verifier can confirm the algorithm it is checking
 * against. When no salt is configured the digest is computed with an empty
 * salt, which is not safe to compare across deployments.
 *
 * @param value The value to digest
 * @returns The digest, in the form `algorithm:hex`
 */
export function digestPolicyInput(value: unknown): string {
  return digestOf(canonicalize(value));
}

/**
 * Digests an arbitrary string, used for results too large to record.
 *
 * @param value The value to digest
 * @returns The digest, in the form `algorithm:hex`
 */
export function digestOf(value: string): string {
  return `${POLICY_DIGEST_ALGORITHM}:${hmacOf(value)}`;
}

/**
 * Digests a result the way the audit log records it: a plain JSON serialization
 * of the value, not canonicalized. The audit recorder and the audit-hash route
 * must agree on this rendering, so the digest an administrator computes for a
 * candidate result matches the recorded one.
 *
 * @param value The result to digest
 * @returns The digest, in the form `algorithm:hex`
 */
export function digestPolicyResult(value: unknown): string {
  return digestOf(JSON.stringify(value));
}

/**
 * Whether a candidate input produces the recorded digest.
 *
 * The comparison is constant time, so a caller cannot learn anything about the
 * recorded digest from how long the comparison takes.
 *
 * @param input The candidate input
 * @param digest The recorded digest, in the form `algorithm:hex`
 * @returns True when the input produces the digest
 */
export function matchesPolicyInputDigest(
  input: unknown,
  digest: string,
): boolean {
  const computed = digestPolicyInput(input);
  const [algorithm, recorded] = splitDigest(digest);
  if (algorithm !== POLICY_DIGEST_ALGORITHM) {
    // A digest produced by another algorithm or deployment cannot be checked.
    return false;
  }
  const candidate = computed.slice(POLICY_DIGEST_ALGORITHM.length + 1);
  if (recorded.length !== candidate.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < recorded.length; index++) {
    difference |=
      recorded.charCodeAt(index) ^ candidate.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * Splits a digest into its algorithm and its hex representation.
 *
 * @param digest The digest to split
 * @returns The algorithm and the hex representation
 */
function splitDigest(digest: string): [string, string] {
  const separator = digest.indexOf(':');
  if (separator < 0) {
    return ['', digest];
  }
  return [digest.slice(0, separator), digest.slice(separator + 1)];
}

/**
 * Computes the salted digest of a canonical string.
 *
 * @param value The value to digest
 * @returns The hex digest
 */
function hmacOf(value: string): string {
  return createHmac('sha256', OPA_AUDIT_INPUT_SALT)
    .update(value)
    .digest('hex');
}

/**
 * Renders a value as a canonical JSON string, with object keys sorted, so the
 * same input always digests to the same value regardless of key order.
 *
 * @param value The value to render
 * @returns The canonical string
 */
function canonicalize(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

/**
 * Recursively sorts the keys of an object.
 *
 * @param value The value to sort
 * @returns The value with sorted keys
 */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const sorted: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
  }
  return sorted;
}
