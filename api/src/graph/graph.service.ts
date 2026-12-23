import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  MessageEvent,
  NotFoundException,
} from '@nestjs/common';
import { PolicyDecisionException } from '../policy/policy-decision.exception';
import { Request } from 'express';
import ejs from 'ejs';
import { ValidationError, wrap } from '@mikro-orm/core';
import delve from 'dlv';
import deepEqual from 'deep-equal';
import { dset } from 'dset';
import { validate } from 'class-validator';
import { instanceToPlain, plainToInstance } from 'class-transformer';

import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { VertexEntity } from '../persistence/entity/vertex.entity';
import { AuditService } from '../audit/audit.service';
import {
  GraphDataResponseDto,
  GraphDeleteResponseDto,
} from '../persistence/dto/graph-data.dto';
import { VertexInsertDto } from '../persistence/dto/vertex.dto';
import { EdgeInsertDto, EdgeDto } from '../persistence/dto/edge.dto';
import { EdgeEntity } from '../persistence/entity/edge.entity';
import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import {
  CollectionDtoUnion,
  CollectionNameEnum,
  CollectionNames,
} from '../persistence/dto/collection-dto-union.type';
import { CollectionConfigEntity } from '../persistence/entity/collection-config.entity';
import { GraphTypeaheadResult } from './dto/graph-typeahead-result.dto';
import { CollectionConfigInstanceDto } from '../persistence/dto/collection-config.dto';
import { REDIS_PUBSUB } from '../constants';
import { RedisService } from '../redis/redis.service';
import { UserPermissionNames } from '../persistence/dto/user-permission.dto';
import { AuthService } from '../auth/auth.service';
import { ServiceInstanceDto } from '../persistence/dto/service-instance.dto';
import { EnvironmentDto } from '../persistence/dto/environment.dto';
import {
  CollectionEntityUnion,
  CollectionValues,
} from '../persistence/entity/collection-entity-union.type';
import { ValidatorUtil } from '../util/validator.util';
import { SyncStatusEmbeddable } from '../persistence/entity/sync-status.embeddable';
import { SyncResult } from '../persistence/dto/sync-status.dto';
import { CollectionWatchIdentifierDto, CollectionWatchDto } from '../persistence/dto/collection-watch.dto';
import { CollectionWatchEntity } from '../persistence/entity/collection-watch.entity';
import { UserEntity } from '../persistence/entity/user.entity';
import { VertexPointerDto } from '../persistence/dto/vertex-pointer.dto';
import { ProvenanceEmbeddable } from '../persistence/entity/provenance.embeddable';
import { ProvenanceType } from '../persistence/dto/provenance.dto';
import { ProvenanceOrigin } from '../persistence/entity/provenance-origin';
import { PolicyService } from '../policy/policy.service';
import { GraphReindexService } from './graph-reindex.service';

@Injectable()
export class GraphService {
  constructor(
    private readonly auditService: AuditService,
    private readonly authSerivice: AuthService,
    private readonly collectionRepository: CollectionRepository,
    private readonly graphRepository: GraphRepository,
    private readonly redisService: RedisService,
    private readonly validatorUtil: ValidatorUtil,
    private readonly policyService: PolicyService,
    private readonly reindexService: GraphReindexService,
  ) {}

  public async getData(
    includeCollection: boolean,
  ): Promise<GraphDataResponseDto> {
    return this.graphRepository.getData(includeCollection);
  }

  public async getDataSlice(
    collections: string[],
  ): Promise<GraphDataResponseDto> {
    return this.graphRepository.getDataSlice(collections);
  }

  public async getProjectServices() {
    return this.graphRepository.getProjectServices();
  }

  public async getServerInstalls() {
    return this.graphRepository.getServerInstalls();
  }

  public async getUserPermissions(request: Request) {
    const user = await this.authSerivice.getUser(request);
    return this.graphRepository.getUserPermissions(user.vertex.toString());
  }

