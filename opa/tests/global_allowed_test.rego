package broker.global.allowed_test

import data.broker.global.allowed
import data.broker.global.catalog

actions_for(roles) := result if {
	result := {a | some a in allowed.actions with input as {"roles": roles}}
}

test_broker_admin_allowed_everything if {
	actions_for(["admin"]) == catalog.all
}

test_team_admin_adds_role_management if {
	actions := actions_for(["team_admin"])
	"team:role:manage" in actions
	"team:create" in actions
	not "graph:edge:add" in actions
	not "graph:vertex:delete" in actions
}

test_regular_user_has_only_baseline_actions if {
	actions_for([]) == {"team:create"}
	actions_for(["developer"]) == {"team:create"}
}

test_missing_or_invalid_roles_are_regular_user if {
	baseline := {"team:create"}
	{a | some a in allowed.actions with input as {}} == baseline
	{a | some a in allowed.actions with input as {"roles": "admin"}} == baseline
	{a | some a in allowed.actions with input as {"roles": [1, null, {}]}} == baseline
}

test_unknown_roles_are_ignored_alongside_known_roles if {
	actions_for(["new_role", "team_admin"]) == actions_for(["team_admin"])
	actions_for(["admin", "new_role"]) == catalog.all
}

test_result_is_sorted_array if {
	result := allowed.actions with input as {"roles": ["admin"]}
	result == sort(catalog.all)
}
