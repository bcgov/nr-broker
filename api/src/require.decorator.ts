import { CollectionDtoUnion } from './persistence/dto/collection-dto-union.type';
import { GlobalAction } from './policy/dto/global-action.dto';

export const REQUIRE_METADATA_KEY = 'require';

export interface AllowGraphPermissionBaseArgs {
  graphIdFromBodyPath?: string;
  graphIdFromParamKey?: string;
  permission?: string;
  sudoMaskKey?: string;
}

export interface AllowGraphPermissionCollectionArgs extends AllowGraphPermissionBaseArgs {
  graphObjectType: 'collection';
  graphObjectCollection?: keyof CollectionDtoUnion;
  graphObjectCollectionFromParamKey?: string;
}

export interface AllowGraphPermissionEdgeArgs extends AllowGraphPermissionBaseArgs {
  graphObjectType: 'edge';
}

export interface AllowGraphPermissionVertexArgs extends AllowGraphPermissionBaseArgs {
  graphObjectType: 'vertex';
}

export type AllowGraphPermissionArgs =
  | AllowGraphPermissionCollectionArgs
  | AllowGraphPermissionEdgeArgs
  | AllowGraphPermissionVertexArgs;

export interface AllowGlobalActionsRule {
  kind: 'global-actions';
  /** Global actions the user must hold all of. */
  actions: [GlobalAction, ...GlobalAction[]];
}

export interface AllowAlternateGlobalActionForBodyValueRule {
  kind: 'alternate-global-action-for-body-value';
  path: string;
  value: string;
  /** Global action that grants access, in place of the route's required action. */
  action: GlobalAction;
}

export interface AllowAlternateGlobalActionForUnconnectedTargetRule {
  kind: 'alternate-global-action-for-unconnected-target';
  /** Global action that grants access, in place of the route's required action. */
  action: GlobalAction;
  /** Collections of the target vertex that may receive the first edge. */
  collections: string[];
}

/**
 * Allows users with the `team:role:manage` global action to change user->team
 * edges (team roles) as long as the edge does not involve the requesting user.
 */
export interface AllowTeamRoleManageForEdgeRule {
  kind: 'team-role-manage-for-edge';
  /** Where the edge being changed comes from: the request body or the stored edge (by `:id` param). */
  edgeFrom: 'body' | 'param' | 'both';
}

/**
 * Allows users with the `team:role:manage` global action to queue a user sync
 * for a team. The team vertex id is read from the `:id` route param.
 */
export interface AllowTeamRoleManageForTeamRule {
  kind: 'team-role-manage-for-team';
}

/** Allows users with the given permission on the target graph object. */
export type AllowGraphPermissionRule = { kind: 'graph-permission' } & AllowGraphPermissionArgs;

export type AllowRule =
  | AllowGlobalActionsRule
  | AllowAlternateGlobalActionForBodyValueRule
  | AllowAlternateGlobalActionForUnconnectedTargetRule
  | AllowTeamRoleManageForEdgeRule
  | AllowTeamRoleManageForTeamRule
  | AllowGraphPermissionRule;

export type AllowRuleKind = AllowRule['kind'];

/**
 * Allows the request when the user holds every one of the given global actions
 * (from the global actions policy). This is the primary rule of most routes;
 * the other rules are alternatives to it. At least one action is required.
 *
 * @example
 * allowGlobalActions('graph:edge:add')
 */
export const allowGlobalActions = (
  ...actions: [GlobalAction, ...GlobalAction[]]
): AllowGlobalActionsRule => ({ kind: 'global-actions', actions });

/**
 * Allows the request when the user holds `action` and the request body value
 * at `path` equals `value`. Use it to let a narrower global action cover one
 * kind of request on a route that requires a broader one.
 *
 * @example
 * // POST /vertex requires `graph:vertex:add`, but `team:create` may add teams.
 * allowAlternateGlobalActionForBodyValue({
 *   path: 'collection',
 *   value: 'team',
 *   action: 'team:create',
 * })
 */
export const allowAlternateGlobalActionForBodyValue = (
  args: Omit<AllowAlternateGlobalActionForBodyValueRule, 'kind'>,
): AllowAlternateGlobalActionForBodyValueRule => ({ kind: 'alternate-global-action-for-body-value', ...args });

