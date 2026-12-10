import { SetMetadata } from '@nestjs/common';

export const ALLOW_TEAM_USER_SYNC_METADATA_KEY = 'allow-team-user-sync';

/**
 * Allows users with the `team:role:manage` global action to queue a user sync
 * for a team. The team vertex id is read from the `:id` route param.
 */
export const AllowTeamUserSync = () =>
  SetMetadata(ALLOW_TEAM_USER_SYNC_METADATA_KEY, true);
