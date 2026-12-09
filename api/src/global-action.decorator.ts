import { SetMetadata } from '@nestjs/common';
import { GlobalAction } from './policy/dto/global-action.dto';

export const GLOBAL_ACTION_METADATA_KEY = 'global-action';

/**
 * Allows the request when the logged in user is allowed all of the given
 * global actions by the global actions policy. Other `@Allow...` decorators
 * can still allow the request when the user does not hold the actions.
 */
export const RequireGlobalAction = (...args: GlobalAction[]) =>
  SetMetadata(GLOBAL_ACTION_METADATA_KEY, args);
