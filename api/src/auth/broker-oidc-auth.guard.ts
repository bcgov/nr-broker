import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import delve from 'dlv';
import {
  ALLOW_OWNER_METADATA_KEY,
  AllowOwnerArgs,
} from '../allow-owner.decorator';
import { OAUTH2_CLIENT_MAP_GUID } from '../constants';
import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { PersistenceUtilService } from '../persistence/persistence-util.service';
import {
  ALLOW_BODY_VALUE_METADATA_KEY,
  AllowBodyValueArgs,
} from '../allow-body-value.decorator';
import {
  ALLOW_TEAM_ROLE_CHANGE_METADATA_KEY,
  AllowTeamRoleChangeArgs,
} from '../allow-team-role-change.decorator';
import { ALLOW_TEAM_USER_SYNC_METADATA_KEY } from '../allow-team-user-sync.decorator';
import { GLOBAL_ACTION_METADATA_KEY } from '../global-action.decorator';
import {
  ALLOW_EMPTY_EDGE_METADATA_KEY,
  AllowEmptyEdgesArgs,
} from '../allow-empty-edges.decorator';
import { GlobalAction } from '../policy/dto/global-action.dto';
import { GlobalActionService } from '../policy/global-action.service';
import { normalizeCollectionName } from '../persistence/dto/collection-name.util';

/**
 * This guard will issue a HTTP unauthorized if the request is not authenticated.
 * This guard should be used by Rest APIs. Caller is responsible for redirecting to login.
 * This guard should not be used with end points that browsers directly access.
 */

@Injectable()
export class BrokerOidcAuthGuard extends AuthGuard(['oidc']) {
  constructor(
    private readonly collectionRepository: CollectionRepository,
    private readonly graphRepository: GraphRepository,
    private readonly util: PersistenceUtilService,
    private readonly reflector: Reflector,
    private readonly globalActionService: GlobalActionService,
  ) {
    super();
  }

  private async isTeamRoleChange(
    request: any,
    args: AllowTeamRoleChangeArgs,
  ): Promise<boolean> {
    const user = await this.collectionRepository.getCollectionByKeyValue(
      'user',
      'guid',
      delve(request.user.userinfo, OAUTH2_CLIENT_MAP_GUID),
    );
    if (!user) {
      return false;
    }
    const selfVertex = user.vertex.toString();
    const edges: { source: string; target: string }[] = [];

    if (args.edgeFrom === 'body' || args.edgeFrom === 'both') {
      if (
        typeof request.body?.source !== 'string' ||
        typeof request.body?.target !== 'string' ||
        !request.body.source ||
        !request.body.target
      ) {
        return false;
      }
      edges.push({
        source: request.body.source.toString(),
        target: request.body.target.toString(),
      });
    }
    if (args.edgeFrom === 'param' || args.edgeFrom === 'both') {
      const stored = await this.graphRepository.getEdge(request.params.id);
      if (!stored) {
        return false;
      }
      edges.push({
        source: stored.source.toString(),
        target: stored.target.toString(),
      });
    }

    for (const edge of edges) {
      if (edge.source.toLowerCase() === selfVertex || edge.target.toLowerCase() === selfVertex) {
        return false;
      }
      const source = await this.graphRepository.getVertex(edge.source);
      const target = await this.graphRepository.getVertex(edge.target);
      if (source?.collection !== 'user' || target?.collection !== 'team') {
        return false;
      }
    }
    return true;
  }

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    if (!request.isAuthenticated()) {
      throw new UnauthorizedException();
    }
    const allowedActions = this.globalActionService.getAllowedActionsForUserInfo(
      request.user.userinfo,
    );
    const requiredActions = this.reflector.get<GlobalAction[]>(
      GLOBAL_ACTION_METADATA_KEY,
      context.getHandler(),
    );
    if (
      !requiredActions ||
      requiredActions.every((action) => allowedActions.has(action))
    ) {
      return true;
    }
    const allowBodyValues = this.reflector.get<AllowBodyValueArgs[]>(
      ALLOW_BODY_VALUE_METADATA_KEY,
      context.getHandler(),
    );
    if (
      allowBodyValues &&
      allowBodyValues.some(
        (test) =>
          allowedActions.has(test.action) &&
          delve(request.body, test.path) === test.value,
      )
    ) {
      return true;
    }

