import { GlobalAction } from './policy/dto/global-action.dto';
import { AllowAnyOf, allowGlobalActions } from './allow.decorator';

/**
 * Shorthand for `@AllowAnyOf(allowGlobalActions(...actions))`: allows the
 * request when the user holds every one of the given global actions and denies
 * it otherwise. Combine with `@AllowAnyOf` to add alternative rules.
 */
export const RequireGlobalAction = (
  ...actions: [GlobalAction, ...GlobalAction[]]
) => AllowAnyOf(allowGlobalActions(...actions));
