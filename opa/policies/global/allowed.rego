# METADATA
# scope: package
# title: Allowed global actions
# entrypoint: true
# description: >-
#   Lists the global actions a user may perform based on the user's roles. The
#   result is static for a logged in user.
#
#   Every user holds the regular user actions. A role adds the actions of its
#   policy document. A role without a policy document (a new role) adds
#   nothing, so unknown roles never cause an error or extra access.
#
#   To support a new role, add a policy document in this directory and map the
#   role to it in role_actions below.
# schemas:
#   - input:
#       $schema: http://json-schema.org/draft-07/schema#
#       title: Allowed global actions input
#       type: object
#       properties:
#         roles:
#           description: Role names from the user's token; may be omitted.
#           type: array
#           items:
#             type: string

package broker.global.allowed

import data.broker.global.broker_admin
import data.broker.global.regular_user
import data.broker.global.team_admin

# Role name in the user's token -> actions allowed by that role's policy document.
role_actions := {
	"admin": broker_admin.actions,
	"team_admin": team_admin.actions,
}

user_roles := input.roles if {
	is_array(input.roles)
} else := []

role_granted := {action |
	some role in user_roles
	is_string(role)
	some action in role_actions[role]
}

# Sorted so the result is a stable JSON array.
actions := sort(regular_user.actions | role_granted)
