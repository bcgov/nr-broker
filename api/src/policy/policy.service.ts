import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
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

export type PolicySource =
  | { kind: 'file'; path: string }
  | { kind: 'http'; url: string };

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
      this.logger.log(
        `OPA policy loaded "${this.describeSource(this.source)}" entrypoints (${this.entrypointNames(this.policy.entrypoints)})`,
      );
    } catch (error) {
      this.policy = null;
      this.logger.error(
        `Failed to load OPA policy from ${this.describeSource(this.source)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.policy = null;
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
   * @param entrypoint The registered entrypoint to call
   * @param input The policy input object, typed by the entrypoint contract
   * @param data The data document, loaded before evaluation when supplied
   * @returns The result of the policy evaluation for the entrypoint, or
   *   `undefined` when no policy is loaded or the evaluation failed. The
   *   returned result is always audited so a missing policy is visible in the
   *   decision log.
   */
  evaluate<E extends PolicyEntrypoint>(
    entrypoint: E,
    input: PolicyEntrypointInput<E>,
    data?: unknown,
  ): PolicyEntrypointOutput<E> {
    if (this.policy === null) {
      const result = undefined as PolicyEntrypointOutput<E>;
      this.audit(entrypoint, 'skipped', result, 'No policy loaded');
      return result;
    }

    if (data !== undefined) {
      this.policy.setData(data as object | ArrayBuffer);
    }

    try {
      const resultSet = this.policy.evaluate(input, entrypoint);
      if (resultSet == null) {
        // Eval error
        this.audit(entrypoint, 'failure', undefined, 'Evaluation error', this.describeSource(this.source));
        return undefined;
      } else if (resultSet.length === 0) {
        // No result
        this.audit(entrypoint, 'failure', undefined, 'No result', this.describeSource(this.source));
        return undefined;
      } else {
        const result = resultSet[0].result as PolicyEntrypointOutput<E>;
        this.audit(
          entrypoint,
          'success',
          result,
          undefined,
          this.describeSource(this.source),
        );
        return result;
      }
    } catch (error) {
      this.audit(
        entrypoint,
        'failure',
        undefined,
        error,
        this.describeSource(this.source),
      );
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
   */
  private audit(
    entrypoint: string,
    outcome: 'success' | 'failure' | 'skipped',
    result: unknown,
    error: unknown,
    source?: string,
  ): void {
    this.logger.debug(
      `OPA policy ${outcome}: ${entrypoint}${
        error instanceof Error ? ` (${error.message})` : ''
      }`,
      result,
    );
    this.auditService.recordPolicyDecision(entrypoint, outcome, result, error, {
      source,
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
