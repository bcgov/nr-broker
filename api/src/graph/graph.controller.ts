import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Post,
  Put,
  Query,
  MessageEvent,
  Req,
  Sse,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiBearerAuth, ApiBody, ApiQuery } from '@nestjs/swagger';
import { interval, merge, Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { RequireGlobalAction } from '../require.decorator';

import { GraphService } from './graph.service';
import { OpensearchSyncService } from './sync/opensearch-sync.service';
import { RedisService } from '../redis/redis.service';
import { BrokerOidcAuthGuard } from '../auth/broker-oidc-auth.guard';
import { BrokerCombinedAuthGuard } from '../auth/broker-combined-auth.guard';
import { EdgeInsertDto } from '../persistence/dto/edge.dto';
import { ProvenanceType } from '../persistence/dto/provenance.dto';
import { VertexInsertDto } from '../persistence/dto/vertex.dto';
import {
  RequireAnyOf,
  allowAlternateGlobalActionForBodyValue,
  allowAlternateGlobalActionForUnconnectedTarget,
  allowGlobalActions,
  allowGraphPermission,
  allowTeamRoleManageForEdge,
} from '../require.decorator';
import {
  CollectionDtoUnion,
  CollectionNames,
} from '../persistence/dto/collection-dto-union.type';
import { PersistenceCacheInterceptor } from '../persistence/persistence-cache.interceptor';
import { PersistenceCacheKey } from '../persistence/persistence-cache-key.decorator';
import { PersistenceCacheSuffix } from '../persistence/persistence-cache-suffix.decorator';
import { GraphTypeaheadQuery } from './dto/graph-typeahead-query.dto';
import { PERSISTENCE_CACHE_KEY_GRAPH } from '../persistence/persistence.constants';
import { REDIS_PUBSUB, SSE_HEARTBEAT_INTERVAL_MS } from '../constants';
import { ParseObjectIdPipe } from '../util/parse-objectid.pipe';
import { GraphTeamUserPermissionDto } from './dto/graph-team-user-permision.dto';
import { CollectionWatchArrayDto } from '../persistence/dto/collection-watch.dto';

@Controller({
  path: 'graph',
  version: '1',
})
export class GraphController {
  constructor(
    private readonly graph: GraphService,
    private readonly graphSync: OpensearchSyncService,
    private readonly redis: RedisService,
  ) {}

  @Get('data-slice/:collections')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @PersistenceCacheKey(PERSISTENCE_CACHE_KEY_GRAPH)
  @PersistenceCacheSuffix('collections')
  @UseInterceptors(PersistenceCacheInterceptor)
  getDataSlice(@Param('collections') collections: string) {
    return this.graph.getDataSlice(collections.split(','));
  }

  @Get('data')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @PersistenceCacheKey(PERSISTENCE_CACHE_KEY_GRAPH)
  @UseInterceptors(PersistenceCacheInterceptor)
  getData() {
    return this.graph.getData(false);
  }

  @Get('data/project-services')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getProjectServices() {
    return this.graph.getProjectServices();
  }

  @Get('data/server-installs')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getServerInstalls() {
    return this.graph.getServerInstalls();
  }

  @Get('data/collection')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getDataCollection() {
    return this.graph.getData(true);
  }

  @Get('data/user-permissions')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  getUserPermissions(@Req() request: Request) {
    return this.graph.getUserPermissions(request);
  }

  @Post('data/team-user-permissions')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  getTeamUserPermissions(@Query() query: GraphTeamUserPermissionDto) {
    return this.graph.getTeamUserPermissions(
      query.teamVertexId,
      query.roleName,
    );
  }

  @Get('data/team-role-permission-rules')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'roleName',
    required: false,
  })
  getTeamRolePermissionRules(@Query('roleName') roleName?: string) {
    return this.graph.getTeamRolePermissionRules(roleName);
  }

  @Sse('events')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  events(): Observable<MessageEvent> {
    // Disable heartbeat when interval is under 5 seconds (e.g., SSE_HEARTBEAT_INTERVAL_MS=0)
    if (SSE_HEARTBEAT_INTERVAL_MS < 5000) {
      return this.redis.getEventSource(REDIS_PUBSUB.GRAPH);
    }

    const heartbeat$ = interval(SSE_HEARTBEAT_INTERVAL_MS).pipe(
      map(() => ({ data: JSON.stringify({ event: 'heartbeat' }) })),
    );
    return merge(this.redis.getEventSource(REDIS_PUBSUB.GRAPH), heartbeat$);
  }

  @Post('typeahead')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'collections',
    type: [String],
    required: false,
    isArray: true,
  })
  getVertexTypeahead(@Query() query: GraphTypeaheadQuery) {
    return this.graph.vertexTypeahead(
      query.q,
      (!query.collections || Array.isArray(query.collections)
        ? query.collections
        : [query.collections]) as CollectionNames[],
    );
  }

  @Post('reindex-cache')
  @HttpCode(202)
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @RequireGlobalAction('graph:cache:reset')
  cacheReset() {
    return this.graph.reindexCache();
  }

  @Post('sync-collection')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @RequireGlobalAction('graph:sync')
  syncCollection() {
    return this.graphSync.runCollectionSync();
  }

  @Post('edge')
  @RequireAnyOf(
    allowGlobalActions('graph:edge:add'),
    allowAlternateGlobalActionForUnconnectedTarget({ action: 'team:create', collections: ['team'] }),
    allowTeamRoleManageForEdge({ edgeFrom: 'body' }),
    allowGraphPermission({
      graphObjectType: 'vertex',
      graphIdFromBodyPath: 'target',
      permission: 'update',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @UsePipes(new ValidationPipe({ transform: true }))
  addEdge(@Req() request: Request, @Body() edge: EdgeInsertDto) {
    return this.graph.addEdge(request, edge);
  }

  @Post('edge/find')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getEdgeByNameAndVertices(
    @Query('name') name: string,
    @Query('source') source: string,
    @Query('target') target: string,
  ) {
    return this.graph.getEdgeByNameAndVertices(name, source, target);
  }

  @Post('edge/shallow-search')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'source',
    required: false,
  })
  @ApiQuery({
    name: 'target',
    required: false,
  })
  @ApiQuery({
    name: 'map',
    required: false,
  })
  searchEdgesShallow(
    @Query('name') name: string,
    @Query('map') map: 'id' | 'source' | 'target' | '' = '',
    @Query('source') source?: string,
    @Query('target') target?: string,
  ) {
    return this.graph.searchEdgesShallow(name, map, source, target);
  }

  @Put('edge/:id')
  @RequireAnyOf(
    allowGlobalActions('graph:edge:edit'),
    allowTeamRoleManageForEdge({ edgeFrom: 'both' }),
    allowGraphPermission({
      graphObjectType: 'edge',
      graphIdFromParamKey: 'id',
      permission: 'update',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @UsePipes(new ValidationPipe({ transform: true }))
  editEdge(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Body() edge: EdgeInsertDto,
  ) {
    return this.graph.editEdge(request, id, edge);
  }

  @Get('edge/:id')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getEdge(@Param('id', new ParseObjectIdPipe()) id: string) {
    return this.graph.getEdge(id);
  }

  @Delete('edge/:id')
  @RequireAnyOf(
    allowGlobalActions('graph:edge:delete'),
    allowTeamRoleManageForEdge({ edgeFrom: 'param' }),
    allowGraphPermission({
      graphObjectType: 'edge',
      graphIdFromParamKey: 'id',
      permission: 'delete',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  deleteEdge(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.graph.deleteEdge(request, id);
  }

  @Delete('edge/:id/provenance/:type')
  @RequireGlobalAction('graph:edge:provenance:delete')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  deleteEdgeProvenance(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Param('type', new ParseEnumPipe(ProvenanceType)) type: ProvenanceType,
  ) {
    return this.graph.deleteEdgeProvenance(request, id, type);
  }

  @Post('vertex')
  @RequireAnyOf(
    allowGlobalActions('graph:vertex:add'),
    allowAlternateGlobalActionForBodyValue({
      path: 'collection',
      value: 'team',
      action: 'team:create',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @UsePipes(
    new ValidationPipe({ transform: true, skipUndefinedProperties: true }),
  )
  addVertex(@Req() request: Request, @Body() vertex: VertexInsertDto) {
    return this.graph.addVertex(request, vertex);
  }

  @Post('vertex/search')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'collection',
    required: true,
  })
  @ApiQuery({
    name: 'edgeName',
    required: false,
  })
  @ApiQuery({
    name: 'edgeTarget',
    required: false,
  })
  searchVertex(
    @Query('collection') collection: keyof CollectionDtoUnion,
    @Query('edgeName') edgeName?: string,
    @Query('edgeTarget') edgeTarget?: string,
  ) {
    return this.graph.searchVertex(collection, edgeName, edgeTarget);
  }

  @Post('vertex/connected')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  connectedVertex(@Req() request: Request) {
    return this.graph.connectedVertex(request);
  }

  @Put('vertex/:id')
  @RequireAnyOf(
    allowGlobalActions('graph:vertex:edit'),
    allowGraphPermission({
      graphObjectType: 'vertex',
      graphIdFromParamKey: 'id',
      permission: 'update',
      sudoMaskKey: 'sudo',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @UsePipes(
    new ValidationPipe({ transform: true, skipUndefinedProperties: true }),
  )
  editVertex(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Body() vertex: VertexInsertDto,
  ) {
    return this.graph.editVertex(request, id, vertex);
  }

  @Get('vertex/:id')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  getVertex(@Param('id', new ParseObjectIdPipe()) id: string) {
    return this.graph.getVertex(id);
  }

  @Delete('vertex/:id')
  @RequireAnyOf(
    allowGlobalActions('graph:vertex:delete'),
    allowGraphPermission({
      graphObjectType: 'vertex',
      graphIdFromParamKey: 'id',
      permission: 'delete',
    }),
  )
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  deleteVertex(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.graph.deleteVertex(request, id);
  }

  @Delete('vertex/:id/provenance/:type')
  @RequireGlobalAction('graph:vertex:provenance:delete')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  deleteVertexProvenance(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Param('type', new ParseEnumPipe(ProvenanceType)) type: ProvenanceType,
  ) {
    return this.graph.deleteVertexProvenance(request, id, type);
  }

  @Post('vertex/:id/upstream/:index')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'matchEdgeNames',
    required: false,
  })
  getUpstreamVertex(
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Param('index') index: string,
    @Query('matchEdgeNames') matchEdgeNames: string,
  ) {
    return this.graph.getUpstreamVertex(
      id,
      Number.parseInt(index),
      matchEdgeNames ? matchEdgeNames.split(',') : null,
    );
  }

  @Get('vertex/:id/edge-config')
  @UseGuards(BrokerCombinedAuthGuard)
  @ApiBearerAuth()
  @ApiQuery({
    name: 'targetCollection',
    required: false,
  })
  @ApiQuery({
    name: 'edgeName',
    required: false,
  })
  getVertexEdgeConfig(
    @Param('id', new ParseObjectIdPipe()) id: string,
    @Query('targetCollection') targetCollection: string,
    @Query('edgeName') edgeName: string,
  ) {
    return this.graph.getEdgeConfigByVertex(id, targetCollection, edgeName);
  }

  @Get('vertex/:id/watch')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  getUserWatchesByVertex(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.graph.getUserWatchesByVertex(request, id);
  }

  @Post('vertex/:id/watch')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  @ApiBody({
    type: CollectionWatchArrayDto,
    description: 'Array of watch identifiers to subscribe to notifications',
  })
  @UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
  async watchService(
    @Req() request: Request,
    @Body() body: CollectionWatchArrayDto,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.graph.addWatchToVertex(
      request,
      id,
      body.watches,
    );
  }

  @Delete('vertex/:id/watch')
  @UseGuards(BrokerOidcAuthGuard)
  @ApiBearerAuth()
  async deleteWatch(
    @Req() request: Request,
    @Param('id', new ParseObjectIdPipe()) id: string,
  ) {
    return this.graph.deleteUserWatch(request, id);
  }
}
