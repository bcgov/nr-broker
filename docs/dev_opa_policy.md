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
application from starting; until a load succeeds, evaluations are skipped and
throw a `PolicyNotLoadedException` carrying the decision identifier.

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
entrypoints `broker/graph/provenance`, `broker/graph/provenance/allow`, and
`broker/global/allowed/actions`.

## Evaluating a policy

`evaluate` is synchronous and typed by an entrypoint registry
(`api/src/policy/policy-entrypoints.ts`): the entrypoint name maps to its input
and output contracts, so the compiler checks both at every call site. It
returns the result of the policy evaluation for the entrypoint. When no policy
is loaded or the evaluation did not produce a usable result, it throws a
`PolicyNotLoadedException` or `PolicyDecisionException` carrying the unique
identifier of the recorded decision, so the caller can surface the identifier
and an administrator can look the decision up in the audit log. A caller that
must fail open or closed on a policy outage must handle these explicitly;
an unhandled throw surfaces as an HTTP 500. A data document can be supplied as
the third argument and is loaded with `setData` before evaluation.

```typescript
import { PolicyService } from './policy/policy.service';
import { PolicyDecisionException } from './policy/policy-decision.exception';

try {
  const allowed = this.policyService.evaluate(
    'broker/graph/provenance/allow',
    {
      records: [{ type: 'catalog', repository: 'repo', path: 'catalog.yaml' }],
      update: { type: 'opensearch' },
    },
  ) ?? false;
} catch (error) {
  // Translate the failure to the caller's error contract, keeping the
  // decision identifier visible.
  if (error instanceof PolicyDecisionException) {
    throw new ForbiddenException({
      statusCode: 403,
      message: 'Update denied',
      error: `The update could not be checked (decision ${error.decisionId}).`,
    });
  }
  throw error;
}
```

To add a new entrypoint, add it to the `PolicyEntrypointContracts` map with its
input and output types, keeping them aligned with the Rego package.

## Policy sources

The Rego sources live in `opa/policies`:

- `graph/provenance.rego`: the `broker/graph/provenance` entrypoint. Its `allow`
  rule decides whether an update may modify an item based on the item's
  provenance records. It is the policy `GraphService.isUpdateFromOriginAllowed` evaluates.

