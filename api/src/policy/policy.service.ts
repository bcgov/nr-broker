import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { LoadedPolicy, loadPolicy } from '@open-policy-agent/opa-wasm';

import {
  OPA_WASM_FILE,
  OPA_WASM_LOAD_TIMEOUT_MS,
  OPA_WASM_URL,
} from '../constants';
import { AuditService } from '../audit/audit.service';
import { extractPolicyWasm } from './extract-policy-wasm';
import {
  PolicyEntrypoint,
  PolicyEntrypointInput,
  PolicyEntrypointOutput,
} from './policy-entrypoints';
import {
  digestPolicyInput,
  POLICY_DIGEST_ALGORITHM,
} from './policy-digest.util';
import { PolicyDecisionAuditDetails } from './dto/policy-decision.dto';

export type PolicySource =
  | { kind: 'file'; path: string }
  | { kind: 'http'; url: string };

/**
 * The context a caller may pass alongside an evaluation, so the recorded
 * decision can be traced back to the work that triggered it.
 */
export interface PolicyEvaluateOptions {
  /**
   * The intention or action the evaluation belongs to. Recorded as the audit
   * tracing fields, so every decision for a piece of work shares an identifier.
   */
  trace?: PolicyDecisionAuditDetails['trace'];

  /**
   * The initiating http request, recorded as the audit source fields.
   */
  request?: any;

  /**
   * The token claims of the caller, recorded as the audit auth fields.
   */
  jwt?: any;

  /**
   * When true, the evaluation input is never recorded, even when it is small
   * enough to record. Only its salted digest is recorded, so the audit log
   * carries a fingerprint of the input without revealing it.
   */
  secure?: boolean;
}

/**
 * A thin NestJS wrapper around `@open-policy-agent/opa-wasm`.
 *
 * On module init it loads a compiled Rego policy from a configured HTTP or file
 * location. The location may point at a raw `.wasm` or at an OPA bundle
 * `tar.gz`, from which `policy.wasm` is extracted. Each {@link evaluate} runs
 * the policy and records the decision to the audit log.
 */
