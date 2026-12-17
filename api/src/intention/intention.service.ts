import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleInit,
  forwardRef,
} from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { CreateRequestContext } from '@mikro-orm/decorators/legacy';
import { Request } from 'express';
import { CronExpression } from '@nestjs/schedule';
import { ObjectId } from 'mongodb';
import { validate } from 'class-validator';
import { catchError, firstValueFrom, of } from 'rxjs';
import { AxiosError } from 'axios';

import { IntentionEntity } from './entity/intention.entity';
import {
  INTENTION_DEFAULT_TTL_SECONDS,
  INTENTION_MAX_TTL_SECONDS,
  INTENTION_MIN_TTL_SECONDS,
  INTENTION_REJECTED_TTL_MS,
  INTENTION_TRANSIENT_TTL_MS,
  BULL_LEADER_JOBS,
} from '../constants';
import { AuditService } from '../audit/audit.service';
import { ActionService } from './action.service';
import { BrokerJwtEmbeddable } from '../auth/broker-jwt.embeddable';
import { CommunicationQueueService } from '../communication/communication-queue.service';
import { BullService } from '../bull/bull.service';
import { IntentionRepository } from '../persistence/interfaces/intention.repository';
import { IntentionSyncService } from '../graph/sync/intention-sync.service';
import { ACTION_NAMES, ActionDto } from './dto/action.dto';
import { SystemRepository } from '../persistence/interfaces/system.repository';
import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import { JwtRegistryEntity } from '../persistence/entity/jwt-registry.entity';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import {
  EnvironmentEntityMap,
  PersistenceUtilService,
} from '../persistence/persistence-util.service';
import { ActionGuardRequest } from './action-guard-request.interface';
import { ArtifactDto } from './dto/artifact.dto';
import {
  ArtifactActionCombo,
  ArtifactSearchResult,
} from './dto/artifact-search-result.dto';
import { ArtifactSearchQuery } from './dto/artifact-search-query.dto';
import { ActionUtil, FindArtifactActionOptions } from '../util/action.util';
import { BrokerAccountEntity } from '../persistence/entity/broker-account.entity';
import { ActionPatchRestDto } from './dto/action-patch-rest.dto';
import { IntentionDto } from './dto/intention.dto';
import { IntentionUtilService } from './intention-util.service';
import { TransactionEmbeddable } from './entity/transaction.embeddable';
import { EventEmbeddable } from './entity/event.embeddable';
import {
  ActionEmbeddable,
  ENVIRONMENT_NAMES,
} from './entity/action.embeddable';
import { BackupActionEmbeddable } from './entity/backup.action.embeddable';
import { PackageInstallationActionEmbeddable } from './entity/package-installation-action.embeddable';
import { IntentionServiceEmbeddable } from './entity/intention-service.embeddable';
import { DatabaseAccessActionEmbeddable } from './entity/database-access-action.embeddable';
import { PackageBuildActionEmbeddable } from './entity/package-build-action.embeddable';
import { PackageConfigureActionEmbeddable } from './entity/package-configure-action.embeddable';
import { PackageProvisionActionEmbeddable } from './entity/package-provision-action.embeddable';
import { ProcessEndActionEmbeddable } from './entity/process-end-action.embeddable';
import { ProcessStartActionEmbeddable } from './entity/process-start-action.embeddable';
import { ServerAccessActionEmbeddable } from './entity/server-access-action.embeddable';
import { PackageEmbeddable } from './entity/package.embeddable';
import { CloudObjectEmbeddable } from './entity/cloud-object.embeddable';
import { CloudEmbeddable } from './entity/cloud.embeddable';
import { ValidatorUtil } from '../util/validator.util';
import { ActionSourceEmbeddable } from './entity/action-source.embeddable';
import { UserDto } from './dto/user.dto';
import { UserEmbeddable } from './entity/user.embeddable';
import { IntentionValidationException, IntentionValidationRuleEngine } from './validation/intention-validation-rule.engine';
import { VaultService } from '../vault/vault.service';

export interface IntentionOpenResponse {
  actions: {
    [key: string]: {
      token: string;
      trace_id: string;
      outcome: string;
    };
  };
  id: string;
  token: string;
  transaction_id: string;
  expiry: string;
}

type FindArtifactArtifactOptions = Partial<ArtifactDto>;

@Injectable()
export class IntentionService implements OnModuleInit {
  private static readonly DEFAULT_NOTIFICATION_TEMPLATE =
    'intention-event-notification';

