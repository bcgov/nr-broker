import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';

vi.mock('@open-policy-agent/opa-wasm', () => ({
  loadPolicy: vi.fn(async () => ({
    entrypoints: ['broker/graph/provenance/allow'],
    setData: vi.fn(),
    evaluate: vi.fn(() => [{ result: [{ result: true }] }]),
  })),
}));

/**
 * The real OPA bundle published for local development. It is a gzip-compressed
 * tar archive that carries the compiled `policy.wasm` entry.
 */
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
const createBundle = (wasm: Buffer): Buffer => {
  const header = Buffer.alloc(512);
  header.write('policy.wasm', 0, 'utf8');
  header.write((wasm.length.toString(8).padStart(11, '0') + '\0'), 124, 'ascii');
  header.write('0', 156, 'ascii');
  const paddedSize = Math.ceil(wasm.length / 512) * 512;
  const body = Buffer.alloc(paddedSize);
  wasm.copy(body);
  return gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)]));
};
const bundleBuffer = createBundle(Buffer.concat([WASM_MAGIC, Buffer.alloc(16)]));
const bundleDir = mkdtempSync(join(tmpdir(), 'nr-broker-policy-'));
const BUNDLE_TAR_GZ = join(bundleDir, 'bundle.tar.gz');
writeFileSync(BUNDLE_TAR_GZ, bundleBuffer);

afterAll(() => {
  rmSync(bundleDir, { recursive: true, force: true });
});

/**
 * Loads a fresh PolicyService with the given environment. The module graph is
 * reset before each import so `constants.ts` re-reads the environment it was
 * asked to read, letting each test set its own source.
 */
async function loadService(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value;
  }
  for (const key of ['OPA_WASM_URL', 'OPA_WASM_FILE']) {
    if (!(key in env)) {
      delete process.env[key];
    }
  }
  const { PolicyService } = await import('./policy.service');
  // Import the exception classes from the same reset module graph as the
  // service, so instanceof checks match the classes the service throws.
  const { PolicyDecisionException, PolicyNotLoadedException } = await import(
    './policy-decision.exception',
  );
  const recordPolicyDecision = vi.fn();
  const auditService = { recordPolicyDecision };
  const service = new PolicyService(
    auditService as unknown as ConstructorParameters<typeof PolicyService>[0],
  );
  return { service, recordPolicyDecision, PolicyDecisionException, PolicyNotLoadedException };
}

describe('extractPolicyWasm', () => {
  it('extracts the policy.wasm entry from an OPA bundle tar.gz', async () => {
    const { readFile } = await import('node:fs/promises');
    const { extractPolicyWasm } = await import('./extract-policy-wasm');
    const tarGz = await readFile(BUNDLE_TAR_GZ);
    const wasm = extractPolicyWasm(tarGz);
    expect(wasm.subarray(0, 4)).toEqual(WASM_MAGIC);
  });
});

