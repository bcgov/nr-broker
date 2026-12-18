import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  MessageEvent,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Request,
  Response,
  Sse,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  Response as ExpressResponse,
  Request as ExpressRequest,
} from 'express';
import { ApiBearerAuth, ApiOAuth2, ApiQuery } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import delve from 'dlv';
import {
  OAUTH2_CLIENT_MAP_GUID,
  REDIS_PUBSUB,
  DAYS_10_IN_SECONDS,
} from '../constants';
import { DAYS_365_IN_SECONDS } from './dto/broker-account-token-generate-query.dto';
import { CollectionService } from './collection.service';
import { BrokerOidcAuthGuard } from '../auth/broker-oidc-auth.guard';
import { BrokerJwtAuthGuard } from '../auth/broker-jwt-auth.guard';
import { BrokerCombinedAuthGuard } from '../auth/broker-combined-auth.guard';
import { AccountService } from './account.service';
import {
  RequireAnyOf,
  allowGlobalActions,
  allowGraphPermission,
  allowTeamRoleManageForTeam,
} from '../require.decorator';
import { UserRolesDto } from './dto/user-roles.dto';
import { AccountPermission } from '../account-permission.decorator';
import { CollectionSearchQuery } from './dto/collection-search-query.dto';
import { UserCollectionService } from './user-collection.service';
import { CollectionNames } from '../persistence/dto/collection-dto-union.type';
import { PersistenceCacheKey } from '../persistence/persistence-cache-key.decorator';
import { PersistenceCacheInterceptor } from '../persistence/persistence-cache.interceptor';
import {
  PERSISTENCE_CACHE_KEY_CONFIG,
  PERSISTENCE_CACHE_KEY_SYNC_QUEUE_CONFIG,
} from '../persistence/persistence.constants';
import { BrokerAccountTokenGenerateQuery } from './dto/broker-account-token-generate-query.dto';
import { RedisService } from '../redis/redis.service';
import { JwtRegistryDto } from '../persistence/dto/jwt-registry.dto';
import { UserBaseDto } from '../persistence/dto/user.dto';
import { SyncCollectionQuery } from './dto/sync-collection-query.dto';
import { ParseObjectIdPipe } from '../util/parse-objectid.pipe';
import { CollectionSyncService } from './collection-sync.service';
import { normalizeCollectionName } from '../persistence/dto/collection-name.util';
import { CollectionValues } from '../persistence/entity/collection-entity-union.type';
import { RequireGlobalAction } from '../require.decorator';

@Controller({
  path: 'collection',
  version: '1',
})
export class CollectionController {
  constructor(
    private readonly accountService: AccountService,
    private readonly service: CollectionService,
    private readonly redis: RedisService,
    private readonly collectionSyncService: CollectionSyncService,
    private readonly userCollectionService: UserCollectionService,
  ) {}

  /**
   * The set of tags for this collection
   */
  @Get(':collection/tags')
  @UseGuards(BrokerCombinedAuthGuard)
  async getCollectionTags(@Param('collection') collection: string) {
    return this.service.getCollectionTags(this.parseCollectionApi(collection));
  }

  /**
   * Logged in user with roles
   */
  @Get('user/self')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiOAuth2(['openid', 'profile'])
  async user(@Request() req: ExpressRequest): Promise<UserRolesDto> {
    return await this.userCollectionService.extractUserFromRequest(req);
  }

  /**
   * GitHub account link return endpoint
   */
  @Get('/user/link-github')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  async linkGithub(
    @Query('code') code: string,
    @Query('state') state: string,
    @Request() req: ExpressRequest,
    @Response() res: ExpressResponse,
  ) {
    try {
      const user = await this.userCollectionService.linkGithub(
        req,
        state,
        code,
      );
      res.redirect(`/browse/user/${user.id}`);
    } catch (e) {
      const message = 'Problem linking GitHub account';
      let errorDetail =
        e instanceof Error ? encodeURIComponent(e.message) : '';
      if (e instanceof HttpException) {
        const response = e.getResponse();
        if (typeof response === 'object' && response !== null) {
          const error = (response as any).error;
          if (error) {
            errorDetail += `: ${error}`;
          }
        }
      }
      res.redirect(
        `/error?code=400&message=${encodeURIComponent(message)}${errorDetail ? `&error=${errorDetail}` : ''}`,
      );
    }
  }

  /**
   * Upsert user information
   */
  @Post('user/import')
  @UseGuards(BrokerCombinedAuthGuard)
  @RequireGlobalAction('collection:user:import')
  @AccountPermission('enableUserImport')
  @ApiBearerAuth()
  @UsePipes(
    new ValidationPipe({
      transform: true,
    }),
  )
  async userImport(
    @Request() req: ExpressRequest,
    @Body() userDto: UserBaseDto,
  ): Promise<void> {
    await this.userCollectionService.upsertUser(req, userDto);
  }

