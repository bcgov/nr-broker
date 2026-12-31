import { BadRequestException, HttpException, Injectable } from '@nestjs/common';
import { from, map } from 'rxjs';
import merge from 'lodash.merge';
import os from 'os';
import snakecaseKeys from 'snakecase-keys';

import { APP_ENVIRONMENT } from '../constants';
import { AuditStreamerService } from './audit-streamer.service';
import { EdgeEntity } from '../persistence/entity/edge.entity';
import { EdgeInsertDto } from '../persistence/dto/edge.dto';
import { UserEntity } from '../persistence/entity/user.entity';
import { VertexInsertDto } from '../persistence/dto/vertex.dto';
import { VertexEntity } from '../persistence/entity/vertex.entity';
import { IntentionEntity } from '../intention/entity/intention.entity';
import { ActionEmbeddable } from '../intention/entity/action.embeddable';
import { CloudEmbeddable } from '../intention/entity/cloud.embeddable';
import { ActionErrorDto } from '../intention/dto/action-error.dto';
import { ArtifactEmbeddable } from '../intention/entity/artifact.embeddable';
import { UserEmbeddable } from '../intention/entity/user.embeddable';
import { UserUtil } from '../util/user.util';
import { syncFailure } from '../util/sync-result.util';
import {
  PolicyDecisionAuditDetails,
  PolicyDecisionOutcome,
  PolicyDecisionReason,
} from '../policy/dto/policy-decision.dto';

/**
 * The root level `policy` object of a policy decision audit record. The
 * decision identity is recorded on the event itself (`event.id`), so it is
 * not repeated here. See docs/operations_audit.md for the full field list.
 */
interface PolicyDecisionRecord {
  /** The policy entrypoint that was evaluated. */
  entrypoint: string;
  /** Why the decision did not produce a usable result, when it did not. */
  reason?: PolicyDecisionReason;
  /** The identifier of the policy that made the decision. */
  revision: string;
  /** Where the policy was loaded from. */
  source: string;
  /**
   * When true, the input is never recorded. Explains why only the input
   * digest is present when `input` is missing.
   */
  secure?: boolean;
  /** The result the policy returned, when it was small enough to record. */
  result?: unknown;
  /** A digest of the result, when the result was too large to record. */
  result_digest?: string;
  /** The evaluation input, when it was small enough to record. */
  input?: unknown;
  /** The salted digest of the evaluation input, when there is one. */
  input_digest?: string;
  /** The algorithm the input digest was produced with. */
  input_digest_algorithm?: string;
}

const hostInfo = {
  host: {
    architecture: os.arch(),
    hostname: os.hostname(),
    os: {
      // full: os.version(),
      type: os.platform(),
      version: os.release(),
    },
  },
};

export interface GitHubCatalogSyncDetails {
  organization?: string;
  repository?: string;
  repositoryId?: string;
  repositoryUrl?: string;
  catalogPath?: string;
  lastScan?: string | null;
  queuedRepositories?: number;
  failure?: unknown;
}

/**
 * Audit service of the broker
 */
@Injectable()
export class AuditService {
  private readonly metadataActivity = {};
  private readonly metadataHttpAccess = {};

  /**
   * Constructs the audit service
   * @param stream The service used to persist audit logs
   */
  constructor(
    private readonly stream: AuditStreamerService,
    private readonly userUtil: UserUtil,
  ) {
    if (process.env.BROKER_AUDIT_INDEX_BROKER_AUDIT) {
      this.metadataActivity['@metadata'] = {
        index: process.env.BROKER_AUDIT_INDEX_BROKER_AUDIT,
      };
    }
    if (process.env.BROKER_AUDIT_INDEX_HTTP_ACCESS) {
      this.metadataHttpAccess['@metadata'] = {
        index: process.env.BROKER_AUDIT_INDEX_HTTP_ACCESS,
      };
    }
  }