describe('PolicyService', () => {
  beforeEach(() => {
    delete process.env.OPA_WASM_URL;
    delete process.env.OPA_WASM_FILE;
  });

  it('does not load a policy when no source is configured', async () => {
    const { service } = await loadService({});
    await service.onModuleInit();
    expect(service.isLoaded()).toBe(false);
  });

  it('throws and audits an evaluation when no policy is loaded', async () => {
    const { service, recordPolicyDecision, PolicyDecisionException, PolicyNotLoadedException } = await loadService({});
    await service.onModuleInit();
    let decisionId = '';
    try {
      service.evaluate(
        'broker/graph/provenance/allow',
        { update: { type: 'manual' } },
      );
      expect.unreachable('evaluate should throw when no policy is loaded');
    } catch (error) {
      expect(error).toBeInstanceOf(PolicyNotLoadedException);
      expect(error).toBeInstanceOf(PolicyDecisionException);
      decisionId = (error as InstanceType<typeof PolicyDecisionException>).decisionId;
      expect((error as InstanceType<typeof PolicyDecisionException>).reason).toBe(
        'no_policy_loaded',
      );
    }
    expect(recordPolicyDecision).toHaveBeenCalledWith(
      'skipped',
      undefined,
      expect.objectContaining({
        id: decisionId,
        reason: 'no_policy_loaded',
        input: { update: { type: 'manual' } },
        revision: 'none',
      }),
    );
  });

  it('loads a policy from a bundle file and audits a successful evaluation', async () => {
    const { service, recordPolicyDecision } = await loadService({
      OPA_WASM_FILE: BUNDLE_TAR_GZ,
    });
    await service.onModuleInit();
    expect(service.isLoaded()).toBe(true);
    const result = await service.evaluate(
      'broker/graph/provenance/allow',
      {
        records: [
          { type: 'catalog', repository: 'repo', path: 'catalog.yaml' },
        ],
        update: { type: 'manual' },
      },
    );
    expect(result).toEqual([{ result: true }]);
    expect(recordPolicyDecision).toHaveBeenCalledWith(
      'success',
      undefined,
      expect.objectContaining({
        entrypoint: 'broker/graph/provenance/allow',
        source: expect.stringContaining('file'),
        // The revision identifies the loaded bytes, independent of the source.
        revision: expect.stringMatching(/^[0-9a-f]{64}$/),
        duration: expect.any(Temporal.Duration),
      }),
    );
  });

  it('records the request as tracing context when it is supplied', async () => {
    const { service, recordPolicyDecision } = await loadService({
      OPA_WASM_FILE: BUNDLE_TAR_GZ,
    });
    await service.onModuleInit();
    const req = { headers: {}, ip: '10.0.0.1' };
    service.evaluate(
      'broker/graph/provenance/allow',
      { update: { type: 'manual' } },
      undefined,
      { request: req, trace: { transactionId: 'txn-1', traceId: 'trace-1' } },
    );
    expect(recordPolicyDecision).toHaveBeenCalledWith(
      'success',
      undefined,
      expect.objectContaining({
        entrypoint: 'broker/graph/provenance/allow',
        request: req,
        trace: { transactionId: 'txn-1', traceId: 'trace-1' },
      }),
    );
  });

  it('streams a decision with the precomputed input digest when the evaluation is secure', async () => {
    // Wire a real AuditService over a mocked stream, so the assertion covers
    // the emitted audit document rather than only the mocked audit call.
    vi.resetModules();
    process.env.OPA_WASM_FILE = BUNDLE_TAR_GZ;
    const { PolicyService } = await import('./policy.service');
    const { AuditService } = await import('../audit/audit.service');
    const { matchesPolicyInputDigest } = await import('./policy-digest.util');
    const putRecord = vi.fn();
    const auditService = new AuditService(
      { putRecord } as unknown as ConstructorParameters<typeof AuditService>[0],
      {} as unknown as ConstructorParameters<typeof AuditService>[1],
    );
    const service = new PolicyService(auditService);
    await service.onModuleInit();
    expect(service.isLoaded()).toBe(true);

    const input = { update: { type: 'manual' } };
    const result = service.evaluate(
      'broker/graph/provenance/allow',
      input,
      undefined,
      { secure: true },
    );
    expect(result).toEqual([{ result: true }]);

    expect(putRecord).toHaveBeenCalledTimes(1);
    const document = JSON.parse(JSON.stringify(putRecord.mock.calls[0][0]));
    expect(document.policy).not.toHaveProperty('input');
    expect(document.policy.input_digest).toMatch(/^hmac-sha256:[0-9a-f]+$/);
    expect(document.policy.input_digest_algorithm).toBe('hmac-sha256');
    expect(matchesPolicyInputDigest(input, document.policy.input_digest)).toBe(
      true,
    );
  });

  it('does not start when a configured source cannot be loaded', async () => {
    const { service } = await loadService({
      OPA_WASM_FILE: resolve(process.cwd(), 'policy.wasm-missing'),
    });
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(service.isLoaded()).toBe(false);
  });
});