/**
 * Allows the request when the user holds `action`, the vertex id in the request
 * body `target` has no edges, and the vertex is in one of `collections`. Use it
 * to let a narrower global action attach the first edge to a new vertex.
 *
 * @example
 * // POST /edge requires `graph:edge:add`, but `team:create` may connect a new team.
 * allowAlternateGlobalActionForUnconnectedTarget({
 *   action: 'team:create',
 *   collections: ['team'],
 * })
 */
export const allowAlternateGlobalActionForUnconnectedTarget = (
  args: Omit<AllowAlternateGlobalActionForUnconnectedTargetRule, 'kind'>,
): AllowAlternateGlobalActionForUnconnectedTargetRule => ({ kind: 'alternate-global-action-for-unconnected-target', ...args });

/**
 * Allows the request when the user holds `team:role:manage` and every edge
 * checked is a user to team edge that does not involve the requesting user.
 * `edgeFrom` selects the edge to check: `body` uses the `source` and `target`
 * in the request body, `param` uses the stored edge with the `:id` route param,
 * and `both` checks the two (for edits).
 *
 * @example
 * allowTeamRoleManageForEdge({ edgeFrom: 'body' })
 */
export const allowTeamRoleManageForEdge = (
  args: Omit<AllowTeamRoleManageForEdgeRule, 'kind'>,
): AllowTeamRoleManageForEdgeRule => ({ kind: 'team-role-manage-for-edge', ...args });

/**
 * Allows the request when the user holds `team:role:manage` and the vertex with
 * the `:id` route param is a team.
 *
 * @example
 * allowTeamRoleManageForTeam()
 */
export const allowTeamRoleManageForTeam = (): AllowTeamRoleManageForTeamRule => ({
  kind: 'team-role-manage-for-team',
});

/**
 * Allows the request when the user has `permission` on the target graph object
 * (the user's graph permissions, for example as an owner of the target). The
 * target id comes from the `:id`-style route param named by
 * `graphIdFromParamKey` or the request body path `graphIdFromBodyPath`.
 * Checked after the other rules because it sets the permission mask on the
 * request; `sudoMaskKey` names a query flag that raises the mask to `sudo`.
 *
 * @example
 * allowGraphPermission({
 *   graphObjectType: 'vertex',
 *   graphIdFromParamKey: 'id',
 *   permission: 'update',
 * })
 */
export const allowGraphPermission = (args: AllowGraphPermissionArgs): AllowGraphPermissionRule => ({
  kind: 'graph-permission',
  ...args,
});

/**
 * Allows the request when any of the rules match; the request is denied when
 * none do. Rules are evaluated in a fixed order by kind, not by declaration
 * order. Routes with neither this nor `@RequireGlobalAction` only require an
 * authenticated user. Repeated use on a route adds to its rules.
 *
 * @example
 * @RequireAnyOf(
 *   allowGlobalActions('graph:edge:add'),
 *   allowTeamRoleManageForEdge({ edgeFrom: 'body' }),
 *   allowGraphPermission({
 *     graphObjectType: 'vertex',
 *     graphIdFromBodyPath: 'target',
 *     permission: 'update',
 *   }),
 * )
 */
export const RequireAnyOf =
  (...rules: [AllowRule, ...AllowRule[]]): MethodDecorator =>
    (_target, _key, descriptor) => {
      const existing: AllowRule[] =
        Reflect.getMetadata(REQUIRE_METADATA_KEY, descriptor.value) ?? [];
      Reflect.defineMetadata(
        REQUIRE_METADATA_KEY,
        [...existing, ...rules],
        descriptor.value,
      );
    };

/**
 * Shorthand for `@RequireAnyOf(allowGlobalActions(...actions))`: allows the
 * request when the user holds every one of the given global actions and denies
 * it otherwise. Combine with `@RequireAnyOf` to add alternative rules.
 */
export const RequireGlobalAction = (
  ...actions: [GlobalAction, ...GlobalAction[]]
) => RequireAnyOf(allowGlobalActions(...actions));