  private readonly logger = new Logger(IntentionService.name);

  constructor(
    private readonly auditService: AuditService,
    private readonly actionService: ActionService,
    private readonly actionUtil: ActionUtil,
    private readonly communicationQueueService: CommunicationQueueService,
    @Inject(forwardRef(() => IntentionSyncService))
    private readonly intentionSync: IntentionSyncService,
    private readonly graphRepository: GraphRepository,
    private readonly collectionRepository: CollectionRepository,
    private readonly intentionRepository: IntentionRepository,
    private readonly systemRepository: SystemRepository,
    private readonly persistenceUtilService: PersistenceUtilService,
    private readonly intentionUtilService: IntentionUtilService,
    private readonly validatorUtil: ValidatorUtil,
    private readonly intentionValidationRuleEngine: IntentionValidationRuleEngine,
    private readonly bullService: BullService,
    private readonly vaultService: VaultService,
    // used by: @CreateRequestContext()
    private readonly orm: MikroORM,
  ) {}

  /**
   * Opens an intention after validating its details.
   * @param req The associated request object
   * @param intentionDto The intention dto to validate
   * @param ttl The requested time in seconds to live for this intention
   * @param dryRun Validate the intention without opening it
   * @returns The intention response or throws an error upon validation failure
   */
  public async open(
    req: Request,
    intentionDto: IntentionDto,
    ttl: number = INTENTION_DEFAULT_TTL_SECONDS,
    dryRun = false,
  ): Promise<IntentionOpenResponse> {
    const actionResults = {};
    const envMap = await this.persistenceUtilService.getEnvMap();

    // Only JWT "users" can make an open request
    const brokerJwt = BrokerJwtEmbeddable.fromUser(req.user);
    if (brokerJwt === null) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'No valid JWT user info',
      });
    }
    this.checkTimeToLiveBounds(ttl);

    const transaction = this.createIntentionTransaction(ttl);

    // Find JWT in registry
    const registryJwt =
      brokerJwt && brokerJwt.jti
        ? await this.systemRepository.getRegisteryJwtByClaimJti(brokerJwt.jti)
        : null;

    // Map JWT to Broker Account
    const account = await this.getAccountFromRegistry(registryJwt);

    // Validate intention-level business rules using rule engine
    try {
      await this.intentionValidationRuleEngine.validate({
        brokerJwt,
        registryJwt,
        account,
      });
    } catch (error) {
      if (error instanceof IntentionValidationException) {
        throw new BadRequestException({
          statusCode: error.statusCode,
          message: error.message,
          error: error.error,
          data: error.data,
        });
      }

      // Unknown error during validation
      throw new InternalServerErrorException();
    }

    const intentionUser = await this.convertUserDtoToEmbed(
      intentionDto.user,
      account,
    );

    // Convert all actions
    const actions: (
      | BackupActionEmbeddable
      | DatabaseAccessActionEmbeddable
      | ServerAccessActionEmbeddable
      | PackageBuildActionEmbeddable
      | PackageConfigureActionEmbeddable
      | PackageInstallationActionEmbeddable
      | PackageProvisionActionEmbeddable
      | ProcessEndActionEmbeddable
      | ProcessStartActionEmbeddable
    )[] = await Promise.all(
      intentionDto.actions.map(async (action) => {
        const actionUser = action.user
          ? await this.convertUserDtoToEmbed(action.user, account)
          : intentionUser;
        const service = await this.collectionRepository.getCollectionByKeyValue(
          'service',
          'name',
          action.service.name,
        );
        const serviceEmbed = IntentionServiceEmbeddable.fromDto(action.service);
        if (service) {
          serviceEmbed.id = service._id;
        }
        const trace = TransactionEmbeddable.create();
        const vaultEnvironment = this.computeVaultEnvironment(action, envMap);
        // Fix deprecated source field by mapping to references if needed
        if (action.source && action.source.intention) {
          if (!action.references) {
            action.references = [];
          }
          // Assume 'source' is the most important reference if it exists and put it first in the list
          action.references.unshift(action.source);
        }
        switch (action.action) {
          case ACTION_NAMES.BACKUP:
            return new BackupActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.DATABASE_ACCESS:
            return new DatabaseAccessActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.PACKAGE_BUILD:
            return new PackageBuildActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.PACKAGE_CONFIGURE:
            return new PackageConfigureActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.PACKAGE_INSTALLATION: {
            const packageSource = await this.sourcePackageFromBuild(
              action,
              serviceEmbed,
            );
            return new PackageInstallationActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
              packageSource ? packageSource.package : undefined,
              // packageSource ? packageSource.source : undefined,
              action.references
                ? action.references.map((ref) => new ActionSourceEmbeddable(ref.action, new ObjectId(ref.intention)))
                : undefined,
            );
          }
          case ACTION_NAMES.PACKAGE_PROVISION:
            return new PackageProvisionActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.PROCESS_END:
            return new ProcessEndActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.PROCESS_START:
            return new ProcessStartActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          case ACTION_NAMES.SERVER_ACCESS:
            return new ServerAccessActionEmbeddable(
              action,
              actionUser,
              serviceEmbed,
              vaultEnvironment,
              trace,
            );
          default:
            // If this is an error then not all collection types are above
            // eslint-disable-next-line no-case-declarations
            const _exhaustiveCheck: never = action.action;
            return _exhaustiveCheck;
        }
      }),
    );

    const intention = new IntentionEntity(
      actions,
      EventEmbeddable.fromDto(intentionDto.event),
      brokerJwt,
      intentionUser,
      transaction.transaction,
      transaction.expiry,
      account,
    );

    // Validate actions against business rules
    await this.validateActions(intention, account);
    await this.auditIntentionOpenAndThrowUnsuccessful(req, intention, dryRun);

    // Add actions to response
    for (const action of intention.actions) {
      actionResults[action.id] = {
        token: action.trace.token,
        trace_id: action.trace.hash,
        outcome: !action.ruleViolation ? 'success' : 'failure',
      };
    }
    return {
      actions: actionResults,
      id: intention.id,
      token: intention.transaction.token,
      transaction_id: intention.transaction.hash,
      expiry: new Date(intention.expiry).toUTCString(),
    };
  }

  private async auditIntentionOpenAndThrowUnsuccessful(
    req: Request,
    intention: IntentionEntity,
    dryRun: boolean,
  ) {
    const actionFailures = intention.actions
      .map((action) => this.actionUtil.buildActionErrorDto(action))
      .filter((violation) => violation !== null);
    const isSuccessfulOpen = actionFailures.length === 0;
    const exception = !isSuccessfulOpen
      ? new BadRequestException({
          statusCode: 400,
          message: 'Authorization failed',
          error: actionFailures,
        })
      : null;

    if (!dryRun) {
      this.auditService.recordIntentionOpen(
        req,
        intention,
        isSuccessfulOpen,
        exception,
      );
      this.auditService.recordActionAuthorization(
        req,
        intention,
        actionFailures,
      );
    }
    if (!isSuccessfulOpen) {
      // Set action failures, set expiry to now and close immediately
      intention.transaction.outcome = 'rejected';
      intention.expiry = Date.now();
      intention.closed = true;
    }

    if (!dryRun) {
      await this.intentionRepository.addIntention(intention);
    }
    if (exception) {
      throw exception;
    }
  }

  /**
   * Check intention for a single action compatible with quick start
   * @param intentionDto The intention to check
   */
  public quickStartPreflight(intentionDto: IntentionDto) {
    if (intentionDto.actions && intentionDto.actions.length !== 1) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Quick start failure',
        error: 'Quick start intentions must have 1 action',
      });
    }
  }

  /**
   * Quick start an intention with a single action
   * @param req The associated request object
   * @param openResp The intention open response to quick start
   */
  public async quickStart(req: Request, openResp: IntentionOpenResponse) {
    const intention = await this.intentionRepository.getIntentionByToken(
      openResp.token,
    );
    if (
      !(await this.actionLifecycle(
        req,
        intention,
        intention.actions[0],
        undefined,
        'start',
      ))
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Quick start failure',
        error: 'Quick start could not start action',
      });
    }
  }

  /**
   * Closes the intention.
   * @param req The associated request object
   * @param token The intention token
   * @param outcome The outcome of the intention
   * @param reason The reason for the outcome
   * @returns Promise returning true if successfully closed and false otherwise
   */
  public async close(
    req: Request,
    token: string,
    outcome: 'failure' | 'success' | 'unknown',
    reason: string | undefined,
  ): Promise<IntentionEntity> {
    const intention: IntentionEntity =
      await this.intentionRepository.getIntentionByToken(token);
    if (!intention) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Intention not found',
      });
    }
    await this.finalizeIntention(intention, outcome, reason, req);
    return intention;
  }

  public async search(whereClause: string, offset = 0, limit = 5) {
    try {
      // must await to catch error
      const intentions = await this.intentionRepository.searchIntentions(
        JSON.parse(whereClause),
        offset,
        limit,
      );
      for (const intention of intentions.data) {
        intention.auditUrl = this.actionUtil.auditUrlForIntention(intention);
      }
      return intentions;
    } catch (e) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal search argument',
        error: 'Check parameters for errors',
      });
    }
  }

  public async getUniqueFieldValues(
    field: string,
    search: string,
    limit = 10,
  ): Promise<string[]> {
    return this.intentionRepository.getUniqueFieldValues(field, search, limit);
  }

  public async getIntention(id: string) {
    const intention = this.intentionUtilService
      .convertIntentionEntityToDto(await this.intentionRepository.getIntention(id));
    if (intention) {
      intention.auditUrl = this.actionUtil.auditUrlForIntention(intention);
    }
    return intention;
  }

  public async artifactSearchByQuery(
    query: ArtifactSearchQuery,
  ): Promise<ArtifactSearchResult> {
    try {
      // must await to catch error
      const result = await this.intentionRepository.searchIntentions(
        {
          'actions.artifacts': { $exists: true },
          ...(query.intention ? { _id: new ObjectId(query.intention) } : {}),
          ...(query.service ? { 'actions.service.name': query.service } : {}),
          ...(query.serviceId
            ? { 'actions.service.id': new ObjectId(query.serviceId) }
            : {}),
          ...(query.traceHash ? { 'actions.trace.hash': query.traceHash } : {}),
          ...(query.checksum
            ? { 'actions.artifacts.checksum': query.checksum }
            : {}),
          ...(query.name ? { 'actions.artifacts.name': query.name } : {}),
          ...(query.type ? { 'actions.artifacts.type': query.type } : {}),
          ...(query.version
            ? { 'actions.package.version': query.version }
            : {}),
          ...(query.category
            ? { 'actions.package.category': query.category }
            : {}),
          ...(query.outcome
            ? { 'transaction.outcome': query.outcome }
            : { 'transaction.outcome': 'success' }),
        } as any, // as FindOptionsWhere<IntentionEntity>,
        query.offset,
        query.limit,
      );
      return {
        ...result,
        data: result.data
          .map((intention) => {
            return this.findArtifacts(
              intention,
              this.actionUtil.actionToOptions(query.action),
              {
                checksum: query.checksum,
                name: query.name,
                type: query.type,
              },
            );
          })
          .reduce((pv, cv) => pv.concat(cv), []),
      };
    } catch (e) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal search argument',
        error: 'Check parameters for errors',
      });
    }
  }

  private findArtifacts(
    intention: IntentionDto | null,
    actionOptions: FindArtifactActionOptions,
    artifactOptions: FindArtifactArtifactOptions,
  ): ArtifactActionCombo[] {
    // TODO: fix ArtifactActionCombo[]
    const artifactCombos: any[] = [];
    for (const action of this.actionUtil.filterActions(
      intention.actions,
      actionOptions,
    )) {
      if (!action.artifacts) {
        continue;
      }
      const artifacts = action.artifacts.filter((artifact) => {
        return Object.entries(artifactOptions).every(
          ([k, v]) => !v || artifact[k] === v,
        );
      });

      artifactCombos.push(
        ...artifacts.map((artifact) => ({ action, artifact, intention })),
      );
    }
    return artifactCombos;
  }

  private async sourcePackageFromBuild(
    action: ActionDto,
    serviceEmbed: IntentionServiceEmbeddable,
  ): Promise<
    { source?: ActionSourceEmbeddable; package: PackageEmbeddable } | undefined
  > {
    const defaultVal = action.package
      ? {
          package: PackageEmbeddable.fromDto(action.package),
        }
      : undefined;
    if (!serviceEmbed.id) {
      // Only existing services (with service.id set) will have artifacts
      return defaultVal;
    }
    let artifactSearchResult: ArtifactSearchResult;

    if (action.references && action.references[0] && action.references[0].intention) {
      // Get using reference -- preferred method
      artifactSearchResult = await this.artifactSearchByQuery({
        intention: action.references[0].intention.toString(),
        action: action.references[0].action,
        checksum: action.package?.checksum,
        name: action.package?.name,
        type: action.package?.type,
        version: action.package?.version,
        serviceId: action.service.id?.toString(),
        service: action.service.name,
        offset: 0,
        limit: 1,
      });

      if (
        artifactSearchResult.meta.total !== 1 &&
        artifactSearchResult.data.length !== 1
      ) {
        // Skip: Could not uniquely identify artifact based on source
        return defaultVal;
      }
    } else if (action.package?.name && action.package?.version) {
      // Find latest artifact for this service with same package name and version
      artifactSearchResult = await this.artifactSearchByQuery({
        action: action.references?.[0]?.action, // remove?
        checksum: action.package?.checksum,
        name: action.package?.name,
        type: action.package?.type,
        version: action.package?.version,
        serviceId: action.service.id?.toString(),
        service: action.service.name,
        offset: 0,
        limit: 1,
      });
    } else {
      return defaultVal;
    }

    if (artifactSearchResult.meta.total === 0) {
      // Could not identify artifact
      return defaultVal;
    }

    return {
      source: new ActionSourceEmbeddable(
        this.actionUtil.actionToIdString(artifactSearchResult.data[0].action),
        new ObjectId(artifactSearchResult.data[0].intention.id),
      ),
      package: PackageEmbeddable.merge(
        artifactSearchResult.data[0].action.package ?? {},
        artifactSearchResult.data[0].artifact,
        action.package,
      ),
    };
  }

  /**
   * Revokes any Vault login tokens issued for the intention's actions
   * (via token/self provisioning) so they can not be used after the
   * intention closes, even if the client never revoked them itself.
   */
  private async revokeIntentionVaultTokens(
    intention: IntentionEntity,
    req: Request = undefined,
  ): Promise<void> {
    // Accessors are stored in a dedicated collection (never serialized back to
    // clients). Revoke each, then drop the records.
    const accessors =
      await this.intentionRepository.getVaultTokenAccessors(intention.id);
    for (const { actionToken, accessor } of accessors) {
      try {
        const val = await firstValueFrom(this.vaultService.postAuthTokenRevokeAccessor(accessor).pipe(
          // Axios errors/responses contain circular refs (request/config), so
          // avoid JSON.stringify on them here to prevent masking the real error.
          catchError((error: AxiosError) => {
            this.logger.error(`Error revoking Vault token accessor: ${error.message}`);
            return of(null);
          }),
        ));
        if (val?.status === 204) {
          // A 204 means the token was still active, so the caller closed the
          // intention without revoking its own Vault token first.
          const action = IntentionEntity.projectAction(intention, actionToken);
          if (action) {
            this.auditService.recordIntentionActionUsage(req, intention, action, {
              event: {
                action: 'vault-token-revoke',
                category: 'iam',
                type: 'deletion',
                outcome: 'success',
                reason: 'Caller did not revoke Vault token before closing intention',
              },
            });
          }
        }
      } catch (error) {
        this.logger.error(`Vault token accessor revoke unexpected error for intention: ${intention.id}`);
      }
    }
    await this.intentionRepository.removeVaultTokenAccessors(intention.id);
  }

  private async finalizeIntention(
    intention: IntentionEntity,
    outcome: 'failure' | 'success' | 'rejected' | 'unknown',
    reason: string | undefined,
    req: Request = undefined,
  ): Promise<boolean> {
    const startDate = new Date(intention.transaction.start);
    for (const action of intention.actions) {
      if (action.lifecycle === 'started') {
        await this.actionLifecycle(req, intention, action, outcome, 'end');
        intention = await this.intentionRepository.getIntention(intention.id);
      }
    }

    await this.revokeIntentionVaultTokens(intention, req);

    for (const action of intention.actions) {
      if (
        outcome === 'success' &&
        action.trace?.outcome === 'success' &&
        action.action === 'package-build' &&
        action.package &&
        action.package.name
      ) {
        // Register build as an artifact
        await this.actionArtifactRegister(
          req,
          intention,
          action,
          {
            name: action.package.name,
            ...(action.package.checksum
              ? { checksum: action.package.checksum }
              : {}),
            ...(action.package.source
              ? { source: action.package.source }
              : {}),
            ...(action.package.size ? { size: action.package.size } : {}),
            ...(action.package.type ? { type: action.package.type } : {}),
          },
          true,
        );
        intention = await this.intentionRepository.getIntention(intention.id);
      }
    }

    // Must measure time after ending all actions
    const endDate = new Date();
    intention.transaction.end = endDate.toISOString();
    intention.transaction.duration = endDate.valueOf() - startDate.valueOf();
    intention.transaction.outcome = outcome;

    this.auditService.recordIntentionClose(req, intention, reason);
    if (outcome === 'success') {
      // All open intention have link to account
      const account = await this.getAccount(intention.accountId?.toString());
      await this.intentionSync.sync(intention, account);
    }
    for (const action of intention.actions) {
      if (!action.service.id) {
        const colObj = await this.collectionRepository.getCollectionByKeyValue(
          'service',
          'name',
          action.service.name,
        );
        if (colObj) {
          action.service.id = colObj._id;
        }
      }
    }

    // Notify each distinct service and channel once after service ids resolve
    const sent = new Set<string>();
    for (const action of intention.actions) {
      const channel = this.lifecycleNotificationChannel(action);
      if (!channel || !action.service.id) {
        continue;
      }
      const key = `${action.service.id.toString()}:${channel}`;
      if (sent.has(key)) {
        continue;
      }
      sent.add(key);
      await this.sendActionLifecycleCommunication(intention, action, outcome);
    }

    const closed = await this.intentionRepository.closeIntention(intention);
    return closed;
  }

  /**
   * Returns the notification channel for an action's lifecycle communication:
   * the action's custom channel, or 'application-deployed' for package
   * installations.
   */
  private lifecycleNotificationChannel(action: ActionEmbeddable): string | undefined {
    return (
      action.channel ??
      (action.action === 'package-installation' ? 'application-deployed' : undefined)
    );
  }

  /**
   * Returns the communication template key for a channel: the channel's
   * configured template, or the default intention event template.
   */
  private async notificationTemplateForChannel(channel: string): Promise<string> {
    const config = await this.collectionRepository.getCollectionConfigByName(
      'service',
    );
    const watchConfig = config?.watches?.find((watch) => watch.channel === channel);
    return watchConfig?.template ?? IntentionService.DEFAULT_NOTIFICATION_TEMPLATE;
  }

  private async queueServiceNotification(
    serviceId: string,
    serviceName: string,
    toUsers: Parameters<CommunicationQueueService['queue']>[2],
    type: string,
    template: string,
    getContext: (
      serviceVertexId: string,
    ) => Promise<Parameters<CommunicationQueueService['queue']>[4]>,
  ): Promise<void> {
    const service = await this.collectionRepository.getCollectionById(
      'service',
      serviceId,
    );
    if (!service?.vertex) {
      throw new Error(`Service '${serviceName}' has no vertex`);
    }

    const serviceVertexId = service.vertex.toString();
    const context = await getContext(serviceVertexId);
    await this.communicationQueueService.queue(
      type,
      serviceVertexId,
      toUsers,
      template,
      context,
    );
  }

  /**
   * Queues a lifecycle notification for an action that declares a channel.
   * Package-installation actions default to the 'application-deployed' channel.
   * Each distinct service and channel is notified once per intention.
   */
  private async sendActionLifecycleCommunication(
    intention: IntentionEntity,
    action: ActionEmbeddable,
    outcome: string | undefined,
  ): Promise<boolean> {
    const channel = this.lifecycleNotificationChannel(action);
    if (!channel || !action.service.id) {
      return true;
    }

    try {
      const instanceName = this.actionUtil.instanceName(action);
      const template = await this.notificationTemplateForChannel(channel);
      await this.queueServiceNotification(
        action.service.id.toString(),
        action.service.name,
        [{
          ref: 'watch',
          value: channel,
          event: outcome,
        }],
        'intention-event-notification',
        template,
        async (serviceVertexId) => {
          let serviceInstanceUrl = ''; // Initialize service instance URL to an empty string
          if (instanceName) {
            const serviceInstanceVertex =
              await this.graphRepository.getVertexByParentIdAndName(
                'serviceInstance',
                serviceVertexId,
                instanceName,
              );

            if (serviceInstanceVertex) {
              const serviceInstance =
                await this.collectionRepository.getCollectionByVertexId(
                  'serviceInstance',
                  serviceInstanceVertex.id,
                );
              serviceInstanceUrl = serviceInstance?.url ?? '';
            }
          }

          return {
            channel,
            collectionId: action.service.id?.toString() ?? '',
            serviceName: action.service.name,
            projectName: action.service.project,
            environmentName: action.service.environment,
            outcome,
            userName: action.user.full_name ?? '<unknown>',
            intention: intention.id,
            serviceInstanceUrl,
            eventUrl: intention.event.url,
            triggerId: intention.event.trigger?.id,
          };
        },
      );
    } catch (error) {
      this.logger.error(
        `Unable to queue notification for intention ${intention.id}, channel ${channel}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return true;
  }

  /**
   * Logs the start and end of an action
   * @param req The associated request object
   * @param intention The intention containing the action
   * @param action The action to alter according to the lifecycle
   * @param outcome The outcome of the action
   * @param type Start or end of action
   * @returns Promise returning true if successfully logged and false otherwise
   */
  public async actionLifecycle(
    req: Request,
    intention: IntentionEntity,
    action: ActionEmbeddable,
    outcome: string | undefined,
    type: 'start' | 'end',
  ): Promise<boolean> {
    if (!action) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Action not found',
      });
    }
    if (
      (type === 'start' &&
        (action.lifecycle === 'started' || action.lifecycle === 'ended')) ||
        (type === 'end' && action.lifecycle === 'ended')
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal lifecycle request',
        error: `Action's current lifecycle state (${action.lifecycle}) can not do transition: ${type}`,
      });
    }
    await this.intentionRepository.setIntentionActionLifecycle(
      intention,
      action,
      outcome,
      type,
    );
    this.auditService.recordIntentionActionLifecycle(
      req,
      intention,
      action,
      type,
    );
    return true;
  }

  /**
   * Registers an artifact with an action
   * @param req The associated request object
   * @param intention The intention containing the action
   * @param action The action to register the artifact with
   * @param artifact The artifact to register
   */
  public async actionArtifactRegister(
    req: ActionGuardRequest,
    intention: IntentionEntity,
    action: ActionEmbeddable,
    artifact: ArtifactDto,
    ignoreLifecycle = false,
  ) {
    if (!ignoreLifecycle && action.lifecycle !== 'started') {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal artifact register',
        error: `Action's current lifecycle state (${action.lifecycle}) can not register artifacts`,
      });
    }
    if (
      action.artifacts &&
      action.artifacts.filter((value) => value.name === artifact.name).length >
      0
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal artifact register',
        error: `Artifact '${artifact.name}' already exists`,
      });
    }

    this.auditService.recordIntentionActionUsage(
      req,
      intention,
      action,
      {
        event: {
          action: 'artifact-register',
          category: 'configuration',
          type: 'creation',
        },
      },
      null,
      artifact,
    );
    await this.intentionRepository.addIntentionActionArtifact(
      action.trace.token,
      artifact,
    );
    return action.package?.buildGuid;
  }

  /**
   * Patches valid action with additional information
   * @param req The associated request object
   * @param intention The intention containing the action
   * @param action The action to patch
   * @param patchAction The patch
   */
  public async patchAction(
    req: ActionGuardRequest,
    intention: IntentionEntity,
    action: ActionEmbeddable,
    patchAction: ActionPatchRestDto,
  ) {
    if (action.lifecycle !== 'started') {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Illegal artifact register',
        error: `Action's current lifecycle state (${action.lifecycle}) does not allow patching actions`,
      });
    }

    const errors = await validate(patchAction, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    });
    if (errors.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Patch validation error',
        error: this.validatorUtil.buildFirstFailedPropertyErrorMsg(errors[0]),
      });
    }

    // Patch according to action
    if (action.action === 'package-build') {
      if (patchAction?.package) {
        action.package = PackageEmbeddable.merge(
          action.package ?? {},
          patchAction.package,
        );
      } else {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Nothing to patch',
          error: 'Must include json body to patch',
        });
      }
    } else if (action.action === 'package-installation') {
      if (patchAction?.cloud?.target) {
        if (!action?.cloud) {
          action.cloud = new CloudEmbeddable(new CloudObjectEmbeddable());
        }
        action.cloud.target = CloudObjectEmbeddable.merge(
          action.cloud.target,
          patchAction.cloud.target,
        );
      } else {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Nothing to patch',
          error: 'Must include json body to patch',
        });
      }
    }

    const account = intention.accountId
      ? await this.collectionRepository.getCollectionById(
          'brokerAccount',
          intention.accountId.toString(),
        )
      : null;

    await this.validateActions(intention, account);
    const actionFailures = intention.actions
      .map((action) => this.actionUtil.buildActionErrorDto(action))
      .filter((violation) => violation !== null);
    if (actionFailures.length > 0) {
      // Finalize intention due to action failures
      await this.finalizeIntention(intention, 'rejected', 'Patch failed', req);
      throw new BadRequestException({
        statusCode: 400,
        message: 'Authorization failed',
        error: actionFailures,
      });
    }

    this.auditService.recordIntentionActionUsage(
      req,
      intention,
      action,
      {
        event: {
          action: 'package-annotate',
          category: 'configuration',
          type: 'change',
        },
      },
      null,
      null,
    );
    await this.intentionRepository.addIntention(intention);

    return action;
  }

  private checkTimeToLiveBounds(ttl: number) {
    if (ttl < INTENTION_MIN_TTL_SECONDS || ttl > INTENTION_MAX_TTL_SECONDS) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'TTL out of bounds',
        error: `TTL must be between ${INTENTION_MIN_TTL_SECONDS} and ${INTENTION_MAX_TTL_SECONDS}`,
      });
    }
  }

  private createIntentionTransaction(ttl: number) {
    const startDate = new Date();
    const transaction = TransactionEmbeddable.create();
    transaction.start = startDate.toISOString();
    const expiry = startDate.valueOf() + ttl * 1000;

    return {
      transaction,
      expiry,
    };
  }

  private computeVaultEnvironment(
    action: ActionEmbeddable | ActionDto,
    envMap: EnvironmentEntityMap,
  ): ENVIRONMENT_NAMES {
    const env = this.actionUtil.environmentName(action);
    const envDto = envMap[env];
    if (
      action.vaultEnvironment === undefined &&
      envDto &&
      (envDto.name === 'production' ||
        envDto.name === 'test' ||
        envDto.name === 'development' ||
        envDto.name === 'tools')
    ) {
      return envDto.name;
    }
    return action.vaultEnvironment;
  }

  private async validateActions(
    intentionDto: IntentionEntity,
    account: BrokerAccountEntity | null,
  ): Promise<void> {
    let targetServices: string[] = [];

    const accountBoundProjects = account
      ? await this.graphRepository.getBrokerAccountServices(
          account.vertex.toString(),
        )
      : null;

    for (const action of intentionDto.actions) {
      const service = action.service.id
        ? await this.collectionRepository.getCollectionById(
            'service',
            action.service.id.toString(),
          )
        : null;

      if (service) {
        if (action.service.target) {
          const targetSearch = await this.graphRepository.getTargetServices(
            service.vertex.toString(),
          );
          targetServices = targetSearch.map((t) => t.collection.name);
        }
      }

      await this.actionService.validate(
        intentionDto,
        action,
        account,
        accountBoundProjects,
        targetServices,
        account ? !!account?.requireProjectExists : true,
        account ? !!account?.requireServiceExists : true,
      );
    }
  }

  onModuleInit(): void {
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.INTENTION_EXPIRY,
      CronExpression.EVERY_MINUTE,
      () => this.handleIntentionExpiry(),
    );
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.TRANSIENT_CLEANUP,
      CronExpression.EVERY_HOUR,
      () => this.handleTransientCleanup(),
    );
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.REJECTED_CLEANUP,
      CronExpression.EVERY_HOUR,
      () => this.handleRejectedCleanup(),
    );
  }

  @CreateRequestContext()
  private async handleIntentionExpiry() {
    try {
      const expiredIntentionArr =
        await this.intentionRepository.findExpiredIntentions();
      for (const intention of expiredIntentionArr) {
        await this.finalizeIntention(intention, 'unknown', 'TTL expiry');
      }
    } catch (error) {
      this.logger.error(
        `Failed to handle intention expiry: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @CreateRequestContext()
  private async handleTransientCleanup() {
    try {
      await this.intentionRepository.cleanupTransient(INTENTION_TRANSIENT_TTL_MS);
    } catch (error) {
      this.logger.error(
        `Failed to handle transient cleanup: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @CreateRequestContext()
  private async handleRejectedCleanup() {
    try {
      await this.intentionRepository.cleanupRejected(INTENTION_REJECTED_TTL_MS);
    } catch (error) {
      this.logger.error(
        `Failed to handle rejected cleanup: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async getAccountFromRegistry(registryJwt: JwtRegistryEntity) {
    if (!registryJwt) {
      return null;
    }
    return this.collectionRepository.getCollectionById(
      'brokerAccount',
      registryJwt.accountId.toString(),
    );
  }

  private async getAccount(accountId: string) {
    if (!accountId) {
      return null;
    }
    return this.collectionRepository.getCollectionById(
      'brokerAccount',
      accountId,
    );
  }

  private async convertUserDtoToEmbed(
    user: UserDto,
    accountEntity: BrokerAccountEntity,
  ): Promise<UserEmbeddable> {
    try {
      return await this.intentionUtilService.convertUserDtoToEmbed(
        user,
        accountEntity,
      );
    } catch (error) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'User not found',
        error:
          'Please check if user details in intention are correct. If an alias is used, ensure it exists in the system.',
        data: user,
      });
    }
  }
}