@Injectable()
export class PolicyService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PolicyService.name);
  private policy: LoadedPolicy | null = null;
  private source: PolicySource | null = null;
  /**
   * Identifies the loaded policy in the decision log, so a decision can be
   * tied to the exact bundle that made it. Set on a successful load.
   */
  private revision: string = 'none';

  constructor(private readonly auditService: AuditService) {}

  /**
   * Loads the policy from the configured location. A load failure is logged but
   * does not stop the process from starting, so a missing bundle never blocks
   * the application; evaluations are skipped until a load succeeds.
   */
  async onModuleInit(): Promise<void> {
    this.source = this.resolvePolicySource();
    if (!this.source) {
      this.logger.warn(
        'No OPA policy source configured (set OPA_WASM_URL or OPA_WASM_FILE); policy evaluation is disabled.',
      );
      return;
    }
    try {
      const wasm = await this.loadWasm(this.source);
      this.policy = await loadPolicy(wasm);
      // Fingerprint the bytes that were actually loaded, so the decision log
      // identifies the policy independently of where it came from.
      this.revision = createHash('sha256').update(wasm).digest('hex');
      this.logger.log(
        `OPA policy loaded "${this.describeSource(this.source)}" revision ${this.revision} entrypoints (${this.entrypointNames(this.policy.entrypoints)})`,
      );
    } catch (error) {
      this.policy = null;
      this.revision = 'none';
      this.logger.error(
        `Failed to load OPA policy from ${this.describeSource(this.source)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.policy = null;
    this.revision = 'none';
  }

  /**
   * The identifier of the loaded policy, or `none` when no policy is loaded.
   * Recorded in the decision log so a decision can be tied to its policy.
   */
  getRevision(): string {
    return this.revision;
  }

  /**
   * Whether a policy is currently loaded and ready to evaluate.
   */
  isLoaded(): boolean {
    return this.policy !== null;
  }

  /**
   * Evaluates the loaded policy with the given input and records the decision
   * to the audit log.
   *
   * The input is recorded when it is small enough to record; a longer input is
   * replaced by its salted digest, which an administrator can verify against a
   * candidate input. The evaluation is timed and the timing is recorded as
   * `event.duration`, so evaluation cost is visible per decision.
   *
   * @param entrypoint The registered entrypoint to call
   * @param input The policy input object, typed by the entrypoint contract
   * @param data The data document, loaded before evaluation when supplied
   * @param options Tracing context for the recorded decision
   * @returns The result of the policy evaluation for the entrypoint, or
   *   `undefined` when no policy is loaded or the evaluation failed. The
   *   returned result is always audited so a missing policy is visible in the
   *   decision log.
   */
  evaluate<E extends PolicyEntrypoint>(
    entrypoint: E,
    input: PolicyEntrypointInput<E>,
    data?: unknown,
    options: PolicyEvaluateOptions = {},
  ): PolicyEntrypointOutput<E> {
    if (this.policy === null) {
      const result = undefined as PolicyEntrypointOutput<E>;
      this.audit(entrypoint, 'skipped', result, 'No policy loaded', input, {
        ...options,
        reason: 'no_policy_loaded',
      });
      return result;
    }

    if (data !== undefined) {
      this.policy.setData(data as object | ArrayBuffer);
    }

    const start = process.hrtime.bigint();
    try {
      const resultSet = this.policy.evaluate(input, entrypoint);
      const durationMs = elapsedMs(start);
      if (resultSet == null) {
        // Eval error
        this.audit(
          entrypoint,
          'failure',
          undefined,
          'Evaluation error',
          input,
          {
            ...options,
            durationMs,
            reason: 'evaluation_error',
          },
        );
        return undefined;
      } else if (resultSet.length === 0) {
        // No result
        this.audit(entrypoint, 'failure', undefined, 'No result', input, {
          ...options,
          durationMs,
          reason: 'no_result',
        });
        return undefined;
      } else {
        const result = resultSet[0].result as PolicyEntrypointOutput<E>;
        this.audit(entrypoint, 'success', result, undefined, input, {
          ...options,
          durationMs,
        });
        return result;
      }
    } catch (error) {
      this.audit(entrypoint, 'failure', undefined, error, input, {
        ...options,
        durationMs: elapsedMs(start),
        reason: 'evaluation_exception',
      });
      return undefined;
    }
  }

  /**
   * Reads the policy bytes from the source and, when they are a gzip-compressed
   * OPA bundle, extracts the `policy.wasm` entry.
   */
  private async loadWasm(source: PolicySource): Promise<Buffer> {
    const bytes = await this.readSource(source);
    // A gzip stream begins with the 0x1f 0x8b magic; treat it as a bundle.
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      return extractPolicyWasm(bytes);
    }
    return bytes;
  }

  private async readSource(source: PolicySource): Promise<Buffer> {
    if (source.kind === 'file') {
      return readFile(source.path);
    }
    const response = await fetch(source.url, {
      signal: AbortSignal.timeout(OPA_WASM_LOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`OPA returned HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  private describeSource(source: PolicySource | null): string {
    if (!source) {
      return 'none';
    }
    return source.kind === 'http' ? `http ${source.url}` : `file ${source.path}`;
  }

  /**
   * Formats the entrypoints a loaded policy exposes for the log message.
   * `opa-wasm` may report them as an array of names or a name-to-id map.
   */
  private entrypointNames(
    entrypoints: LoadedPolicy['entrypoints'],
  ): string {
    if (entrypoints === undefined) {
      return 'default';
    }
    return Array.isArray(entrypoints)
      ? entrypoints.join(', ')
      : Object.keys(entrypoints).join(', ');
  }

  /**
   * Records an evaluation decision to the audit log.
   *
   * @param entrypoint The entrypoint that was evaluated
   * @param outcome The outcome of the evaluation
   * @param result The result the policy returned, when it returned one
   * @param error The error to record, when the evaluation failed
   * @param input The evaluation input, recorded when small enough to record
   * @param details The decision details, including the input and tracing
   */
  private audit(
    entrypoint: string,
    outcome: 'success' | 'failure' | 'skipped',
    result: unknown,
    error: unknown,
    input: unknown,
    details: PolicyDecisionAuditDetails = {},
  ): void {
    const { secure, ...rest } = details;
    this.auditService.recordPolicyDecision(entrypoint, outcome, result, error, {
      ...rest,
      revision: this.revision,
      source: this.describeSource(this.source),
      // A secure evaluation never records its input, even when it would fit.
      input: secure ? undefined : input,
      ...(secure
        ? {
            inputDigest: digestPolicyInput(input),
            inputDigestAlgorithm: POLICY_DIGEST_ALGORITHM,
          }
        : {}),
    });
  }

  /**
   * Resolves the configured policy source. The source is the location of either a
   * compiled `policy.wasm` or an OPA bundle `tar.gz` that contains it:
   *
   * - `OPA_WASM_URL`: fetch the bytes from an HTTP(S) location.
   * - `OPA_WASM_FILE`: read the bytes from a local file.
   *
   * When neither is set, no policy is loaded and every evaluation is a no-op that
   * returns `undefined`.
   */
  private resolvePolicySource(): PolicySource | null {
    if (OPA_WASM_URL) {
      return { kind: 'http', url: OPA_WASM_URL };
    }
    if (OPA_WASM_FILE) {
      return { kind: 'file', path: OPA_WASM_FILE };
    }
    return null;
  }
}

/**
 * Elapsed wall time since a high resolution start, in milliseconds.
 *
 * @param start The value from `process.hrtime.bigint()` at the start
 * @returns The elapsed time in milliseconds
 */
function elapsedMs(start: bigint): number {
  return Number(process.hrtime.bigint() - start) / 1e6;
}
