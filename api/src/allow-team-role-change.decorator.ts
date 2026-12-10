import { SetMetadata } from '@nestjs/common';

export const ALLOW_TEAM_ROLE_CHANGE_METADATA_KEY = 'allow-team-role-change';
export type AllowTeamRoleChangeArgs = {
  /** Where the edge being changed comes from: the request body or the stored edge (by `:id` param). */
  edgeFrom: 'body' | 'param' | 'both';
};

/**
 * Allows users with the `team:role:manage` global action to change user->team
 * edges (team roles) as long as the edge does not involve the requesting user.
 */
export const AllowTeamRoleChange = (arg: AllowTeamRoleChangeArgs) =>
  SetMetadata(ALLOW_TEAM_ROLE_CHANGE_METADATA_KEY, arg);
