# Open Policy Agent policy module

The `PolicyService` (`api/src/policy/policy.service.ts`) wraps
[`@open-policy-agent/opa-wasm`](https://www.npmjs.com/package/@open-policy-agent/opa-wasm)
so the Broker backend can load and evaluate a compiled Rego policy in process.
It is a thin wrapper: it loads a policy on startup, runs an entrypoint against an
input, and records each decision to the audit log.

## What it does

- Loads a compiled policy from a configured location on `onModuleInit`.
- Evaluates a policy entrypoint with `evaluate(input, entrypoint, data?)`.
- Audits every evaluation decision through `AuditService.recordPolicyDecision`.

The service is provided by `PolicyModule` (`api/src/policy/policy.module.ts`),
which is imported by `AppModule`. A load failure is logged but does not stop the
application from starting; until a load succeeds, evaluations are skipped.

## Configuring the source

The source is the location of either a compiled `policy.wasm` or an OPA bundle
`tar.gz` that contains it. The location is one of two environment variables;
`OPA_WASM_URL` takes precedence over `OPA_WASM_FILE`. When neither is set the
policy is not loaded and `isLoaded()` is `false`.

| Env Var | Default | Description |
| --- | --- | --- |
| `OPA_WASM_URL` |  | HTTP(S) location of the `wasm` or bundle `tar.gz`. |
| `OPA_WASM_FILE` |  | Local file path to the `wasm` or bundle `tar.gz`. |
| `OPA_WASM_LOAD_TIMEOUT_MS` | `2000` | Download timeout in milliseconds. |

See [Environment variables](/dev_env_vars.md#open-policy-agent-policy-loading)
for the full list.

### From a file or an OPA bundle

The bytes are read from the file system or fetched over HTTP. When they begin
with the gzip magic (`0x1f 0x8b`) they are treated as an OPA bundle `tar.gz` and
the `policy.wasm` entry is extracted by `extractPolicyWasm`
(`api/src/policy/extract-policy-wasm.ts`), a self-contained gzip + tar reader
that needs no extra dependency. Any other bytes are passed to `loadPolicy`
directly as a raw `policy.wasm`.

A bundle is a tar archive that, alongside the Rego sources and a manifest,
carries the compiled `policy.wasm`. `scripts/setenv-backend-dev.sh` builds the
bundle from `opa/policies` and points `OPA_WASM_FILE` at it, so local
development loads the policies automatically. The Broker bundle exposes the
entrypoints `broker/graph/provenance` and `broker/graph/provenance/allow`.

## Evaluating a policy

`evaluate` is synchronous and typed by an entrypoint registry
(`api/src/policy/policy-entrypoints.ts`): the entrypoint name maps to its input
and output contracts, so the compiler checks both at every call site. It
returns the result of the policy evaluation for the entrypoint, or `undefined`
when no policy is loaded or the evaluation failed. A data document can be
supplied as the third argument and is loaded with `setData` before evaluation.

```typescript
import { PolicyService } from './policy/policy.service';

const allowed = this.policyService.evaluate(
  'broker/graph/provenance/allow',
  {
    records: [{ type: 'catalog', repository: 'repo', path: 'catalog.yaml' }],
    update: { type: 'opensearch' },
  },
) ?? false;
```

To add a new entrypoint, add it to the `PolicyEntrypointContracts` map with its
input and output types, keeping them aligned with the Rego package.

## Policy sources

The Rego sources live in `opa/policies`:

- `graph/provenance.rego`: the `broker/graph/provenance` entrypoint. Its `allow`
  rule decides whether an update may modify an item based on the item's
  provenance records. It is the policy `GraphService.isUpdateFromOriginAllowed` evaluates.

Build and test the policies from the repository root with the OPA CLI:

```bash
# Compile the bundle that the backend loads
opa build -t wasm -b opa/policies

# Run the Rego unit tests
opa test opa/policies opa/tests
```

`scripts/setenv-backend-dev.sh` runs the build and points `OPA_WASM_FILE` at
the resulting `opa/bundle.tar.gz`, so a local backend picks up the policies
automatically. When the `opa` CLI is not installed, the script falls back to
the OPA container image and builds the bundle the same way.

To rebuild the bundle automatically whenever a Rego file changes while the
backend is running, use the watch script in a second terminal:

```bash
./scripts/opa-watch.sh
```

The backend reads the bundle once at startup, so restart the backend after a
policy change to pick it up. The production image builds the same bundle during
`podman build` (see the `opa` stage in the Dockerfile) and bakes it in at
`/config/opa/bundle.tar.gz`, with `OPA_WASM_FILE` pointed at it by default.

## Decision log

Every evaluation is recorded in the audit activity log as a `policy-decision`
event by `AuditService.recordPolicyDecision`
(`api/src/audit/audit.service.ts`). The decision log captures the entrypoint,
the outcome (`success`, `failure`, or `skipped`), the result it returned, and,
on failure, the error. The decision is also written to the rotating audit log
and sent to Kinesis, like the other audit events.
