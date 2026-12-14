import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import delve from 'dlv';
import {
  REQUIRE_METADATA_KEY,
  AllowAlternateGlobalActionForBodyValueRule,
  AllowAlternateGlobalActionForUnconnectedTargetRule,
  AllowGraphPermissionRule,
  AllowRule,
  AllowRuleKind,
  AllowTeamRoleManageForEdgeRule,
} from '../require.decorator';
import { OAUTH2_CLIENT_MAP_GUID } from '../constants';
import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { PersistenceUtilService } from '../persistence/persistence-util.service';
import { GlobalAction } from '../policy/dto/global-action.dto';
import { GlobalActionService } from '../policy/global-action.service';
import { normalizeCollectionName } from '../persistence/dto/collection-name.util';

/**
 * Rules are evaluated in this order. Global actions are first because they
 * need no lookups. Graph permission is last because it sets the permission
 * mask on the request as a side effect.
 */
const RULE_ORDER: AllowRuleKind[] = [
  'global-actions',
  'alternate-global-action-for-body-value',
  'team-role-manage-for-edge',
  'team-role-manage-for-team',
  'alternate-global-action-for-unconnected-target',
  'graph-permission',
];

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

  private async checkTeamRoleManageForEdge(
    request: any,
    args: AllowTeamRoleManageForEdgeRule,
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
    const rules = this.reflector.get<AllowRule[] | undefined>(
      REQUIRE_METADATA_KEY,
      context.getHandler(),
    );
    if (!rules) {
      return true;
    }
    const orderedRules = [...rules].sort(
      (a, b) => RULE_ORDER.indexOf(a.kind) - RULE_ORDER.indexOf(b.kind),
    );
    for (const rule of orderedRules) {
      if (await this.checkRule(request, allowedActions, rule)) {
        return true;
      }
    }
    return false;
  }

  private async checkRule(
    request: any,
    allowedActions: ReadonlySet<GlobalAction>,
    rule: AllowRule,
  ): Promise<boolean> {
    switch (rule.kind) {
      case 'global-actions':
        return rule.actions.every((action) => allowedActions.has(action));
      case 'alternate-global-action-for-body-value':
        return this.checkAlternateGlobalActionForBodyValue(request, allowedActions, rule);
      case 'team-role-manage-for-edge':
        return (
          allowedActions.has('team:role:manage') &&
          (await this.checkTeamRoleManageForEdge(request, rule))
        );
      case 'team-role-manage-for-team':
        return (
          allowedActions.has('team:role:manage') &&
          (await this.checkTeamRoleManageForTeam(request))
        );
      case 'alternate-global-action-for-unconnected-target':
        return this.checkAlternateGlobalActionForUnconnectedTarget(request, allowedActions, rule);
      case 'graph-permission':
        return this.checkGraphPermission(request, rule);
    }
  }

  private checkAlternateGlobalActionForBodyValue(
    request: any,
    allowedActions: ReadonlySet<GlobalAction>,
    rule: AllowAlternateGlobalActionForBodyValueRule,
  ): boolean {
    return (
      allowedActions.has(rule.action) &&
      delve(request.body, rule.path) === rule.value
    );
  }

  private async checkTeamRoleManageForTeam(request: any): Promise<boolean> {
    const vertex = await this.graphRepository.getVertex(request.params.id);
    return vertex?.collection === 'team';
  }

  private async checkAlternateGlobalActionForUnconnectedTarget(
    request: any,
    allowedActions: ReadonlySet<GlobalAction>,
    rule: AllowAlternateGlobalActionForUnconnectedTargetRule,
  ): Promise<boolean> {
    if (!allowedActions.has(rule.action) || !request.body?.target) {
      return false;
    }
    const vertex = await this.graphRepository.getVertex(request.body.target);
    const info = await this.graphRepository.getVertexInfo(request.body.target);

    return (
      !!vertex &&
      info.incoming === 0 &&
      info.outgoing === 0 &&
      rule.collections.includes(vertex.collection)
    );
  }

  private async checkGraphPermission(
    request: any,
    userUpstreamData: AllowGraphPermissionRule,
  ): Promise<boolean> {
    const graphId = userUpstreamData.graphIdFromParamKey
      ? request.params[userUpstreamData.graphIdFromParamKey]
      : delve(request.body, userUpstreamData.graphIdFromBodyPath);
    const userGuid: string = delve(
      request.user.userinfo,
      OAUTH2_CLIENT_MAP_GUID,
    );
    const permission: string = userUpstreamData.permission;
    // Mask data alterations as owner to prevent priviledged changes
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
      return await this.util.testUserPermissions(
        user.vertex.toString(),
        targetCollection.vertex.toString(),
        permission,
      );
    } else if (userUpstreamData.graphObjectType === 'edge') {
      const targetEdge = await this.graphRepository.getEdge(graphId);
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
