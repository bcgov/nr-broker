import { createHmac, createSign, randomUUID } from 'node:crypto';
import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { CreateRequestContext } from '@mikro-orm/decorators/legacy';
import { Request } from 'express';
import { CronExpression } from '@nestjs/schedule';
import { plainToInstance } from 'class-transformer';
import { catchError, lastValueFrom, of, switchMap } from 'rxjs';
import ejs from 'ejs';

import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import { SystemRepository } from '../persistence/interfaces/system.repository';
import { JwtRegistryEntity } from '../persistence/entity/jwt-registry.entity';
import { BrokerJwtDto } from '../auth/broker-jwt.dto';
import {
  OPENSEARCH_INDEX_BROKER_AUDIT,
  JWT_GENERATE_BLOCK_GRACE_PERIOD,
  MILLISECONDS_IN_SECOND,
  VAULT_KV_APPS_MOUNT,
  REDIS_PUBSUB,
  VAULT_KV_APPS_TOOLS_PATH_TPL,
  BULL_LEADER_JOBS,
  BROKER_URL,
} from '../constants';
import { DAYS_365_IN_SECONDS } from './dto/broker-account-token-generate-query.dto';
import { AuditService } from '../audit/audit.service';
import { CommunicationQueueService } from '../communication/communication-queue.service';
import { OpensearchService } from '../aws/opensearch.service';
import { DateUtil, INTERVAL_HOUR_MS } from '../util/date.util';
import { BrokerAccountEntity } from '../persistence/entity/broker-account.entity';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { CollectionNameEnum } from '../persistence/dto/collection-dto-union.type';
import { RedisService } from '../redis/redis.service';
import { VaultService } from '../vault/vault.service';
import { JwtKeyService } from '../auth/jwt-key.service';
import { ServiceDto } from '../persistence/dto/service.dto';
import { ProjectDto } from '../persistence/dto/project.dto';
import { SyncType } from '../persistence/dto/sync-queue-config.dto';
import { HistogramSeriesDto } from './dto/histogram-series.dto';
import { CollectionSyncService } from './collection-sync.service';
import { BrokerTokenUtil } from '../util/broker-token.util';
import { BullService } from '../bull/bull.service';

export class TokenCreateDTO {
  token: string;
}

