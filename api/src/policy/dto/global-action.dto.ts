/**
 * The global actions a user may be allowed to perform. A global action does not
 * refer to a specific object; object level access (owners, sudo, and so on) is
 * handled separately. The `broker/global/allowed/actions` Rego policy decides
 * which of these actions a user holds based on the user's roles.
 *
 * Keep this list aligned with `opa/policies/global/catalog.rego`.
 */
export const GLOBAL_ACTIONS = [
  'graph:cache:reset',
  'graph:sync',
  'graph:edge:add',
  'graph:edge:edit',
  'graph:edge:delete',
  'graph:edge:provenance:delete',
  'graph:vertex:add',
  'graph:vertex:edit',
  'graph:vertex:delete',
  'graph:vertex:provenance:delete',
  'collection:user:import',
  'collection:sync',
  'collection:broker-account:token:generate',
  'collection:broker-account:token:revoke',
  'collection:broker-account:usage:view',
  'collection:service:secure:view',
  'collection:tag:edit',
  'github:catalog:scan',
  'communication:test',
  'policy:audit-hash:view',
  'team:create',
  'team:role:manage',
  'permission:sudo',
  'permission:update',
  'permission:delete',
  'permission:approve',
] as const;

export type GlobalAction = (typeof GLOBAL_ACTIONS)[number];