    const allowTeamRoleChange = this.reflector.get<AllowTeamRoleChangeArgs>(
      ALLOW_TEAM_ROLE_CHANGE_METADATA_KEY,
      context.getHandler(),
    );
    if (
      allowTeamRoleChange &&
      allowedActions.has('team:role:manage') &&
      (await this.isTeamRoleChange(request, allowTeamRoleChange))
    ) {
      return true;
    }

    const allowTeamUserSync = this.reflector.get<boolean>(
      ALLOW_TEAM_USER_SYNC_METADATA_KEY,
      context.getHandler(),
    );
    if (allowTeamUserSync && allowedActions.has('team:role:manage')) {
      const vertex = await this.graphRepository.getVertex(request.params.id);
      if (vertex?.collection === 'team') {
        return true;
      }
    }

    const emptyEdges = this.reflector.get<AllowEmptyEdgesArgs>(
      ALLOW_EMPTY_EDGE_METADATA_KEY,
      context.getHandler(),
    );
    if (
      emptyEdges &&
      allowedActions.has(emptyEdges.action) &&
      request.body &&
      request.body.target
    ) {
      const vertex = await this.graphRepository.getVertex(request.body.target);
      const info = await this.graphRepository.getVertexInfo(
        request.body.target,
      );

      if (
        vertex &&
        info.incoming === 0 &&
        info.outgoing === 0 &&
        emptyEdges.collections.includes(vertex.collection)
      ) {
        return true;
      }
    }

    // Allow owners of graph operations to continue
    const userUpstreamData = this.reflector.get<AllowOwnerArgs>(
      ALLOW_OWNER_METADATA_KEY,
      context.getHandler(),
    );
    if (!userUpstreamData) {
      return false;
    }
    const graphId = userUpstreamData.graphIdFromParamKey
      ? request.params[userUpstreamData.graphIdFromParamKey]
      : delve(request.body, userUpstreamData.graphIdFromBodyPath);
    const userGuid: string = delve(
      request.user.userinfo,
      OAUTH2_CLIENT_MAP_GUID,
    );
    const permission: string = userUpstreamData.permission;
    // Mask data alterations as owner to prevent priviledged changes
    // console.log(userUpstreamData.permission);
    // console.log(userUpstreamData.sudoMaskKey);
    // console.log(request.query);
    // console.log(request.params);
    request.user.mask =
      userUpstreamData.sudoMaskKey &&
      request.query[userUpstreamData.sudoMaskKey] === 'true'
        ? 'sudo'
        : permission;
    const user = await this.collectionRepository.getCollectionByKeyValue(
      'user',
      'guid',
      userGuid,
    );
    // console.log(`mask: ${request.user.mask}`);
    if (userUpstreamData.graphObjectType === 'collection') {
      const collectionRaw = userUpstreamData.graphObjectCollectionFromParamKey
        ? request.params[userUpstreamData.graphObjectCollectionFromParamKey]
        : userUpstreamData.graphObjectCollection;

      const collection = normalizeCollectionName(collectionRaw);
      const targetCollection = collection
        ? await this.collectionRepository.getCollectionById(collection, graphId)
        : null;
      if (!targetCollection) {
        return false;
      }
      // console.log(permission);
      // console.log(
      //   await this.util.testUserPermissions(
      //     user.vertex.toString(),
      //     targetCollection.vertex.toString(),
      //     permission,
      //   ),
      // );
      return await this.util.testUserPermissions(
        user.vertex.toString(),
        targetCollection.vertex.toString(),
        permission,
      );
    } else if (userUpstreamData.graphObjectType === 'edge') {
      const targetEdge = await this.graphRepository.getEdge(graphId);
      // console.log(graphId);
      // console.log(targetEdge);
      if (!targetEdge) {
        return false;
      }

      return await this.util.testUserPermissions(
        user.vertex.toString(),
        targetEdge.target.toString(),
        permission,
      );
    } else if (userUpstreamData.graphObjectType === 'vertex') {
      return await this.util.testUserPermissions(
        user.vertex.toString(),
        graphId,
        permission,
      );
    }
    return false;
  }
}