- `global/`: the `broker/global/allowed/actions` entrypoint, which lists the
  global actions a user may perform based on the user's roles. See
  [Global actions](#global-actions).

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

## Global actions

A global action is something a user may do that does not refer to one object,
for example adding a vertex or managing team roles. Object level access (team
owners, `sudo`, `update`, and so on) is separate and still comes from the graph.

The policy documents in `opa/policies/global` decide the actions per role:

| File | Role in the token | Allowed global actions |
| --- | --- | --- |
| `regular_user.rego` | Every user | `team:create` |
| `team_admin.rego` | `team_admin` | Regular user actions and `team:role:manage` |
| `broker_admin.rego` | `admin` | All actions (`catalog.rego`) |

`allowed.rego` is the entrypoint. It takes `{"roles": [...]}` and returns the
sorted list of allowed actions. A role without a policy document is ignored, so
a new role never causes an error and gets the regular user actions only. To
support a new role, add a policy document and map the role name to it in
`role_actions` in `allowed.rego`. To add an action, add it to `catalog.rego` and
to `GLOBAL_ACTIONS` in `api/src/policy/dto/global-action.dto.ts`; a unit test
fails when the two lists differ.

The allowed actions are static for a logged in user, so they are evaluated once
per set of roles (`GlobalActionService`) and cached. The decision is audited when
it is first evaluated. A policy failure inside the guard fails closed: no
actions are allowed and the failed decision is audited with its decision
identifier, so it remains traceable.

- **API**: mark a route with `@RequireAnyOf(allowGlobalActions('graph:edge:add'), ...)`
  (`api/src/require.decorator.ts`). `BrokerOidcAuthGuard` allows the request when
  any of the rules match and denies it when none do. `allowGlobalActions` needs
  at least one action and the user must hold every listed action. The other
  rules are alternatives: graph permission, alternate global action for body
  value, alternate global action for unconnected target, and team role manage
  for edge or team. `@RequireGlobalAction('graph:edge:add')` is shorthand for a
  route whose only rule is `allowGlobalActions`. A route with neither decorator only requires an
  authenticated user. When no policy is loaded, no global actions are allowed.
- **UI**: `GET /v1/collection/user/self` returns the user's `globalActions` once
  at start up. Use `PermissionService.can('graph:edge:add')` instead of checking
  role names.

## Decision log

Every evaluation is recorded in the audit activity log as a `policy-decision`
event by `AuditService.recordPolicyDecision`
(`api/src/audit/audit.service.ts`). The decision is also written to the rotating
audit log and sent to Kinesis, like the other audit events.

The decision details live in a root level `policy` object:

| Field | Type | Description |
| --- | --- | --- |
| `policy.entrypoint` | keyword | The entrypoint that was evaluated. |
| `policy.reason` | keyword | Why the decision did not produce a usable result: `no_policy_loaded`, `no_result`, `evaluation_error`, or `evaluation_exception`. |
| `policy.revision` | keyword | Identifier of the policy that decided: the sha256 of the loaded bytes, or `none` when no policy was loaded. |
| `policy.source` | keyword | Where the policy was loaded from. |
| `policy.secure` | boolean | When true, the input is never recorded. Explains why only `policy.input_digest` is present when `policy.input` is missing. |
| `policy.result` | — | The result the policy returned, when it was small enough to record. |
| `policy.result_digest` | keyword | Digest of the result, when the result was too large to record. |
| `policy.result_digest_algorithm` | keyword | The algorithm the result digest was produced with. |
| `policy.input` | — | The evaluation input, when it was small enough to record. |
| `policy.input_digest` | keyword | Salted digest of the input. Always recorded when the decision has an input. |
| `policy.input_digest_algorithm` | keyword | The algorithm the input digest was produced with. |

The decision also carries `event.id` (the unique identifier of the decision,
minted by `PolicyService` so the thrown exception and the recorded decision
share it), the evaluation timing as `event.duration` (rounded milliseconds,
like the other events) and `event.duration_ns` (the high resolution duration
in nanoseconds), with `event.start` and `event.end` marking when the evaluation
began and ended, plus the standard `event.outcome`. When the evaluation did not
produce a usable result, the exception thrown to the caller carries the same
identifier, so the user can be told which decision to look up.

A caller can pass `secure: true` to `evaluate` to force digest-only recording,
so the input is never written to the audit log even when it would fit. The
decision records `policy.secure` as true, so a reader can tell a secure
decision apart from one whose input was simply too large to record.

### Tracing a decision

A decision records the tracing fields of the work that triggered it, so every
decision for a piece of work can be found together. Pass the context to
`evaluate` as its fourth argument:

```typescript
this.policyService.evaluate(
  'broker/graph/provenance/allow',
  { records, update },
  undefined,
  { request: req, trace: { transactionId, traceId } },
);
```

`transactionId` and `traceId` are recorded as `transaction.id` and `trace.id`,
the same fields the intention and action audits use. `request` is recorded as
the audit source and url fields and `jwt` as the audit auth fields, so the
decision carries the same attribution as the other events. `GraphService`
records the provenance decision this way.

### Verifying an input or a result against a digest

The evaluation input is recorded when it is small enough to record, and a
result too large to record is replaced by its digest. A reader can confirm what
a decision was made about by computing the digest of a candidate value and
comparing it against the recorded digest:

```
POST /v1/policy/audit-hash
```

The request carries the candidate `input` or `result`, but not both. The
`input` is digested as canonical JSON (object keys sorted) and matches the
recorded `policy.input_digest`; the `result` is digested as plain JSON and
matches the recorded `policy.result_digest`, so an oversized result can also be
verified. The response returns the computed digest, in the form
`hmac-sha256:<hex>`, for the administrator to compare against the audit log.
The route is restricted to the `policy:audit-hash:view` global action.

The digest is an HMAC-SHA256 keyed with `OPA_AUDIT_INPUT_SALT`: the input is
rendered as canonical JSON (object keys sorted) and the result as plain JSON,
matching how each is recorded. The salt is held only by the broker process, so
a digest cannot be recomputed from the audit log alone. Generate one per
deployment with `openssl rand -hex 32`. When the salt is not set the digest is
computed with an empty salt and is not safe to compare across deployments.

See [Environment variables](/dev_env_vars.md#open-policy-agent-policy-loading)
for the full list of policy audit variables.
