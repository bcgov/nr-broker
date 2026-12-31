# Every global action. A global action does not refer to a specific object;
# object level access (owners, sudo, and so on) is handled outside of policy.
#
# Keep this set aligned with GLOBAL_ACTIONS in
# api/src/policy/dto/global-action.dto.ts.
package broker.global.catalog

all := {
	"graph:cache:reset",
	"graph:sync",
	"graph:edge:add",
	"graph:edge:edit",
	"graph:edge:delete",
	"graph:edge:provenance:delete",
	"graph:vertex:add",
	"graph:vertex:edit",
	"graph:vertex:delete",
	"graph:vertex:provenance:delete",
	"collection:user:import",
	"collection:sync",
	"collection:broker-account:token:generate",
	"collection:broker-account:token:revoke",
	"collection:broker-account:usage:view",
	"collection:service:secure:view",
	"collection:tag:edit",
	"github:catalog:scan",
	"communication:test",
	"policy:audit-hash:view",
	"team:create",
	"team:role:manage",
	"permission:sudo",
	"permission:update",
	"permission:delete",
	"permission:approve",
}