@Injectable()
export class AccountService implements OnModuleInit {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly auditService: AuditService,
    private readonly communicationQueueService: CommunicationQueueService,
    private readonly opensearchService: OpensearchService,
    private readonly jwtKeyService: JwtKeyService,
    private readonly vaultService: VaultService,
    private readonly redisService: RedisService,
    private readonly graphRepository: GraphRepository,
    private readonly collectionRepository: CollectionRepository,
    private readonly systemRepository: SystemRepository,
    private readonly dateUtil: DateUtil,
    private readonly collectionSyncService: CollectionSyncService,
    private readonly brokerTokenUtil: BrokerTokenUtil,
    private readonly bullService: BullService,
    private readonly orm: MikroORM,
  ) {}

  async getRegisteryJwts(accountId: string): Promise<JwtRegistryEntity[]> {
    return this.systemRepository.getRegisteryJwts(accountId);
  }

  async getUsage(
    id: string,
    rangeCount: number,
    calendarInterval: 'hour' = 'hour',
  ): Promise<HistogramSeriesDto> {
    const account = await this.collectionRepository.getCollectionById(
      'brokerAccount',
      id,
    );
    if (!account || rangeCount <= 0) {
      throw new Error();
    }
    const now = Date.now();
    const index = this.dateUtil.computeIndex(
      OPENSEARCH_INDEX_BROKER_AUDIT,
      new Date(now - INTERVAL_HOUR_MS * rangeCount),
      new Date(now),
    );

    return this.opensearchService
      .search(index, {
        size: 0,
        query: {
          bool: {
            must: [
              {
                match_phrase: {
                  'event.action': 'intention-open',
                },
              },
              {
                match_phrase: {
                  'auth.client_id': account.clientId,
                },
              },
              {
                range: {
                  '@timestamp': {
                    gte: `now-${rangeCount}h`,
                  },
                },
              },
            ],
          },
        },
        aggs: {
          logs_per_hour: {
            date_histogram: {
              field: '@timestamp',
              calendar_interval: calendarInterval,
              min_doc_count: 0,
            },
            aggs: {
              response_codes: {
                terms: {
                  field: 'event.outcome',
                  size: 4,
                },
              },
            },
          },
        },
      })
      .then((response) => {
        const result = JSON.parse(response.data);
        if (!result?.aggregations?.logs_per_hour?.buckets) {
          throw new BadRequestException({
            statusCode: 400,
            message: 'No buckets found',
          });
        }
        return this.transformForEcharts(result);
      });
  }

  private transformForEcharts(osResponse): HistogramSeriesDto {
    const buckets = osResponse.aggregations.logs_per_hour.buckets;

    // Collect all possible response codes across all hours
    const allStatuses: Set<string> = buckets.reduce((set, b) => {
      b.response_codes.buckets.forEach((rc) => set.add(rc.key));
      return set;
    }, new Set());

    const statusList = Array.from(allStatuses);

    // Initialize series object: { success: [], failure: [], ... }
    const series = statusList.reduce((obj, status) => {
      obj[status] = [];
      return obj;
    }, {});

    const timestamps = [];

    buckets.forEach((bucket) => {
      timestamps.push(bucket.key_as_string);

      // Build a map for fast lookup of counts in this bucket
      const map = bucket.response_codes.buckets.reduce((m, rc) => {
        m[rc.key] = rc.doc_count;
        return m;
      }, {});

      // Push either the value or 0 for each status
      statusList.forEach((status) => {
        series[status].push(map[status] ?? 0);
      });
    });

    return {
      timestamps,
      series,
    };
  }

  async generateAccountToken(
    req: any,
    id: string,
    expirationInSeconds: number,
    patchVault: boolean,
    syncSecrets: boolean,
    creatorGuid: string,
    autoRenew: boolean,
  ): Promise<TokenCreateDTO> {
    if (expirationInSeconds > DAYS_365_IN_SECONDS) {
      throw new BadRequestException({
        statusCode: 400,
        message: `Token expiration must not exceed ${DAYS_365_IN_SECONDS} seconds (365 days)`,
      });
    }
    const ISSUED_AT = Math.floor(Date.now() / MILLISECONDS_IN_SECOND);

    const account = await this.collectionRepository.getCollectionById(
      'brokerAccount',
      id,
    );
    if (!account) {
      throw new Error();
    }

    const user = await this.collectionRepository.getCollectionByKeyValue(
      'user',
      'guid',
      creatorGuid,
    );

    if (!user && !autoRenew) {
      throw new Error();
    }

    const creatorId = user ? user.id.toString() : creatorGuid;
    const message = autoRenew
      ? `Token renewed for ${account.name} (${account.clientId}) by API call`
      : `Token generated for ${account.name} (${account.clientId}) by ${user.name} <${user.email}>`;

    const payload = {
      iss: BROKER_URL,
      sub: account.clientId,
      aud: 'nr-broker',
      client_id: account.clientId,
      account_name: account.name,
      exp: ISSUED_AT + expirationInSeconds,
      iat: ISSUED_AT,
      nbf: ISSUED_AT,
      jti: randomUUID(),
    };

    const signingKey = this.jwtKeyService.getSigningKey();
    const useRS256 = !!signingKey;

    const header: Record<string, string> = {
      alg: useRS256 ? 'RS256' : 'HS256',
      typ: 'JWT',
    };
    if (useRS256) {
      header.kid = signingKey.kid;
    }

    const headerStr = Buffer.from(JSON.stringify(header), 'utf8').toString(
      'base64url',
    );
    const payloadStr = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );

    let signature: string;
    if (useRS256) {
      const signer = createSign('RSA-SHA256');
      signer.update(headerStr + '.' + payloadStr);
      signature = signer.sign(signingKey.privateKey, 'base64url');
    } else {
      const jwtSecret = process.env['JWT_SECRET'];
      if (!jwtSecret) {
        this.logger.error('JWT_SECRET environment variable not configured for HS256 fallback');
        throw new ServiceUnavailableException({
          statusCode: 503,
          message: 'JWT signing key not configured',
        });
      }
      const hmac = createHmac('sha256', jwtSecret);
      hmac.update(headerStr + '.' + payloadStr);
      signature = hmac.digest('base64url');
    }

    const token = `${headerStr}.${payloadStr}.${signature}`;
    await this.systemRepository.addJwtToRegister(id, payload, creatorId);
    if (patchVault) {
      await this.addTokenToAccountServices(token, account);
    }
    if (
      syncSecrets &&
      (await this.collectionSyncService.isSyncTypeEnabledForCollection(
        'brokerAccount',
        SyncType.SECRETS,
      ))
    ) {
      try {
        await this.refresh(account.id.toString());
      } catch (error) {
        // Continue - this.refresh() audit failures
      }
    }
    this.auditService.recordAccountTokenLifecycle(
      req,
      payload,
      message,
      'creation',
      'success',
      ['token', 'generated'],
    );

    this.redisService.publish(REDIS_PUBSUB.BROKER_ACCOUNT_TOKEN, {
      data: {
        clientId: account.clientId,
      },
    });

    return {
      token,
    };
  }

  async renewToken(
    request: Request,
    ttl: number,
    autoRenew: boolean,
  ): Promise<TokenCreateDTO> {
    const brokerJwt = plainToInstance(BrokerJwtDto, request.user);
    const registryJwt = await this.systemRepository.getRegisteryJwtByClaimJti(
      brokerJwt.jti,
    );
    if (registryJwt && registryJwt.blocked) {
      // JWT should by in block list anyway
      throw new BadRequestException({
        statusCode: 400,
        message: 'Authorization failed',
        error: [],
      });
    }
    const user = await this.collectionRepository.getCollectionById(
      'user',
      registryJwt.createdUserId.toString(),
    );

    let creatorId: string;
    if (user) creatorId = user.guid;
    else {
      creatorId = randomUUID().replace(/-/g, '').substring(0, 12);
    }

    return this.generateAccountToken(
      request,
      registryJwt.accountId.toString(),
      ttl,
      false,
      false,
      creatorId,
      autoRenew,
    );
  }

  async revokeAccountToken(
    request: Request,
    id: string,
    creatorGuid: string,
  ): Promise<void> {
    // Get all active tokens for this account
    const registryJwts = await this.systemRepository.getRegisteryJwts(id);

    // Block each token by its JTI
    for (const registryJwt of registryJwts) {
      if (!registryJwt.blocked) {
        await this.systemRepository.blockJwtByJti(registryJwt.claims.jti);
      }
    }

    // Get account info for audit logging
    const account = await this.getBrokerAccount(id);
    if (account) {
      const user = await this.collectionRepository.getCollectionByKeyValue(
        'user',
        'guid',
        creatorGuid,
      );

      const message = user
        ? `All tokens revoked for ${account.name} (${account.clientId}) by ${user.name} <${user.email}>`
        : `All tokens revoked for ${account.name} (${account.clientId})`;

      // Audit the revocation
      this.auditService.recordAccountTokenLifecycle(
        request,
        { client_id: account.clientId, jti: 'multiple' },
        message,
        'deletion',
        'success',
        ['token', 'revoked'],
      );

      // Publish event to notify clients
      this.redisService.publish(REDIS_PUBSUB.BROKER_ACCOUNT_TOKEN, {
        data: {
          clientId: account.clientId,
        },
      });
    }
  }

  async addTokenToAccountServices(token: string, account: BrokerAccountEntity) {
    const downstreamServices =
      await this.graphRepository.getDownstreamVertex<ServiceDto>(
        account.vertex.toString(),
        CollectionNameEnum.service,
        1,
      );
    for (const service of downstreamServices) {
      const serviceName = service.collection.name;
      const projectDtoArr =
        await this.graphRepository.getUpstreamVertex<ProjectDto>(
          service.collection.vertex.toString(),
          CollectionNameEnum.project,
          ['component'],
        );
      if (projectDtoArr.length !== 1) {
        // Could not uniquely identify the project -- skip
        continue;
      }
      const projectName = projectDtoArr[0].collection.name;
      try {
        await this.addTokenToServiceTools(projectName, serviceName, {
          [this.brokerTokenUtil.getVaultKey(account.clientId)]: token,
        });
      } catch (err) {
        // Log?
      }
    }
  }

  async addTokenToServiceTools(
    projectName: string,
    serviceName: string,
    data: any,
  ) {
    const path = ejs.render(VAULT_KV_APPS_TOOLS_PATH_TPL, {
      projectName,
      serviceName,
    });
    return lastValueFrom(
      this.vaultService.getKvSubkeys(VAULT_KV_APPS_MOUNT, path).pipe(
        catchError((err) => {
          if (err.response.status === 404) {
            // Not found... so secret doc should be created rather than patched
            return of(null);
          }
        }),
        switchMap((subkeys) => {
          if (subkeys) {
            return this.vaultService.patchKv(VAULT_KV_APPS_MOUNT, path, data);
          } else {
            return this.vaultService.postKv(VAULT_KV_APPS_MOUNT, path, data);
          }
        }),
      ),
    );
  }

  /**
   * Return the broker account entity by ID
   * @param id The account ID
   * @returns The broker account entity
   */
  private async getBrokerAccount(id: string) {
    const account = await this.collectionRepository.getCollectionById(
      'brokerAccount',
      id,
    );
    return account;
  }

  /**
   * Test if the account is not null and if GitHub is enabled. Will throw error and log audit messages if not.
   * @param id The account id (for logging purposes)
   * @param account The account entity
   */
  private async doSyncPreflight(id: string, account: BrokerAccountEntity) {
    if (!account) {
      const message = `Account with ID ${id} not found`;
      this.auditService.recordGraphSync('info', 'failure', message);
      throw new NotFoundException(message);
    }

    const queueEnabled =
      await this.collectionSyncService.isSyncTypeEnabledForCollection(
        'brokerAccount',
        SyncType.SECRETS,
      );
    if (!queueEnabled) {
      this.auditService.recordGraphSync(
        'info',
        'failure',
        'Broker account secret sync type is not enabled',
      );
      throw new ServiceUnavailableException();
    }
  }

  async refresh(id: string): Promise<void> {
    // Do pre-checks to ensure the account exists
    const account = await this.getBrokerAccount(id);
    await this.doSyncPreflight(id, account);

    // Queue sync via the generic collection sync orchestrator
    await this.collectionSyncService.refreshByType(
      'brokerAccount',
      id,
      SyncType.SECRETS,
    );
  }

  onModuleInit(): void {
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.JWT_LIFECYCLE,
      CronExpression.EVERY_MINUTE,
      () => this.runJwtLifecycle(),
    );
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.JWT_EXPIRATION_NOTIFICATION,
      CronExpression.EVERY_HOUR,
      () => this.runJwtExpirationNotification(),
    );
    this.bullService.registerLeaderJob(
      BULL_LEADER_JOBS.SEND_JWT_EXPIRATION_NOTIFICATION,
      CronExpression.EVERY_DAY_AT_1AM,
      () => this.sendJwtExpirationNotification(),
    );
  }

  @CreateRequestContext()
  private async runJwtLifecycle() {
    try {
      const CURRENT_TIME_MS = Date.now();
      const CURRENT_TIME_S = Math.floor(CURRENT_TIME_MS / MILLISECONDS_IN_SECOND);

      const expiredJwtArr =
        await this.systemRepository.findExpiredRegistryJwts(CURRENT_TIME_S);
      for (const expiredJwt of expiredJwtArr) {
        await this.systemRepository.deleteRegistryJwt(expiredJwt);
      }

      const groupedAccounts =
        await this.systemRepository.groupRegistryByAccountId();

      for (const account of groupedAccounts) {
        const count = account.jti.length;
        const expireTime =
          account.createdAt[count - 1].valueOf() +
          JWT_GENERATE_BLOCK_GRACE_PERIOD;
        const accountCollection =
          await this.collectionRepository.getCollectionById(
            'brokerAccount',
            account._id.accountId.toString(),
          );
        for (let i = 0; i < count; i++) {
          if (account.blocked[i]) {
            continue;
          }

          if (!accountCollection) {
            await this.systemRepository.blockJwtByJti(account.jti[i]);
            continue;
          }

          if (i <= count - 3) {
            await this.systemRepository.blockJwtByJti(account.jti[i]);
          } else if (i == count - 2 && expireTime < CURRENT_TIME_MS) {
            await this.systemRepository.blockJwtByJti(account.jti[i]);
          }
        }
      }
    } catch (error) {
      this.logger.error(
        `Failed to run JWT lifecycle: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @CreateRequestContext()
  private async runJwtExpirationNotification() {
    try {
      const CURRENT_TIME_MS = Date.now();
      const CURRENT_TIME_S = Math.floor(CURRENT_TIME_MS / MILLISECONDS_IN_SECOND);

      const expiredJwtArr = await this.systemRepository.findExpiredRegistryJwts(
        CURRENT_TIME_S + 60 * 60 * 24 * 7,
      );

      for (const expiredJwt of expiredJwtArr) {
        if (expiredJwt.blocked) {
          continue;
        }
        const account = await this.collectionRepository.getCollectionById(
          'brokerAccount',
          expiredJwt.accountId.toString(),
        );

        this.auditService.recordAccountTokenLifecycle(
          null,
          expiredJwt.claims,
          `Token will expire soon for ${account.name} (${expiredJwt.claims.client_id})`,
          'info',
          'success',
          ['token', 'warning', 'expiry'],
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to run JWT expiration notification: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  @CreateRequestContext()
  private async sendJwtExpirationNotification() {
    try {
      const CURRENT_TIME_MS = Date.now();
      const CURRENT_TIME_S = Math.floor(CURRENT_TIME_MS / MILLISECONDS_IN_SECOND);

      const expiredJwtArr = await this.systemRepository.findExpiredRegistryJwts(
        CURRENT_TIME_S + 60 * 60 * 24 * 7,
      );

      for (const expiredJwt of expiredJwtArr) {
        if (expiredJwt.blocked) {
          continue;
        }
        const timeUntilExpiration = expiredJwt.claims.exp - CURRENT_TIME_S;
        const daysUntilExpiration = Math.floor(
          timeUntilExpiration / (60 * 60 * 24),
        );
        if (![7, 3, 2, 1].includes(daysUntilExpiration)) {
          continue;
        }

        const account = await this.collectionRepository.getCollectionById(
          'brokerAccount',
          expiredJwt.accountId.toString(),
        );
        if (!account) {
          continue;
        }

        const lastUsedAt = expiredJwt.lastUsedAt;
        const expirationDate = new Date(expiredJwt.claims.exp * 1000);

        const context = {
          accountName: account.name,
          clientId: expiredJwt.claims.client_id,
          collectionId: account.id.toString(),
          daysUntilExpiration: daysUntilExpiration,
          expirationDisplay: this.dateUtil.toLocaleDateString(expirationDate),
          lastUsedAt: lastUsedAt,
          lastUsedDisplay: lastUsedAt
            ? this.dateUtil.toLocaleDateString(lastUsedAt)
            : 'Never used',
        };

        const alertKey = `${expiredJwt.claims.jti}:${expiredJwt.claims.exp}:${daysUntilExpiration}`;
        // A threshold lasts 24 hours. Keep its deduplication key even after
        // the worker completes and removes the notification job.
        const alertTtl = 24 * INTERVAL_HOUR_MS;

        await this.communicationQueueService.queue(
          'token-expiration-alert',
          account.vertex.toString(),
          [
            { ref: 'upstream', value: ['lead-developer', 'full-access'] },
            { ref: 'upstream', value: 'owner', optional: true },
          ],
          'token-expiration-alert',
          context,
          { id: `token-expiration-alert:${alertKey}`, ttl: alertTtl },
        );

        if (daysUntilExpiration === 7) {
          await this.communicationQueueService.queue(
            'token-expiration-owner',
            account.vertex.toString(),
            [
              { ref: 'upstream', value: 'owner' },
            ],
            'token-expiration-owner',
            context,
            { id: `token-expiration-owner:${alertKey}`, ttl: alertTtl },
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `Failed to send JWT expiration notification: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
