# Team administrator

The `team_admin` role gives a user global access to manage team roles. It is added to the user's token roles (the same place as `admin`; see `OAUTH2_CLIENT_MAP_ROLES`).

Roles only decide which global actions a user may perform. The `opa/policies/global` policy documents map each role to its actions; see [Global actions](/dev_opa_policy.md#global-actions). A team administrator holds the `team:role:manage` global action in addition to the regular user actions.

## What a team administrator can do

- Assign, change, and revoke roles (user to team edges) for any team.
- Use the team members dialog in the UI on any team.

## Limits

- A team administrator cannot assign, change, or revoke a role that involves themselves. Another team administrator, an `admin`, or a team owner must make that change.
- If the team administrator is also an owner of the team, owner permissions still apply as usual.
- The action only covers user to team edges. It does not allow other graph changes; use `admin` for those.

## Enforcement

The API allows a route marked with `@RequireAnyOf(allowTeamRoleManageForEdge(...), ...)` (add, edit, and delete edge in `graph.controller.ts`) when the user holds `team:role:manage`, checked in `BrokerOidcAuthGuard`. For edits, both the stored edge and the requested edge must be user to team edges that do not involve the requesting user.

The team member dialog queues a user sync after changes through `POST /v1/collection/team/:id/sync-users` (`:id` is the team vertex id). The route is marked `@RequireAnyOf(allowTeamRoleManageForTeam(), ...)`, so users with `team:role:manage` may call it for team vertices only; other users need `collection:sync` or `sudo` on the team.