  @Get(['config', 'config/entities'])
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @PersistenceCacheKey(PERSISTENCE_CACHE_KEY_CONFIG)
  @UseInterceptors(PersistenceCacheInterceptor)
  getCollectionConfig() {
    return this.service.getCollectionConfig();
  }

  @Get('config/sync-queue')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @PersistenceCacheKey(PERSISTENCE_CACHE_KEY_SYNC_QUEUE_CONFIG)
  @UseInterceptors(PersistenceCacheInterceptor)
  getSyncQueueConfig() {
    return this.service.getSyncQueueConfig();
  }

  @Get('broker-account/:id/token')
  @UseGuards(BrokerOidcAuthGuard)
  async getAccounts(@Param('id') id: string) {
    return this.accountService.getRegisteryJwts(id) as unknown as Promise<
      JwtRegistryDto[]
    >;
  }

  /**
   * Queue user sync for a team by vertex id after membership changes
   */
  @Post('team/:id/sync-users')
  @RequireAnyOf(
    allowGlobalActions('collection:sync'),
    allowTeamRoleManageForTeam(),
    allowGraphPermission({
      graphObjectType: 'vertex',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async syncTeamUsers(
    @Param('id', new ParseObjectIdPipe()) id: string,
  ): Promise<void> {
    await this.collectionSyncService.refreshTeamUsersByVertex(id);
  }

  @Post(':collection/:id/sync')
  @RequireAnyOf(
    allowGlobalActions('collection:sync'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollectionFromParamKey: 'collection',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @UsePipes(new ValidationPipe({ transform: true }))
  async syncCollection(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Query() syncQuery: SyncCollectionQuery,
  ): Promise<CollectionValues[] | void> {
    if (!syncQuery.queue && !syncQuery.type) {
      throw new BadRequestException(
        'Sync query requires either queue or type',
      );
    }

    if (syncQuery.type) {
      return await this.collectionSyncService.refreshByType(
        this.parseCollectionApi(collection),
        id,
        syncQuery.type,
        syncQuery.dryRun ?? false,
      );
    }

    return await this.collectionSyncService.refresh(
      this.parseCollectionApi(collection),
      id,
      syncQuery.queue,
      syncQuery.dryRun ?? false,
    );
  }

  @Post('broker-account/:id/token')
  @RequireAnyOf(
    allowGlobalActions('collection:broker-account:token:generate'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollection: 'brokerAccount',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiQuery({
    name: 'expiration',
    required: true,
    description: 'Expiration days in seconds',
  })
  @UsePipes(new ValidationPipe({ transform: true }))
  async generateAccountToken(
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Query() genQuery: BrokerAccountTokenGenerateQuery,
    @Request() req: ExpressRequest,
  ) {
    return this.accountService.generateAccountToken(
      req,
      id,
      genQuery.expiration,
      genQuery.patch ?? false,
      genQuery.syncSecrets ?? false,
      delve((req.user as any).userinfo, OAUTH2_CLIENT_MAP_GUID),
      false,
    );
  }

  @Delete('broker-account/:id/token')
  @RequireAnyOf(
    allowGlobalActions('collection:broker-account:token:revoke'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollection: 'brokerAccount',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async revokeAccountToken(
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Request() req: ExpressRequest,
  ): Promise<void> {
    return this.accountService.revokeAccountToken(
      req,
      id,
      delve((req.user as any).userinfo, OAUTH2_CLIENT_MAP_GUID),
    );
  }

  @Post('broker-account/:id/usage')
  @RequireAnyOf(
    allowGlobalActions('collection:broker-account:usage:view'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollection: 'brokerAccount',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async getTokenUsage(
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Query('rangeCount') rangeCount: number = 48,
  ) {
    return this.accountService.getUsage(id, rangeCount);
  }

  @Post('broker-account/renewal')
  @UseGuards(BrokerJwtAuthGuard)
  @ApiBearerAuth()
  @UsePipes(new ValidationPipe({ transform: true }))
  async provisionRenewalToken(
    @Request() request: ExpressRequest,
    @Query('ttl') ttl: number = DAYS_10_IN_SECONDS,
  ) {
    if (isNaN(ttl)) ttl = DAYS_10_IN_SECONDS;
    ttl = Math.min(ttl, DAYS_365_IN_SECONDS);
    return this.accountService.renewToken(request, ttl, true);
  }

  @Sse('broker-account/events')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  tokenUpdatedEvents(): Observable<MessageEvent> {
    return this.redis.getEventSource(REDIS_PUBSUB.BROKER_ACCOUNT_TOKEN);
  }

  @Get('service/:id/details')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  async getServiceDetails(@Param('id', new ParseObjectIdPipe()) id: string) {
    return this.service.getServiceDetails(id);
  }

  @Get('service/:id/secure')
  @RequireAnyOf(
    allowGlobalActions('collection:service:secure:view'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollection: 'service',
      graphIdFromParamKey: 'id',
      permission: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async getServiceSecureInfo(@Param('id', new ParseObjectIdPipe()) id: string) {
    return this.service.getServiceSecureInfo(id);
  }

  @Get('service-instance/:id/details')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  async getServiceInstanceDetails(
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.service.getServiceInstanceDetails(id);
  }

  @Get(':collection')
  @UseGuards(BrokerCombinedAuthGuard)
  async getCollectionByVertexId(
    @Param('collection') collection: string,
    @Query('vertex') vertexId: string,
  ) {
    return this.service.getCollectionByVertexId(
      this.parseCollectionApi(collection),
      vertexId,
    );
  }

  @Get(':collection/:id')
  @UseGuards(BrokerCombinedAuthGuard)
  async getCollectionById(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.service.getCollectionById(
      this.parseCollectionApi(collection),
      id,
    );
  }

  @Get(':collection/:id/combo')
  @UseGuards(BrokerCombinedAuthGuard)
  async getCollectionComboById(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.service.getCollectionComboById(
      this.parseCollectionApi(collection),
      id,
    );
  }

  @Post(':collection/:id/tags/:tag')
  @RequireAnyOf(
    allowGlobalActions('collection:tag:edit'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollectionFromParamKey: 'collection',
      graphIdFromParamKey: 'id',
      permission: 'update',
      sudoMaskKey: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async addTagToCollection(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Param('tag') tag: string,
  ) {
    return this.service.addTagToCollectionById(
      this.parseCollectionApi(collection),
      id,
      tag,
    );
  }

  @Put(':collection/:id/tags')
  @RequireAnyOf(
    allowGlobalActions('collection:tag:edit'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollectionFromParamKey: 'collection',
      graphIdFromParamKey: 'id',
      permission: 'update',
      sudoMaskKey: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async setTagsOnCollection(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Body() tags: string[],
  ) {
    return this.service.setTagsOnCollection(
      this.parseCollectionApi(collection),
      id,
      tags,
    );
  }

  @Delete(':collection/:id/tags/:tag')
  @RequireAnyOf(
    allowGlobalActions('collection:tag:edit'),
    allowGraphPermission({
      graphObjectType: 'collection',
      graphObjectCollectionFromParamKey: 'collection',
      graphIdFromParamKey: 'id',
      permission: 'update',
      sudoMaskKey: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  async deleteTagFromCollection(
    @Param('collection') collection: string,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Param('tag') tag: string,
  ) {
    return this.service.deleteTagFromCollectionById(
      this.parseCollectionApi(collection),
      id,
      tag,
    );
  }

  @Post(':collection/search')
  @UseGuards(BrokerCombinedAuthGuard)
  @UsePipes(new ValidationPipe({ transform: true }))
  @ApiQuery({
    name: 'upstreamVertex',
    required: false,
  })
  @ApiQuery({
    name: 'downstreamVertex',
    required: false,
  })
  @ApiQuery({
    name: 'includeRestricted',
    required: false,
  })
  @ApiQuery({
    name: 'vertexId',
    required: false,
  })
  @ApiQuery({
    name: 'q',
    required: false,
  })
  @ApiQuery({
    name: 'tags',
    required: false,
    isArray: true,
  })
  @ApiQuery({
    name: 'sort',
    required: false,
  })
  @ApiQuery({
    name: 'dir',
    required: false,
  })
  @ApiQuery({
    name: 'offset',
    required: false,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
  })
  @ApiQuery({
    name: 'id',
    required: false,
  })
  async searchCollection(
    @Param('collection') collection: string,
    @Query() query: CollectionSearchQuery,
  ) {
    return this.service.searchCollection(
      this.parseCollectionApi(collection),
      query.q,
      query.tags,
      query.upstreamVertex,
      query.downstreamVertex,
      query.includeRestricted,
      query.id,
      query.vertexId,
      query.sort,
      query.dir,
      query.offset,
      query.limit,
    );
  }

  @Post(':collection/export')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiQuery({
    name: 'fields',
    required: false,
    isArray: true,
  })
  async exportCollection(
    @Param('collection') collection: string,
    @Query('fields')
    fields: string[] | string | undefined,
  ) {
    // Normalize fields to always be an array
    const fieldArray =
      fields === undefined || fields === null
        ? undefined
        : Array.isArray(fields)
          ? fields
          : [fields];
    return this.service.exportCollection(
      this.parseCollectionApi(collection),
      fieldArray,
    );
  }

  @Post(':collection/unique/:key/:value')
  @UseGuards(BrokerCombinedAuthGuard)
  @UsePipes(new ValidationPipe({ transform: true }))
  async doUniqueKeyCheck(
    @Param('collection') collection: string,
    @Param('key') key: string,
    @Param('value') value: string,
  ) {
    return this.service.doUniqueKeyCheck(
      this.parseCollectionApi(collection),
      key,
      value,
    );
  }

  private parseCollectionApi(collection: string): CollectionNames {
    const collectionName = normalizeCollectionName(collection);
    if (!collectionName) {
      throw new NotFoundException();
    }
    return collectionName;
  }
}