  public async getTeamUserPermissions(teamVertexId: string, roleName: string) {
    return this.graphRepository.getTeamUserPermissions(teamVertexId, roleName);
  }

  public async getTeamRolePermissionRules(roleName?: string) {
    return this.graphRepository.getTeamRolePermissionRules(roleName);
  }

  public async addEdge(
    req: Request,
    edge: EdgeInsertDto,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<EdgeDto> {
    try {
      const resp = await this.graphRepository.addEdge(edge, provenance);
      this.auditService.recordGraphAction(
        req,
        'graph-edge-add',
        null,
        'success',
        'edge',
        resp,
      );
      this.publishGraphEvent({
        data: { event: 'edge-add', edge: resp.toEdgeResponse() },
      });
      return resp.toEdgeResponse();
    } catch (e) {
      this.auditService.recordGraphAction(
        req,
        'graph-edge-add',
        null,
        'failure',
        'edge',
        edge,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error:
          e instanceof Error || e instanceof ValidationError ? e.message : '',
      });
    }
  }

  public async editEdge(
    req: Request,
    id: string,
    edge: EdgeInsertDto,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<EdgeDto> {
    const curEdge = await this.graphRepository.getEdge(id);
    if (
      curEdge &&
      !this.isUpdateFromOriginAllowed(curEdge.provenance, provenance, req)
    ) {
      this.auditService.recordGraphAction(
        req,
        'graph-edge-edit',
        null,
        'failure',
        'edge',
        edge,
      );
      throw this.provenanceDeniedException(provenance);
    }
    try {
      const resp = await this.graphRepository.editEdge(id, edge, provenance);
      this.auditService.recordGraphAction(
        req,
        'graph-edge-edit',
        null,
        'success',
        'edge',
        resp,
      );
      this.publishGraphEvent({
        data: { event: 'edge-edit', edge: resp.toEdgeResponse() },
      });
      return resp.toEdgeResponse();
    } catch (e) {
      this.auditService.recordGraphAction(
        req,
        'graph-edge-edit',
        null,
        'failure',
        'edge',
        edge,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
  }

  public async getEdge(id: string): Promise<EdgeDto> {
    try {
      const edge = await this.graphRepository.getEdge(id);
      if (edge === null) {
        throw new Error();
      }
      return edge.toEdgeResponse();
    } catch (error) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  /**
   * Removes the edge's provenance records of the type, so the source no
   * longer manages it.
   */
  public async deleteEdgeProvenance(
    req: Request,
    id: string,
    type: ProvenanceType,
  ): Promise<EdgeDto> {
    const curEdge = await this.graphRepository.getEdge(id);
    if (
      !curEdge?.provenance?.some((existing) => existing.type === type)
    ) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: 'Provenance record does not exist',
      });
    }
    try {
      const resp = await this.graphRepository.deleteEdgeProvenance(id, type);
      this.auditService.recordGraphAction(
        req,
        'graph-edge-provenance-delete',
        null,
        'success',
        'edge',
        id,
      );
      this.publishGraphEvent({
        data: { event: 'edge-edit', edge: resp.toEdgeResponse() },
      });
      return resp.toEdgeResponse();
    } catch (error) {
      this.auditService.recordGraphAction(
        req,
        'graph-edge-provenance-delete',
        null,
        'failure',
        'edge',
        id,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
  }

  public async deleteEdge(
    req: Request,
    id: string,
  ): Promise<GraphDeleteResponseDto> {
    try {
      const resp = await this.graphRepository.deleteEdge(id);
      this.auditService.recordGraphAction(
        req,
        'graph-edge-delete',
        null,
        'success',
        'edge',
        id,
      );

      this.publishGraphEvent({
        data: { event: 'edge-delete', ...resp },
      });
      return resp;
    } catch (error) {
      this.auditService.recordGraphAction(
        req,
        'graph-edge-delete',
        null,
        'failure',
        'edge',
        id,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
  }

  public async addVertex(
    req: Request,
    vertexInsert: VertexInsertDto,
    ignorePermissions = false,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<VertexEntity> {
    const [vertex, collection, config] = await this.validateVertex(
      vertexInsert,
      ignorePermissions ? false : 'create',
    );
    for (const [key, field] of Object.entries(config.fields)) {
      if (field.unique) {
        const uniqueCheck = await this.collectionRepository.doUniqueKeyCheck(
          vertex.collection,
          key,
          collection[key],
        );
        if (uniqueCheck.length > 0) {
          throw new BadRequestException({
            statusCode: 400,
            message: 'Bad request',
            error: `${key} is not unique`,
          });
        }
      }
    }
    try {
      const resp = await this.graphRepository.addVertex(
        vertex,
        collection,
        provenance,
      );
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-add',
        null,
        'success',
        'vertex',
        resp,
      );
      this.publishGraphEvent({
        data: {
          event: 'vertex-add',
          vertex: {
            category: CollectionNameEnum[resp.collection],
            index: config.index,
            ...wrap(resp).toJSON(),
          },
        },
      });
      return resp;
    } catch (e) {
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-add',
        null,
        'failure',
        'vertex',
        vertexInsert,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error:
          e instanceof Error || e instanceof ValidationError ? e.message : '',
      });
    }
  }

  public async editVertex(
    req: Request,
    id: string,
    vertexInsert: VertexInsertDto,
    ignorePermissions = false,
    ignoreBlankFields = false,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<VertexEntity> {
    const curVertex = await this.graphRepository.getVertex(id);
    if (
      curVertex &&
      !this.isUpdateFromOriginAllowed(curVertex.provenance, provenance, req)
    ) {
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-edit',
        null,
        'failure',
        'vertex',
        vertexInsert,
      );
      throw this.provenanceDeniedException(provenance);
    }
    // eslint-disable-next-line prefer-const
    let [vertex, collection, config] = await this.validateVertex(
      vertexInsert,
      ignorePermissions ? false : 'update',
      ignoreBlankFields,
    );
    // console.log(vertex);
    // console.log(collection);
    const vertexObj = await this.collectionRepository.getCollectionByVertexId(
      vertexInsert.collection,
      id,
    );
    if (!vertexObj) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Invalid vertex id',
        error: `Collection (${vertexInsert.collection}) object with vertex (${id}) does not exist`,
      });
    }
    // console.log((req.user as any)?.mask);
    // Owners can edit vertices but, priviledged fields must be masked
    if (req && (req?.user as any)?.mask) {
      this.maskCollectionFields(
        (req.user as any).mask,
        config,
        collection,
        vertexObj,
      );
      vertex = this.mapCollectionToVertex(config, vertex, collection);
    }
    for (const [key, field] of Object.entries(config.fields)) {
      if (field.unique) {
        const uniqueCheck = await this.collectionRepository.doUniqueKeyCheck(
          vertex.collection,
          key,
          collection[key],
        );
        // console.log(vertex);
        // console.log(collection);
        // console.log(uniqueCheck);
        if (
          uniqueCheck.filter((check) => vertexObj.id.toString() !== check)
            .length > 0
        ) {
          throw new BadRequestException({
            statusCode: 400,
            message: 'Bad request',
            error: `${key} is not unique`,
          });
        }
      }
    }
    try {
      const resp = await this.graphRepository.editVertex(
        id,
        vertex,
        collection,
        ignoreBlankFields,
        provenance,
      );

      this.auditService.recordGraphAction(
        req,
        'graph-vertex-edit',
        null,
        'success',
        'vertex',
        resp,
      );
      this.publishGraphEvent({
        data: {
          event: 'vertex-edit',
          vertex: {
            category: CollectionNameEnum[resp.collection],
            index: config.index,
            ...wrap(resp).toJSON(),
          },
        },
      });

      return resp;
    } catch (e) {
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-edit',
        null,
        'failure',
        'vertex',
        vertexInsert,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error:
          e instanceof Error || e instanceof ValidationError ? e.message : '',
      });
    }
  }

  public async updateSyncStatus<T extends CollectionValues>(
    entity: T,
    prop: {
      [K in keyof T]: T[K] extends SyncStatusEmbeddable ? K : never;
    }[keyof T],
    ...update: [event: 'queuedAt'] | [event: 'syncAt', result: SyncResult]
  ) {
    const vertex = await this.graphRepository.getVertex(
      entity.vertex.toString(),
    );
    const config = await this.collectionRepository.getCollectionConfigByName(
      vertex.collection,
    );

    await this.graphRepository.updateSyncStatus(vertex, String(prop), ...update);

    this.publishGraphEvent({
      data: {
        event: 'vertex-edit',
        vertex: {
          category: CollectionNameEnum[vertex.collection],
          index: config.index,
          ...wrap(vertex).toJSON(),
        },
      },
    });
  }

  /**
   * Whether an update with this provenance may change an item with these
   * records.
   *
   * - Catalog updates are allowed when there is no conflicting catalog or
   *   OpenSearch provenance. Manual and intention provenance do not prevent
   *   adoption.
   * - OpenSearch updates are denied when catalog provenance exists.
   * - Manual and intention updates are always allowed.
   */
  public isUpdateFromOriginAllowed(
    currentProvenance: ProvenanceEmbeddable[] | undefined,
    provenance: ProvenanceOrigin,
    req?: Request,
  ): boolean {
    try {
      return (
        this.policyService.evaluate(
          'broker/graph/provenance/allow',
          {
            records: (currentProvenance ?? []).map(
              (provenance) => provenance.policyRecord,
            ),
            update: provenance.policyRecord,
          },
          undefined,
          { request: req },
        ) ?? false
      );
    } catch (error) {
      // The server could not decide, so surface the decision identifier to the
      // caller; an administrator can look it up in the audit log.
      if (error instanceof PolicyDecisionException) {
        throw new ForbiddenException({
          statusCode: 403,
          message: 'Update denied',
          error: `The update could not be checked because the policy evaluation did not complete (decision ${error.decisionId}). Ask an administrator to look up ${error.decisionId} in the audit log.`,
        });
      }
      throw error;
    }
  }

  private provenanceDeniedException(provenance: ProvenanceOrigin) {
    return new ForbiddenException({
      statusCode: 403,
      message: 'Update denied',
      error: provenance.type === ProvenanceType.OPENSEARCH
        ? 'This item is managed by a catalog file. Remove its catalog provenance before updating it with OpenSearch sync.'
        : `This item is not managed by ${provenance.record.path} in ${provenance.record.repository}. Only the catalog file that created it can update it.`,
    });
  }

  private async validateVertex(
    vertexInsert: VertexInsertDto,
    checkPermission: false | 'update' | 'create',
    skipMissingProperties = false,
  ): Promise<
    [
      vertex: VertexEntity,
      collection: CollectionEntityUnion[typeof vertexInsert.collection],
      config: CollectionConfigEntity,
    ]
  > {
    let vertex = VertexEntity.upgradeInsertDto(vertexInsert);
    const config = await this.collectionRepository.getCollectionConfigByName(
      vertexInsert.collection,
    );

    if (!config) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Invalid collection name',
        error: `Collection config with name (${vertexInsert.collection}) does not exist`,
      });
    }

    const errors = await validate(vertexInsert, {
      skipMissingProperties,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    });
    if (errors.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Collection validation error',
        error: this.validatorUtil.buildFirstFailedPropertyErrorMsg(errors[0]),
      });
    }

    const collection = this.collectionRepository.assignCollection(
      vertexInsert.collection,
      vertexInsert.data,
    );
    if (!collection) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'No data',
      });
    }

    if (
      checkPermission &&
      (config === null || !config.permissions[checkPermission])
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Permission error',
        error: `The collection '${vertex.collection}' does not allow the action '${checkPermission}'`,
      });
    }

    vertex = this.mapCollectionToVertex(config, vertex, collection);

    return [vertex, collection, config];
  }

  private async maskCollectionFields(
    maskType: UserPermissionNames,
    config: CollectionConfigEntity,
    newCollection: any,
    oldCollection: any,
  ) {
    // console.log(newCollection);
    // console.log(oldCollection);

    for (const [key, field] of Object.entries(config.fields)) {
      if (!field.mask || !field.mask[maskType]) {
        if (newCollection[key] !== undefined) {
          delete newCollection[key];
        }
        if (oldCollection[key]) {
          newCollection[key] = oldCollection[key];
        }
        continue;
      }
      const mask = field.mask[maskType];
      if (field.type === 'embeddedDoc' && Array.isArray(mask)) {
        const maskedValues = JSON.parse(
          JSON.stringify(oldCollection[key] ?? {}),
        );
        // console.log(maskedValues);
        for (const path of mask) {
          const val = delve(newCollection[key], path);
          // console.log(`${path}: ${val}`);
          if (val !== undefined) {
            dset(maskedValues, path, val);
          }
        }
        // console.log(maskedValues);
        newCollection[key] = maskedValues;
      }
    }

    // console.log(newCollection);
  }

  private mapCollectionToVertex(
    config: CollectionConfigEntity,
    vertex: VertexEntity,
    collection: CollectionEntityUnion[typeof vertex.collection],
  ) {
    for (const map of config.collectionMapper) {
      dset(vertex, map.setPath, delve(collection, map.getPath));
    }
    return vertex;
  }

  /**
   * Adds or edits a vertex using the vertex insert as given. An edit is
   * skipped, returning the current vertex, when it would not change any
   * stored field.
   *
   * Targets:
   * - 'id': the vertex with the target id; a null target adds a new vertex
   * - 'parentId': find by parent id (target) and name
   * - 'name': find by unique name
   */
  public async upsertVertex(
    req: Request,
    vertexInsert: VertexInsertDto,
    targetBy: 'id' | 'parentId' | 'name',
    target: string | null = null,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<VertexEntity> {
    const config = await this.collectionRepository.getCollectionConfigByName(
      vertexInsert.collection,
    );
    const curVertex = await this.findUpsertVertex(
      config,
      vertexInsert,
      targetBy,
      target,
    );

    if (!curVertex) {
      return targetBy === 'id' && target
        ? this.editVertex(req, target, vertexInsert, true, true, provenance)
        : this.addVertex(req, vertexInsert, true, provenance);
    }
    if (
      await this.isVertexUnchanged(
        config,
        curVertex,
        vertexInsert,
        provenance,
        req,
      )
    ) {
      return curVertex;
    }
    return this.editVertex(
      req,
      curVertex.id.toString(),
      vertexInsert,
      true,
      true,
      provenance,
    );
  }

  /**
   * Adds or edits a vertex identified by id. A null target adds a new vertex.
   * Runs without a request context so callers may audit and authorize the
   * change themselves.
   */
  public async upsertVertexById(
    vertexInsert: VertexInsertDto,
    target: string | null,
    provenance = ProvenanceOrigin.manual(),
  ): Promise<VertexEntity> {
    return this.upsertVertex(null, vertexInsert, 'id', target, provenance);
  }

  private async findUpsertVertex(
    config: CollectionConfigEntity,
    vertexInsert: VertexInsertDto,
    targetBy: 'id' | 'parentId' | 'name',
    target: string | null,
  ): Promise<VertexEntity | null> {
    if (targetBy === 'id') {
      return target ? this.graphRepository.getVertex(target) : null;
    }
    // Must be unique name
    if (
      targetBy === 'name' &&
      !config.fields[config.collectionVertexName]?.unique
    ) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: 'Upsert vertex must be identified by unique field',
      });
    }
    const mappedVertex = this.mapCollectionToVertex(
      config,
      VertexEntity.upgradeInsertDto(vertexInsert),
      vertexInsert.data,
    );
    // Must have name set
    if (!mappedVertex.name) {
      throw new Error();
    }
    return targetBy === 'parentId'
      ? this.graphRepository.getVertexByParentIdAndName(
          vertexInsert.collection,
          target,
          mappedVertex.name,
        )
      : this.graphRepository.getVertexByName(
          vertexInsert.collection,
          mappedVertex.name,
        );
  }

  /**
   * True when an edit that ignores blank fields would leave the vertex and its
   * collection unchanged. Any doubt (denied update, array fields, unknown
   * fields) returns false so the edit runs and reports normally.
   */
  private async isVertexUnchanged(
    config: CollectionConfigEntity,
    curVertex: VertexEntity,
    vertexInsert: VertexInsertDto,
    provenance: ProvenanceOrigin,
    req?: Request,
  ): Promise<boolean> {
    if (
      !this.isUpdateFromOriginAllowed(
        curVertex.provenance,
        provenance,
        req,
      )
    ) {
      return false;
    }
    const recordKey = (r: ProvenanceEmbeddable) => [
      r.type,
      r.repository,
      r.path,
    ];
    if (
      !deepEqual(
        provenance.mergeInto(curVertex.provenance).map(recordKey),
        (curVertex.provenance ?? []).map(recordKey),
      )
    ) {
      return false;
    }

    const data = (vertexInsert.data ?? {}) as Record<string, unknown>;
    if (
      Object.keys(data).some(
        (key) =>
          !config.fields[key] || config.fields[key].type === 'embeddedDocArray',
      )
    ) {
      return false;
    }
    const mapped = this.mapCollectionToVertex(
      config,
      VertexEntity.upgradeInsertDto(vertexInsert),
      vertexInsert.data,
    );
    if (
      mapped.name !== curVertex.name ||
      !this.plainEqual(mapped.prop, curVertex.prop)
    ) {
      return false;
    }
    const current = (await this.collectionRepository.getCollectionByVertexId(
      vertexInsert.collection,
      curVertex.id.toString(),
    )) as unknown as Record<string, unknown> | null;
    if (!current) {
      return false;
    }
    return Object.entries(data).every(([key, value]) =>
      this.plainEqual(current[key], value),
    );
  }

  private plainEqual(a: unknown, b: unknown): boolean {
    return deepEqual(this.plain(a), this.plain(b), { strict: true });
  }

  private plain(value: unknown): unknown {
    return value === undefined || value === null
      ? undefined
      : JSON.parse(JSON.stringify(value));
  }

  public async getEdgeByNameAndVertices(
    name: string,
    source: string,
    target: string,
  ): Promise<EdgeEntity> {
    try {
      const edge = await this.graphRepository.getEdgeByNameAndVertices(
        name,
        source,
        target,
      );
      if (edge === null) {
        throw new Error();
      }
      return edge;
    } catch (error) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  public async searchEdgesShallow(
    name: string,
    map: 'id' | 'source' | 'target' | '',
    source?: string,
    target?: string,
  ): Promise<string[] | EdgeEntity[]> {
    const results = await this.graphRepository.searchEdgesShallow(
      name,
      source,
      target,
    );
    if (map !== '') {
      return results.map((edge) => delve(edge, map).toString());
    }
    return results;
  }

  public async getVertex(id: string): Promise<VertexEntity> {
    try {
      const vertex = await this.graphRepository.getVertex(id);
      if (vertex === null) {
        throw new Error();
      }
      return vertex;
    } catch (error) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  async searchVertex(
    collection: keyof CollectionDtoUnion,
    edgeName?: string,
    edgeTarget?: string,
  ) {
    if (CollectionNameEnum[collection] === undefined) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
    if ((edgeName === undefined) !== (edgeTarget === undefined)) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
    try {
      const results = await this.graphRepository.searchVertex(
        collection,
        edgeName,
        edgeTarget,
      );
      return results;
    } catch (error) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  public async connectedVertex(request: Request) {
    const user = await this.authSerivice.getUser(request);
    return this.graphRepository.getUserConnectedVertex(user.vertex.toString());
  }

  /**
   * Removes the vertex's provenance records of the type, so the source no
   * longer manages it.
   */
  public async deleteVertexProvenance(
    req: Request,
    id: string,
    type: ProvenanceType,
  ): Promise<VertexEntity> {
    const curVertex = await this.graphRepository.getVertex(id);
    if (
      !curVertex?.provenance?.some((existing) => existing.type === type)
    ) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: 'Provenance record does not exist',
      });
    }
    try {
      const resp = await this.graphRepository.deleteVertexProvenance(id, type);
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-provenance-delete',
        null,
        'success',
        'vertex',
        id,
      );
      const config = await this.collectionRepository.getCollectionConfigByName(
        resp.collection,
      );
      this.publishGraphEvent({
        data: {
          event: 'vertex-edit',
          vertex: {
            category: CollectionNameEnum[resp.collection],
            index: config.index,
            ...wrap(resp).toJSON(),
          },
        },
      });
      return resp;
    } catch (error) {
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-provenance-delete',
        null,
        'failure',
        'vertex',
        id,
      );
      throw new BadRequestException({
        statusCode: 400,
        message: 'Bad request',
        error: '',
      });
    }
  }

  public async deleteVertex(
    req: Request,
    id: string,
  ): Promise<GraphDeleteResponseDto> {
    try {
      const resp = await this.graphRepository.deleteVertex(id);
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-delete',
        null,
        'success',
        'vertex',
        id,
      );

      this.publishGraphEvent({
        data: { event: 'vertex-delete', ...resp },
      });
      return resp;
    } catch (error) {
      this.auditService.recordGraphAction(
        req,
        'graph-vertex-delete',
        null,
        'failure',
        'vertex',
        id,
      );
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  async getUpstreamVertex<T extends VertexPointerDto>(
    id: string,
    index: number,
    matchEdgeNames: string[] | null,
    allowRestrictedEdges?: boolean,
    maxDepth?: number,
  ) {
    return this.graphRepository.getUpstreamVertex<T>(id, index, matchEdgeNames, allowRestrictedEdges, maxDepth);
  }

  async getDownstreamVertex<T extends VertexPointerDto>(
    id: string,
    index: number,
    maxDepth: number,
    allowRestrictedEdges?: boolean,
  ) {
    return this.graphRepository.getDownstreamVertex<T>(id, index, maxDepth, allowRestrictedEdges);
  }

  public async vertexTypeahead(
    text: string,
    collections?: CollectionNames[],
    offset?: number,
    limit?: number,
  ): Promise<GraphTypeaheadResult> {
    return this.graphRepository.vertexTypeahead(
      text,
      collections,
      offset,
      limit,
    );
  }

  public async reindexCache() {
    await this.reindexService.start();
    return { message: 'Graph reindex queued.' };
  }

  public async getEdgeConfigByVertex(
    id: string,
    targetCollection?: string,
    edgeName?: string,
  ) {
    try {
      return (await this.graphRepository
        .getEdgeConfigByVertex(id, targetCollection, edgeName)
        .then(async (response) => {
          const converted =
            response as unknown as CollectionConfigInstanceDto[];
          for (const ccInstance of converted) {
            if (ccInstance.edge.prototype.url && ccInstance.instance) {
              ccInstance.links = {
                default: '',
              };
              if (ccInstance.edge.collection === 'service') {
                const ds =
                  await this.graphRepository.getDownstreamVertex<ServiceInstanceDto>(
                    ccInstance.instance.target,
                    CollectionNameEnum.serviceInstance,
                    2,
                  );
                if (ds.length > 0) {
                  ccInstance.links.alt = [];
                  let position = 0;
                  for (const serviceInstance of ds) {
                    const environment =
                      await this.graphRepository.getDownstreamVertex<EnvironmentDto>(
                        serviceInstance.collection.vertex.toString(),
                        CollectionNameEnum.environment,
                        1,
                      );
                    if (environment.length === 0) {
                      continue;
                    }
                    const url = ejs.render(ccInstance.edge.prototype.url, {
                      property: ccInstance.instance?.prop ?? {},
                      url: serviceInstance.collection.url,
                    });

                    ccInstance.links.alt.push({
                      environmentPosition: environment[0].collection.position,
                      environmentTitle: environment[0].collection.title,
                      name: serviceInstance.collection.name,
                      url,
                    });

                    if (
                      ccInstance.links.default === '' ||
                      environment[0].collection.position < position
                    ) {
                      ccInstance.links.default = url;
                      position = environment[0].collection.position;
                    }
                  }
                }
              } else {
                ccInstance.links = {
                  default: ejs.render(ccInstance.edge.prototype.url, {
                    property: ccInstance.instance?.prop ?? {},
                  }),
                };
              }
            }
          }
          return response;
        })) as unknown as CollectionConfigInstanceDto[];
    } catch (error) {
      throw new NotFoundException({
        statusCode: 404,
        message: 'Not found',
        error: '',
      });
    }
  }

  async getUserWatchesByVertex(request: Request, id: string): Promise<CollectionWatchDto | null> {
    const user = await this.authSerivice.getUser(request);
    let watch = await this.graphRepository.getUserWatchesByVertex(
      id,
      user.vertex.toString(),
    );
    if (!watch) {
      watch = new CollectionWatchEntity(id, user.vertex.toString(), []);
    }
    return await this.convertWatchEntityToDto(watch);
  }

  async addWatchToVertex(
    request: Request,
    id: string,
    watches: CollectionWatchIdentifierDto[],
  ) {
    const user = await this.authSerivice.getUser(request);
    const watch = await this.graphRepository.saveUserWatch(
      { vertex: id, watches: watches, user: user.vertex.toString() },
    );
    return await this.convertWatchEntityToDto(watch);
  }

  async deleteUserWatch(request: Request, id: string): Promise<void> {
    const user = await this.authSerivice.getUser(request);
    return await this.graphRepository.deleteUserWatch(id, user.vertex.toString());
  }

  async getDefaultUserWatchesByVertex(
    user: UserEntity,
    id: string,
  ): Promise<CollectionWatchIdentifierDto[]> {
    const watchConfigs = await this.graphRepository.getDefaultUserWatchesByVertex(
      id,
      user.vertex.toString(),
    );

    // Flatten all watches from all matching configs
    const allWatches: CollectionWatchIdentifierDto[] = [];
    for (const config of watchConfigs) {
      allWatches.push(...config.watches);
    }

    return allWatches;
  }

  private async convertWatchEntityToDto(watch: CollectionWatchEntity): Promise<CollectionWatchDto> {
    if (!watch) {
      return null;
    }
    const dto = plainToInstance(CollectionWatchDto, instanceToPlain(watch, { enableImplicitConversion: true }), {
      enableImplicitConversion: true,
      excludeExtraneousValues: false,
    });
    const defaultWatchConfigs = await this.graphRepository.getDefaultUserWatchesByVertex(
      dto.vertex,
      dto.user,
    );
    dto.defaultWatches = defaultWatchConfigs.map((config) => {
      return plainToInstance(
        CollectionWatchIdentifierDto, instanceToPlain(config.watches, {
          enableImplicitConversion: true,
        }), {
          enableImplicitConversion: true,
          excludeExtraneousValues: false,
        });
    });
    return dto;
  }

  private publishGraphEvent(event: MessageEvent) {
    this.redisService.publish(REDIS_PUBSUB.GRAPH, event);
  }
}