  /**
   * Records the open of an intention to the audit activity log
   * @param req The initiating http request
   * @param intention The intention DTO
   * @param success True if the intention was opened successfully and false otherwise
   */
  public recordIntentionOpen(
    req: any,
    intention: IntentionEntity,
    success: boolean,
    exception: HttpException | null,
  ) {
    const now = Temporal.Now.instant();
    from([
      {
        event: {
          action: 'intention-open',
          category: 'session',
          dataset: 'broker.audit',
          kind: 'event',
          outcome: success ? 'success' : 'failure',
          provider: intention.event.provider,
          reason: intention.event.reason,
          start: intention.transaction.start,
          type: 'start',
          url: intention.event.url,
        },
        transaction: {
          id: intention.transaction.hash,
        },
      },
    ])
      .pipe(
        map(this.addAuthFunc(intention.jwt)),
        map(this.addEcsFunc),
        map(this.addErrorFunc(exception)),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc(now)),
        map(this.addIntentionUserFunc(intention.user)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records the success or failure to validation intention actions in the audit activity log
   * @param req The initiating http request
   * @param intention The intention DTO
   */
  public recordActionAuthorization(
    req: any,
    intention: IntentionEntity,
    actionFailures: ActionErrorDto[],
  ) {
    const now = Temporal.Now.instant();
    for (const action of intention.actions) {
      const failure = actionFailures.find(
        (failure) => action.id === failure.data.action_id,
      );

      from([
        {
          event: {
            action: `auth-${action.action}`,
            category: 'session',
            dataset: 'broker.audit',
            kind: 'event',
            outcome: !action.ruleViolation ? 'success' : 'failure',
            provider: intention.event.provider,
            reason: intention.event.reason,
            type: 'info',
            url: intention.event.url,
          },
        },
      ])
        .pipe(
          map(this.addActionFunc(intention, action)),
          map(this.addEcsFunc),
          map(
            this.addErrorFunc(
              failure
                ? new BadRequestException({
                    message: failure.message,
                    error: failure.data,
                  })
                : null,
            ),
          ),
          map(this.addHostFunc),
          map(this.addLabelsFunc),
          map(this.addMetadataActivityFunc()),
          map(this.addServiceFunc),
          map(this.addSourceFunc(req)),
          map(this.addTimestampFunc(now)),
          map(this.addIntentionUserFunc(intention.user)),
        )
        .subscribe((ecsObj) => {
          this.stream.putRecord(ecsObj);
        });
    }
  }

  /**
   * Records the close of an intention to the audit activity log
   * @param req The initiating http request
   * @param intention The intention DTO
   * @param reason The reason for the closure
   */
  public recordIntentionClose(
    req: any,
    intention: IntentionEntity,
    reason: string,
  ) {
    const now = Temporal.Now.instant();
    // Warning: req can be undefined!
    from([
      {
        event: {
          action: 'intention-close',
          category: 'session',
          dataset: 'broker.audit',
          kind: 'event',
          end: intention.transaction.end,
          outcome: intention.transaction.outcome,
          provider: intention.event.provider,
          reason,
          start: intention.transaction.start,
          type: 'end',
          url: intention.event.url,
        },
        transaction: {
          id: intention.transaction.hash,
        },
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addEventTiming(
          Temporal.Instant.fromEpochMilliseconds(Number.parseInt(intention.transaction.start)),
          Temporal.Instant.fromEpochMilliseconds(Number.parseInt(intention.transaction.end)),
        )),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc(now)),
        map(this.addIntentionUserFunc(intention.user)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records the lifecycle of an action to the audit activity log
   * @param req The initiating http request
   * @param action The action DTO
   * @param type Start or end of lifecycle
   */
  public recordIntentionActionLifecycle(
    req: any,
    intention: IntentionEntity,
    action: ActionEmbeddable,
    type: 'start' | 'end',
  ) {
    const now = Temporal.Now.instant();
    from([
      this.removeUndefined({
        event: {
          action: `action-${action.action}`,
          category: 'process',
          dataset: 'broker.audit',
          end: action.trace.end,
          kind: 'event',
          outcome: action.trace.outcome,
          provider: intention.event.provider,
          start: action.trace.start,
          type,
          url: intention.event.url,
        },
      }),
    ])
      .pipe(
        map(this.addActionFunc(intention, action)),
        map(this.addEcsFunc),
        map(this.addEventDurationFromMs(action.trace.duration)),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc(now)),
        map(this.addIntentionUserFunc(action.user)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records the usage of an intention action in the audit activity log
   * @param req The initiating http request
   * @param action The action DTO
   * @param assignObj An ecs object containing the details of the usage
   */
  public recordIntentionActionUsage(
    req: any,
    intention: IntentionEntity,
    action: ActionEmbeddable,
    assignObj: any,
    exception: HttpException | null = null,
    artifact: ArtifactEmbeddable | null = null,
  ) {
    const now = Temporal.Now.instant();
    from([
      this.removeUndefined({
        event: {
          dataset: 'broker.audit',
          kind: 'event',
          provider: intention.event.provider,
          url: intention.event.url,
        },
      }),
    ])
      .pipe(
        map(this.addActionFunc(intention, action, artifact)),
        map(this.addEcsFunc),
        map(this.addErrorFunc(exception)),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addAssignFunc(assignObj)),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc(now)),
        map(this.addIntentionUserFunc(action.user)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  public recordAccountTokenLifecycle(
    req: any,
    user: any,
    message: string,
    type: 'creation' | 'info' | 'deletion',
    outcome: 'success' | 'failure' | 'unknown',
    tags: string[],
  ) {
    from([
      {
        message,
        event: {
          action: 'token-generation',
          category: 'iam',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
        tags,
      },
    ])
      .pipe(
        map(this.addAuthFunc(user)),
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc()),
        map(this.addUserAgentFunc(req)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  public recordGraphAction(
    req: any,
    action: string,
    user: any,
    outcome: 'success' | 'failure' | 'unknown',
    set: 'vertex' | 'edge',
    graphObj:
      | string
      | VertexEntity
      | VertexInsertDto
      | EdgeEntity
      | EdgeInsertDto,
  ) {
    from([
      {
        event: {
          action,
          category: 'database',
          dataset: 'broker.audit',
          kind: 'event',
          type: 'change',
          outcome,
        },
      },
    ])
      .pipe(
        map(this.addAuthFunc(user)),
        map(this.addEcsFunc),
        map(this.addGraphObjectFunc(set, graphObj)),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addRequestUserFunc(req)),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc()),
        map(this.addUserAgentFunc(req)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records authorization events in the audit activity log
   * @param req The initiating http request
   * @param type Indicates if this is the start or end
   * @param outcome The outcome of the authorization
   */
  public recordAuth(
    req: any,
    user: any,
    type: 'start' | 'end',
    outcome: 'success' | 'failure' | 'unknown',
  ) {
    from([
      {
        event: {
          action: 'authentication',
          category: 'authentication',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
      },
    ])
      .pipe(
        map(this.addAuthFunc(user)),
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc()),
        map(this.addUserAgentFunc(req)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  public recordPackageBuildApprove(
    req: any,
    user: any,
    outcome: 'success' | 'failure' | 'unknown',
  ) {
    from([
      {
        event: {
          action: 'package-approval',
          category: 'configuration',
          dataset: 'broker.audit',
          kind: 'event',
          type: 'change',
          outcome,
        },
      },
    ])
      .pipe(
        map(this.addAuthFunc(user)),
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addRequestUserFunc(req)),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc()),
        map(this.addUserAgentFunc(req)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records tool-secret sync events in the audit activity log
   * @param type
   * @param outcome
   * @param message
   * @param project
   * @param service
   * @param failure
   */
  public recordToolsSync(
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    message: string,
    project?: string,
    service?: string,
    failure?: unknown,
  ) {
    this.recordSyncActivity('sync-tools', type, outcome, message, project, service, failure);
  }

  /**
   * Records sync service events in the audit activity log.
   * @param type
   * @param outcome
   * @param message
   * @param project
   * @param service
   * @param failure
   */
  public recordGraphSync(
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    message: string,
    project?: string,
    service?: string,
    failure?: unknown,
  ) {
    this.recordSyncActivity('sync-graph', type, outcome, message, project, service, failure);
  }

  private recordSyncActivity(
    action: 'sync-tools' | 'sync-graph',
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    message: string,
    project?: string,
    service?: string,
    failure?: unknown,
  ) {
    from([
      {
        message,
        event: {
          action,
          category: 'configuration',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
        ...(project
          ? {
              labels: {
                target_project: project,
              },
            }
          : {}),
        ...(service
          ? {
              service: {
                target: {
                  name: service,
                  environment: 'tools',
                },
              },
            }
          : {}),
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addErrorFunc(failure)),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addTimestampFunc()),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records GitHub catalog scan events with structured context for diagnostics.
   */
  public recordGitHubCatalogSync(
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    message: string,
    details: GitHubCatalogSyncDetails = {},
  ) {
    const failure = details.failure;
    from([
      {
        message,
        event: {
          action: 'sync-github-catalog',
          category: 'configuration',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
        labels: {
          ...(details.organization
            ? { github_organization: details.organization }
            : {}),
          ...(details.repository
            ? { github_repository: details.repository }
            : {}),
          ...(details.repositoryId
            ? { repository_id: details.repositoryId }
            : {}),
          ...(details.catalogPath
            ? { catalog_file: details.catalogPath }
            : {}),
          ...(details.lastScan ? { catalog_last_scan: details.lastScan } : {}),
          ...(details.queuedRepositories !== undefined
            ? {
                catalog_queued_repositories:
                  details.queuedRepositories.toString(),
              }
            : {}),
        },
        ...(details.repositoryUrl
          ? { url: { full: details.repositoryUrl } }
          : {}),
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addErrorFunc(failure)),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addTimestampFunc()),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  public recordAliasLink(
    user: UserEntity,
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    message: string,
  ) {
    from([
      {
        message,
        event: {
          action: 'alias-link',
          category: 'process',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addTimestampFunc()),
        map(this.addUserFunc(user)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  public recordCommunications(
    id: string,
    message: string,
    type: 'start' | 'end' | 'info',
    outcome: 'success' | 'failure' | 'unknown',
    tags: string[],
  ) {
    from([
      {
        message,
        event: {
          id,
          action: 'communications',
          category: 'process',
          dataset: 'broker.audit',
          kind: 'event',
          type,
          outcome,
        },
        tags,
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addTimestampFunc()),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Records a policy evaluation decision in the audit activity log. The
   * decision answers who asked, what was asked, which policy decided, and how
   * long it took, so an OPA evaluation can be traced end to end.
   *
   * The decision details live in a root level `policy` object rather than under
   * `labels`, so they are queryable as first class audit fields. The decision
   * identity is recorded on the event itself (`event.id`), and the evaluation
   * duration as `event.duration`, so they are not repeated in the policy
   * object. The evaluation input is recorded when it is small enough to record;
   * a longer input is replaced by its salted digest, which an administrator can
   * verify against a candidate input.
   *
   * @param outcome The outcome of the evaluation
   * @param exception The exception that was thrown, when the evaluation failed
   * @param details The decision details: entrypoint, result, input, duration,
   *   and tracing
   */
  public recordPolicyDecision(
    outcome: PolicyDecisionOutcome,
    exception: unknown,
    details: PolicyDecisionAuditDetails,
  ) {
    const decision = this.buildPolicyDecision(details);
    from([
      {
        event: {
          action: 'policy-decision',
          category: 'process',
          dataset: 'broker.audit',
          id: details.id,
          kind: 'event',
          type: outcome === 'skipped' ? 'info' : outcome,
          outcome:
            outcome === 'skipped'
              ? 'unknown'
              : outcome === 'success'
                ? 'success'
                : 'failure',
        },
        // Correlate the decision with the intention or request that triggered
        // it, using the same tracing fields as the other audit events.
        ...(details.trace
          ? {
              ...(details.trace.transactionId
                ? { transaction: { id: details.trace.transactionId } }
                : {}),
              ...(details.trace.traceId
                ? { trace: { id: details.trace.traceId } }
                : {}),
            }
          : {}),
        policy: decision,
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addEventTiming(details.start, details.end)),
        map(this.addHostFunc),
        map(this.addLabelsFunc),
        map(this.addErrorFunc(exception)),
        map(this.addMetadataActivityFunc()),
        map(this.addServiceFunc),
        map(this.addTimestampFunc()),
        // Record who asked and from where, so the decision carries the same
        // attribution as the other audit events. Both are no-ops when the
        // caller is unknown.
        map(this.addAuthFunc(details.jwt)),
        map(this.addSourceFunc(details.request)),
        // Record the logged-in user behind the decision, so it can be queried
        // by user like the other audit events. No-op when the request or its
        // user is unknown.
        map(this.addRequestUserFunc(details.request)),
        // Record the endpoint that triggered the decision, so a reader can
        // tell which route asked for it. No-op when the request is unknown.
        map(this.addUrlFunc(details.request)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Builds the root level policy object of a decision record. The recording
   * decisions (result and input size limits, digests) are made by the policy
   * service, so this only maps the details.
   *
   * @param entrypoint The policy entrypoint that was evaluated
   * @param details The decision details
   * @returns The policy object for the audit document
   */
  private buildPolicyDecision(
    details: PolicyDecisionAuditDetails,
  ): PolicyDecisionRecord {
    return this.removeUndefined({
      entrypoint: details.entrypoint,
      reason: details.reason,
      revision: details.revision,
      source: details.source,
      secure: details.secure,
      result: details.result,
      result_digest: details.resultDigest,
      result_digest_algorithm: details.resultDigestAlgorithm,
      input: details.input,
      input_digest: details.inputDigest,
      input_digest_algorithm: details.inputDigestAlgorithm,
    });
  }

  /**
   * Records http access to the generic access log
   * @param req The initiating http request
   * @param resp The http response
   * @param startDate The start date of the access
   * @param endDate The end date of the access
   */
  public recordHttpAccess(
    req: any,
    resp: any,
    startDate: Temporal.Instant,
    endDate: Temporal.Instant,
  ) {
    from([
      {
        event: {
          category: 'web',
          dataset: 'generic.access',
          kind: 'event',
        },
      },
    ])
      .pipe(
        map(this.addEcsFunc),
        map(this.addEventTiming(startDate, endDate)),
        map(this.addHostFunc),
        map(this.addHttpRequestFunc(req)),
        map(this.addHttpResponseFunc(resp)),
        map(this.addLabelsFunc),
        map(this.addMetadataHttpAccessFunc()),
        // map(this.addRequestUserFunc(req)),
        map(this.addServiceFunc),
        map(this.addSourceFunc(req)),
        map(this.addTimestampFunc(startDate)),
        map(this.addUrlFunc(req)),
        map(this.addUserAgentFunc(req)),
      )
      .subscribe((ecsObj) => {
        this.stream.putRecord(ecsObj);
      });
  }

  /**
   * Removes undefined keys from object (shallow)
   * @param obj The object to manipulate
   * @returns The object with no undefined keys
   */
  private removeUndefined(obj: any) {
    Object.keys(obj).forEach(
      (key) => obj[key] === undefined && delete obj[key],
    );
    return obj;
  }

  /**
   * Removes undefined or empty keys from object (shallow)
   * @param obj The object to manipulate
   * @returns The object with no undefined keys
   */
  private removeEmpty(obj: any) {
    Object.keys(obj).forEach(
      (key) =>
        (obj[key] === undefined || Object.keys(obj[key]).length === 0) &&
        delete obj[key],
    );
    return obj;
  }

  /**
   * Map function generator for adding errors to ECS document
   * @param exception The error to add
   * @returns Function to manipulate the ECS document
   */
  private addErrorFunc(exception: unknown) {
    return (ecsObj: any) => {
      if (exception === undefined || exception === null) {
        return ecsObj;
      }
      if (exception instanceof HttpException) {
        const response = exception.getResponse();
        return merge(ecsObj, {
          error: {
            code: exception.getStatus(),
            message: exception.message,
            structured_data:
              typeof response === 'object'
                ? { error: (response as any).error }
                : response,
            type: exception.name,
          },
        });
      }
      const failure = typeof exception === 'object' && 'state' in exception && 'errorMessage' in exception
        ? exception
        : syncFailure(exception);
      return merge(ecsObj, {
        error: {
          ...('errorCode' in failure && failure.errorCode ? { code: failure.errorCode } : {}),
          message: failure.errorMessage,
          type: exception instanceof Error ? exception.name : typeof exception,
        },
      });
    };
  }

  private mapCloud(cloud?: CloudEmbeddable) {
    if (!cloud) {
      return undefined;
    }

    return {
      ...(cloud.source ? { origin: cloud.source } : {}),
      target: cloud.target,
    };
  }

  /**
   * Map function generator for adding intention action fields to ECS document
   * @param action The action DTO
   * @returns Function to manipulate the ECS document
   */
  private addActionFunc(
    intention: IntentionEntity,
    action: ActionEmbeddable,
    artifact: ArtifactEmbeddable = undefined,
  ) {
    return (ecsObj: any) => {
      return merge(
        ecsObj,
        this.removeEmpty({
          cloud: this.mapCloud(action.cloud),
          labels: {
            action_id: action.id,
            target_project: action.service.target
              ? action.service.target.project
              : action.service.project,
          },
          package: snakecaseKeys({
            ...(artifact ?? {}),
            ...(action.package ?? {}),
          }),
          service: {
            target: {
              name: action.service.name,
              environment: action.service.environment,
            },
            ...(action.service.target
              ? {
                  origin: {
                    name: action.service.name,
                    environment: action.service.environment,
                  },
                  target: {
                    name: action.service.target.name,
                    environment: action.service.target.environment,
                  },
                }
              : {}),
          },
          trace: {
            id: action.trace.hash,
          },
          transaction: {
            id: intention.transaction.hash,
          },
        }),
      );
    };
  }

  /**
   * Map function generator for adding auth fields to ECS document
   * @param user The action DTO
   * @returns Function to manipulate the ECS document
   */
  private addAuthFunc(user: any) {
    return (ecsObj: any) => {
      if (!user) {
        return ecsObj;
      }
      return merge(ecsObj, {
        auth: this.removeUndefined({
          client_id: user?.client_id,
          exp: user?.exp,
          exp_timestamp: this.secondsToISOString(user?.exp),
          iat: user?.iat,
          iat_timestamp: this.secondsToISOString(user?.iat),
          nbf: user?.nbf,
          nbf_timestamp: this.secondsToISOString(user?.nbf),
          jti: user?.jti,
          sub: user?.sub,
        }),
      });
    };
  }

  /**
   * Map function for adding ECS version to ECS document
   * @param ecsObj The ECS document to manipulate
   * @returns The manipulated ECS document
   */
  private addEcsFunc(ecsObj: any) {
    return merge(ecsObj, {
      ecs: {
        version: '8.11.0',
      },
    });
  }

  /**
   * Map function generator for adding event duration fields to ECS document from Temporal.Duration
   * @param duration The duration to add to the ECS document
   * @returns Function to manipulate the ECS document
   */
  private addEventDurationFromDuration(duration: Temporal.Duration | undefined) {
    return (ecsObj: any) => {
      if (duration === undefined) {
        return ecsObj;
      }

      // Record the rounded duration in milliseconds, like the other events, and
      // the high resolution duration alongside it, so neither precision is lost.
      const durationNs = duration?.total('nanoseconds');
      const durationMs = Math.round(duration?.total('milliseconds') || 0);
      // Serialize the Temporal instants as ISO strings, like the other events.
      return merge(ecsObj, {
        event: {
          duration: durationMs,
          duration_ns: durationNs,
        },
      });
    };
  }

  /**
   * Map function generator for adding event duration fields to ECS document
   * @param durationMs The duration in milliseconds
   * @returns Function to manipulate the ECS document
   */
  private addEventDurationFromMs(durationMs: number | undefined) {
    return (ecsObj: any) => {
      if (durationMs === undefined) {
        return ecsObj;
      }
      return merge(ecsObj, {
        event: {
          duration: durationMs,
          duration_ns: durationMs * 1e6,
        },
      });
    };
  }

  /**
   * Map function generator for adding event duration fields to ECS document from Temporal.Duration
   * @param duration The duration to add to the ECS document
   * @returns Function to manipulate the ECS document
   */
  private addEventTiming(startDate: Temporal.Instant, endDate: Temporal.Instant) {
    return (ecsObj: any) => {
      if (startDate === undefined && endDate === undefined) {
        return ecsObj;
      }
      ecsObj = merge(ecsObj, {
        event: {
          ...(startDate ? { start: startDate.toString() } : {}),
          ...(endDate ? { end: endDate.toString() } : {}),
        },
      });
      if (startDate === undefined || endDate === undefined) {
        return ecsObj;
      }
      const duration = endDate.since(startDate);
      return this.addEventDurationFromDuration(duration)(ecsObj);
    };
  }

  /**
   * Map function generator for graph objects to ECS document
   * @param resp The http response
   * @returns Function to manipulate the ECS document
   */
  private addGraphObjectFunc(
    set: 'vertex' | 'edge',
    graphObj:
      | string
      | VertexEntity
      | VertexInsertDto
      | EdgeEntity
      | EdgeInsertDto,
  ) {
    if (!graphObj) {
      return (ecsObj: any) => ecsObj;
    }
    if (typeof graphObj === 'string') {
      return (ecsObj: any) => {
        return merge(ecsObj, {
          graph: {
            id: graphObj,
            set,
          },
        });
      };
    } else if (
      graphObj instanceof VertexEntity ||
      graphObj instanceof VertexInsertDto
    ) {
      return (ecsObj: any) => {
        return merge(ecsObj, {
          graph: {
            ...(graphObj instanceof VertexEntity
              ? {
                  id: graphObj.id.toString(),
                  name: graphObj.name,
                }
              : {}),
            ...{
              set: 'vertex',
              vertex: {
                collection: graphObj.collection,
              },
            },
            ...(graphObj.prop ? { prop: graphObj.prop } : {}),
          },
        });
      };
    } else {
      return (ecsObj: any) => {
        return merge(ecsObj, {
          graph: {
            ...(graphObj instanceof EdgeEntity
              ? {
                  id: graphObj.id.toString(),
                }
              : {}),
            ...{
              name: graphObj.name,
              set: 'edge',
              edge: {
                source: graphObj.source ? graphObj.source.toString() : '',
                target: graphObj.target ? graphObj.target.toString() : '',
              },
              ...(graphObj.prop ? { prop: graphObj.prop } : {}),
            },
          },
        });
      };
    }
  }

  /**
   * Map function for adding host info to ECS document
   * @param ecsObj The ECS document to manipulate
   * @returns The manipulated ECS document
   */
  private addHostFunc(ecsObj: any) {
    return merge(ecsObj, hostInfo);
  }

  /**
   * Map function generator for adding http request fields to ECS document
   * @param req The http request
   * @returns Function to manipulate the ECS document
   */
  private addHttpRequestFunc(req: any) {
    return (ecsObj: any) => {
      return merge(ecsObj, {
        http: {
          request: this.removeUndefined({
            method: req.method,
            mime_type: req.headers['content-type'],
            referrer: req.referrer,
            bytes: req.headers['content-length'],
          }),
          version: req.httpVersion,
        },
      });
    };
  }

  /**
   * Map function generator for adding http response fields to ECS document
   * @param resp The http response
   * @returns Function to manipulate the ECS document
   */
  private addHttpResponseFunc(resp: any) {
    return (ecsObj: any) => {
      return merge(ecsObj, {
        http: {
          response: {
            status_code: resp.statusCode,
            mime_type: resp.get('Content-Type'),
            bytes: resp._contentLength,
          },
        },
      });
    };
  }

  /**
   * Map function for adding broker labels to ECS document
   * @param ecsObj The ECS document to manipulate
   * @returns The manipulated ECS document
   */
  private addLabelsFunc(ecsObj: any) {
    return merge(ecsObj, {
      labels: {
        project: 'nr-broker',
      },
    });
  }

  /**
   * Map function generator for merging partial ECS document to ECS document
   * @param obj The object to assign
   * @returns Function to manipulate the ECS document
   */
  private addAssignFunc(obj: any) {
    return (ecsObj: any) => {
      return merge(ecsObj, obj);
    };
  }

  /**
   * Map function generator for adding audit activity metadata to ECS document.
   * This allows dev environments to send data to a temporary index.
   * @returns Function to generate partial ECS document
   */
  private addMetadataActivityFunc() {
    return (ecsObj: any) => merge(ecsObj, this.metadataActivity);
  }

  /**
   * Map function generator for adding http activity metadata to ECS document.
   * This allows dev environments to send data to a temporary index.
   * @returns Function to generate partial ECS document
   */
  private addMetadataHttpAccessFunc() {
    return (ecsObj: any) => merge(ecsObj, this.metadataHttpAccess);
  }

  /**
   * Map function generator for adding request user to ECS document
   * @param req The http request
   * @returns Function to generate partial ECS document
   */
  private addRequestUserFunc(req: any) {
    if (!req || !req.user) {
      return (ecsObj: any) => ecsObj;
    }

    return (ecsObj: any) => {
      const loggedInUser = this.userUtil.mapUserToUserRolesDto(
        '',
        (req.user as any).userinfo,
      );
      return merge(ecsObj, {
        user: this.removeUndefined({
          domain: loggedInUser.domain,
          email: loggedInUser.email,
          full_name: loggedInUser.name,
          id: loggedInUser.guid,
          name: loggedInUser.username,
          roles: loggedInUser.roles,
        }),
      });
    };
  }

  /**
   * Map function for adding broker service details to ECS document.
   * @param ecsObj The ECS document to manipulate
   * @returns The manipulated ECS document
   */
  private addServiceFunc(ecsObj: any) {
    return merge(ecsObj, {
      service: {
        name: 'nr-broker-backend',
        environment: APP_ENVIRONMENT ?? 'unknown',
      },
    });
  }

  /**
   * Map function generator for adding request source to ECS document
   * @param req The http request
   * @returns Function to generate partial ECS document
   */
  private addSourceFunc(req: any) {
    if (!req) {
      return (ecsObj: any) => ecsObj;
    }

    return (ecsObj: any) => {
      return merge(ecsObj, {
        source: {
          ip: req.headers['x-forwarded-for']
            ? req.headers['x-forwarded-for']
            : req.ip,
        },
      });
    };
  }

  /**
   * Map function generator for adding timestamp to ECS document
   * @param timestamp The instant to timestamp the document with
   * @returns Function to manipulate the ECS document
   */
  private addTimestampFunc(
    timestamp: Temporal.Instant = Temporal.Now.instant(),
  ) {
    return (ecsObj: any) => {
      return merge(ecsObj, {
        '@timestamp': timestamp.toString(),
      });
    };
  }

  /**
   * Map function generator for adding request url to ECS document
   * @param req The http request
   * @returns Function to manipulate the ECS document
   */
  private addUrlFunc(req: any) {
    if (!req) {
      return (ecsObj: any) => ecsObj;
    }
    return (ecsObj: any) => {
      return merge(ecsObj, {
        url: {
          original: `${req.protocol}://${req.headers.host}${req.url}`,
        },
      });
    };
  }

  /**
   * Map function generator for adding user to ECS document
   * @param user The user
   * @returns Function to manipulate the ECS document
   */
  private addUserFunc(user: UserEntity | null) {
    if (!user) {
      return (ecsObj: any) => ecsObj;
    }

    return (ecsObj: any) => {
      return merge(ecsObj, {
        user: this.removeUndefined({
          domain: user.domain,
          email: user.email,
          full_name: user.name,
          id: user.id,
          name: user.name,
        }),
      });
    };
  }

  /**
   * Map function generator for adding user to ECS document
   * @param user The user
   * @returns Function to manipulate the ECS document
   */
  private addIntentionUserFunc(user: UserEmbeddable | null) {
    if (!user) {
      return (ecsObj: any) => ecsObj;
    }

    return (ecsObj: any) => {
      return merge(ecsObj, {
        user: this.removeUndefined({
          domain: user.domain,
          email: user.email,
          full_name: user.full_name,
          group: user.group
            ? this.removeUndefined({
                domain: user.group.domain,
                id: user.group.id,
                name: user.group.name,
              })
            : undefined,
          id: user.id,
          name: user.name,
        }),
      });
    };
  }

  /**
   * Map function generator for adding request user agent to ECS document
   * @param req The http request
   * @returns Function to manipulate the ECS document
   */
  private addUserAgentFunc(req: any) {
    if (!req) {
      return (ecsObj: any) => ecsObj;
    }
    return (ecsObj: any) => {
      return merge(ecsObj, {
        user_agent: this.removeUndefined({
          original: req.headers['user-agent'],
        }),
      });
    };
  }

  /**
   * Converts seconds since unix epoch to ISO string date
   * @param seconds The seconds since unix epoch
   * @returns ISO string date
   */
  private secondsToISOString(seconds: number | undefined): string | undefined {
    if (!seconds) {
      return undefined;
    }
    return Temporal.Instant.fromEpochMilliseconds(seconds * 1000).toString();
  }
}
