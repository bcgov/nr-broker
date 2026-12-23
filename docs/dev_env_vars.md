# Backend Environment Variables

The Broker backend is configured using environment variables.

A suggested deployment strategy is to use [envconsul](https://github.com/hashicorp/envconsul) to populate the secrets. To avoid overloading the [Broker Token](/dev_broker_token.md) with access to paths to retrieve secrets related to OIDC, JWT, Kinesis, MongoDB and more, a recommended pattern is to start envconsul using a token with access to fetch the Broker Token and all other secrets from Vault.

## Deployment Info

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| APP_ENVIRONMENT |  |  | The name of the environment this instance is running in. A local environment should be blank. Required to push audit to AWS. |
| APP_SESSION_COOKIE_SECURE |  |  | If true, set secure flag on cookie which requires the usage of https. |
| BROKER_URL |  |  | The external URL that this instance is running on. Used to create redirect urls. |
| HOSTNAME |  |  | The hostname of the server this instance is running on. Used in logs. The instance with a hostname ending in '-0' is the primary node. It will cause issues if there is no primary node or there are multiple primary nodes'. |

## Open Policy Agent policy loading

The `PolicyService` (`api/src/policy/`) loads a compiled Rego policy with `@open-policy-agent/opa-wasm` on startup and audits each evaluation. The source may point at a raw `policy.wasm` or at an OPA bundle `tar.gz`, from which the `policy.wasm` entry is extracted. When neither location is set, the policy is not loaded and evaluations are skipped. See [Open Policy Agent policy module](/dev_opa_policy.md).

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| OPA_WASM_URL |  |  | HTTP(S) location of the policy `wasm` or bundle `tar.gz`. Takes precedence over `OPA_WASM_FILE`. |
| OPA_WASM_FILE |  |  | Local file path to the policy `wasm` or bundle `tar.gz`. |
| OPA_WASM_LOAD_TIMEOUT_MS | 2000 |  | How long the policy download may take, in milliseconds, before it is aborted. |
| OPA_AUDIT_INPUT_SALT |  | Yes | The salt keyed into the policy decision digests, so the audit log carries a fingerprint of an input or oversized result without recording them. Generate one per deployment with `openssl rand -hex 32`. When it is not set the digest is computed with an empty salt and is not safe to compare across deployments. |
| OPA_AUDIT_INPUT_MAX_LENGTH | 512 |  | The largest number of characters of a policy input that is recorded in the decision log. A shorter input is recorded as is; a longer one is replaced by its digest. |
| OPA_AUDIT_RESULT_MAX_LENGTH | 512 |  | The largest number of characters of a policy result that is recorded in the decision log. A longer result is replaced by its digest. |

## Audit file logging

The audit is written to disk and rotated automatically as a backup to sending it to a Kinesis endpoint.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| AUDIT_LOGSTREAM_DIR | '/tmp' |  | Directory to write logs to |
| AUDIT_LOGSTREAM_SIZE | '50M' |  | Maximum size of each log files |
| AUDIT_LOGSTREAM_MAX_LOGS | 7 |  | Maximum number of logs to keep |

## Hashicorp Vault Setup

Hashicorp Vault values used to integrate with the external Vault instance.

See: [Broker Token](/dev_broker_token.md)

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| BROKER_TOKEN |  | Yes | The vault token this instance uses to authenticate all Vault API calls with. Broker will renew this token automatically. |
| VAULT_ADDR |  |  | The Vault address |
| VAULT_APPROLE_PATH | vs_apps_approle |  | The approle endpoint containing all approles this instance is a broker for. |

## JWT Setup

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| JWT_SKIP_VALIDATION | false |  | Skips validating if token is in allowed or blocked list. If true, allows any valid token generated using secret to work. Token generation API adds all tokens to an allow list which blocks any token not generated through it. |
| JWT_SECRET |  | Yes | The HS256 secret used to validate legacy tokens. Not used for new token creation when JWT_KEYS is set. |
| JWT_KEYS |  | Yes | JSON array of RSA key objects for RS256 signing and verification. Each entry has `kid`, `private` (PEM), and `public` (PEM) fields. The first key with a private key is used for signing new tokens. All keys are valid for verification, enabling key rotation. Public keys are exposed at `/.well-known/jwks.json`. |

## OAUTH Client Setup

OAUTH Client setup used to integrate as an OAUTH client.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| OAUTH2_CLIENT_SESSION_SECRET |  | Yes |  |
| OAUTH2_CLIENT_PROVIDER_OIDC_ISSUER |  |  |  |
| OAUTH2_CLIENT_REGISTRATION_LOGIN_CLIENT_ID |  |  |  |
| OAUTH2_CLIENT_REGISTRATION_LOGIN_CLIENT_SECRET |  | Yes |  |
| OAUTH2_CLIENT_REGISTRATION_LOGIN_REDIRECT_URI |  |  |  |
| OAUTH2_CLIENT_REGISTRATION_LOGIN_SCOPE |  |  |  |

## OAUTH Token Mapping

Broker expects to read various values from the user's OAUTH Token. These let you configure where the values are read from. If a value is blank in the Broker database then it may be reading it from the wrong location.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| OAUTH2_CLIENT_MAP_DOMAIN | '' |  | The auth domain |
| OAUTH2_CLIENT_DOMAIN | 'idp' |  | Backup value for domain. Used if mapped value is not present. |
| OAUTH2_CLIENT_MAP_EMAIL | 'email' |  | The user's email address |
| OAUTH2_CLIENT_MAP_GUID | 'idir_user_guid' |  | The user's GUID |
| OAUTH2_CLIENT_MAP_NAME | 'display_name' |  | The user's display name |
| OAUTH2_CLIENT_MAP_ROLES | 'client_roles' |  | The client roles the user has. |
| OAUTH2_CLIENT_MAP_USERNAME | 'idir_username' |  | The user's username |

## AWS Kinesis

AWS configuration used to push the audit log to a Kinesis end point. Consuming the data from the Kinesis endpoint is deployment specific.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| AWS_ACCESS_KEY_ID |  | Yes |  |
| AWS_SECRET_ACCESS_KEY |  | Yes |  |
| AWS_ROLE_ARN |  | Yes |  |
| AWS_DEFAULT_REGION | ca-central-1 |  |  |

## Log redirection

The logs are normally split into different datasets by the field `event.dataset`. See: [Understanding the Audit Log](/operations_audit.md)

If you are testing, the `@metadata.index` field can be used by what processes the logs to override the destination index. Log processing is deployment specific.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| BROKER_AUDIT_INDEX_BROKER_AUDIT |  |  | Set field `@metadata.index` to this value in all `broker.audit` dataset documents. |
| BROKER_AUDIT_INDEX_HTTP_ACCESS |  |  | Set field `@metadata.index` to this value in all `generic.access` dataset documents. |

## Helmet Configuration

https://helmetjs.github.io

Broker, by default, uses Helmet's default content security policy directives.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| NESTJS_HELMET_HSTS |  |  | If HSTS (HTTP Strict Transport Security) is set to 'off', insecure requests are not upgraded. This option is primarily for local development. This deletes 'upgrade-insecure-requests' from the policy directives. |

## SSE (Server-Sent Events) Configuration

SSE is used for real-time graph event streaming. The heartbeat keeps connections alive through proxy/load balancer idle timeouts.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| SSE_HEARTBEAT_INTERVAL_MS | 15000 |  | Heartbeat interval in milliseconds. Set to a value under 5000 (e.g., 0) to disable heartbeats entirely. In production behind proxies (OpenShift router, HAProxy, etc.), keep this below the proxy idle timeout to prevent connection drops. |

## MongoDB Connection

The MongoDB environment variables used to setup the connection.


| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| MONGODB_URL |  |  | The MongoDB URL that can be paramaterized as described in username and password environment variables. |
| MONGODB_USERNAME |  | Yes | The username to substitute for the text '{{username}}' in MONGODB_URL. |
| MONGODB_PASSWORD |  | Yes | The password to substitute for the text '{{password}}' in MONGODB_URL. |

## OpenSearch Integration

The OpenSearch environment variables used to integrate with it.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| OPENSEARCH_INDEX_BROKER_AUDIT |  |  | The OpenSearch index pattern containing the forwarded audit logs. |

## Redis

The Redis environment variables used to setup the connection.

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| REDIS_HOST | 'localhost' |  | The Redis server host |
| REDIS_PORT | 6379 |  | The Redis server port |
| REDIS_USER | '' | Yes | The Redis user |
| REDIS_PASSWORD | '' | Yes | The Redis password |

## Communication Services

### Email (SMTP)

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| NOTIFICATION_EMAIL_HOST | '' |  | The SMTP server host  |
| NOTIFICATION_EMAIL_PORT | '' |  | The SMTP server port |
| NOTIFICATION_EMAIL_FROM | '' |  | The email address communication emails should come from |
| NOTIFICATION_EMAIL_SECURE | '' |  | 'true' if the connection to SMTP should be secure |

## User Alias Services

### GitHub

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| GITHUB_OAUTH_CLIENT_ID |  |  | The client id of the GitHub OAuth App |
| GITHUB_OAUTH_CLIENT_SECRET |  |  |  The client secret of the GitHub OAuth App |

#### Where to find/create

These are values from a GitHub OAuth app. They should be treated as secrets. Your organization must create a GitHub OAuth app in your organization settings for each deployment with a unique url. The authorization callback url for localhost is 'http://localhost:8200/v1/collection/user/link-github'.

All developers can share the localhost OAuth app. For an actual deployment, you would change 'http://localhost:8200' to be your vanity url.

## Sync Services

### GitHub

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| GITHUB_SYNC_CLIENT_ID |  |  | The client id of the GitHub App |
| GITHUB_SYNC_PRIVATE_KEY |  |  | The private key of the GitHub App |
| GITHUB_CATALOG_ORGS |  |  | Comma-separated GitHub organizations to scan for `catalog-info.yaml` files. Scanning is disabled when empty. |
| GITHUB_CATALOG_SCAN_CRON | '0 5 * * *' |  | Cron schedule for the catalog scan |

## Queue Processing

Broker consumes BullMQ data queues with workers that run inside every API
process. The `QUEUE_PROCESSING` environment variable controls which workers a
given process starts, which makes it possible to run a dedicated worker process
for a single queue or to disable data-queue processing entirely. This enables
independent scaling of queue work.

The queues are the values of `REDIS_QUEUES` in `api/src/constants.ts`:

| Queue | Purpose |
| --- | --- |
| `github-catalog-scan` | Scans GitHub organizations for Backstage catalog files and syncs the catalog of a single repository |
| `github-sync-secrets` | Syncs secrets from GitHub repositories |
| `github-sync-users` | Syncs users from GitHub repositories |
| `kubernetes-sync-secrets` | Syncs secrets into Kubernetes/OpenShift |
| `notification-coms` | Sends communication (email) jobs |
| `graph-reindex` | Rebuilds the graph typeahead index in a separate child process |

| Env Var | Default | Secret | Description |
| --- | --- | --- | --- |
| QUEUE_PROCESSING | 'all' |  | Comma-separated list of queue identifiers this process should consume. Use one of the queue names above, the literal `all`, or leave it empty. See the examples below. |

Behaviour:

- **Unset or `all`** (the default): the process consumes every queue. This
  preserves the historical behaviour, where all API replicas compete for work and
  BullMQ claims each job for exactly one worker.
- **A single queue** (e.g. `notification-coms`): the process consumes only that
  queue. Start a separate process with this set to run a dedicated worker that
  improves responsiveness for that queue by removing contention with the others.
- **A comma-separated list** (e.g. `github-sync-secrets,github-sync-users`): the
  process consumes only the listed queues.
- **Empty** (e.g. `QUEUE_PROCESSING=""`): the process consumes no queue. This is
  useful for an HTTP-only instance that should not do any background work.

Unknown queue identifiers are ignored with a warning.

Examples:

```bash
# HTTP-only instance, no background queue work
export QUEUE_PROCESSING=""

# Dedicated worker that only processes notification jobs
export QUEUE_PROCESSING="notification-coms"

# A process that handles both GitHub queues
export QUEUE_PROCESSING="github-sync-secrets,github-sync-users"

# Consume every queue (default)
export QUEUE_PROCESSING="all"
```

To scale a busy queue independently, run a second API process with
`QUEUE_PROCESSING` set to just that queue, and (optionally) exclude it from the
other instances. Each item is still dequeued atomically, so multiple consumers of
the same queue do not process the same item twice. See
[External Queue Consumer Guide](/dev_queue_consumers.md).
## Feature Flags

Feature flags control optional or experimental UI and backend behaviour. Set a flag's environment variable to `'true'` to enable it; any other value (including unset) disables it.

The current flag values are exposed to the UI at `GET /v1/system/feature-flags` and loaded during application initialisation. Use the `FeatureFlagService` in Angular components to check whether a flag is enabled:

```typescript
import { FeatureFlagService } from '../../service/feature-flag.service';

readonly featureFlagService = inject(FeatureFlagService);
readonly myFlagEnabled = this.featureFlagService.isEnabled('myFlag');
```

Adding a new feature flag requires three steps:

1. Add a constant to `api/src/constants.ts` reading the environment variable.
2. Add the flag property to `FeatureFlagsDto` in both `api/src/persistence/dto/feature-flags.dto.ts` and `ui/src/app/service/persistence/dto/feature-flags.dto.ts` (these must stay in sync).
3. Return the flag value from `SystemService.getFeatureFlags()` in `api/src/system/system.service.ts`.

### Available flags

| Env Var | Default | Description |
| --- | --- | --- |
| none |  |  |
