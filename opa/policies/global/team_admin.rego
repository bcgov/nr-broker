# Team administrator (role "team_admin"): a regular user who can also manage
# team roles on any team. The API still limits this to user to team edges that
# do not involve the requesting user.
package broker.global.team_admin

import data.broker.global.regular_user

actions := regular_user.actions | {"team:role:manage"}
