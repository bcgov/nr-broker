import { Injectable } from '@nestjs/common';
import { GlobalAction } from './dto/global-action.dto';
import { PolicyService } from './policy.service';
import { PolicyDecisionException } from './policy-decision.exception';
import { UserUtil } from '../util/user.util';

const MAX_CACHED_ROLE_SETS = 500;

/**
 * Resolves the global actions a user is allowed to perform from the user's
 * roles using the `broker/global/allowed/actions` policy.
 *
 * The allowed actions only depend on the roles and the loaded policy, so
 * results are cached per set of roles. This also means the policy decision is
 * audited once per role set rather than once per request. When no policy is
 * loaded or the evaluation fails, no actions are allowed.
 */
@Injectable()
export class GlobalActionService {
  private readonly cache = new Map<string, ReadonlySet<GlobalAction>>();

  constructor(private readonly policyService: PolicyService) {}

  getAllowedActions(roles: readonly string[]): ReadonlySet<GlobalAction> {
    const uniqueRoles = [...new Set(roles)].sort();
    const key = JSON.stringify(uniqueRoles);
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }
    let result;
    try {
      result = this.policyService.evaluate(
        'broker/global/allowed/actions',
        { roles: uniqueRoles },
      );
    } catch (error) {
      // Fail closed inside auth guards: a policy outage denies the action set
      // rather than failing every route. The failure is audited with its
      // decision id, so it remains traceable in the audit log.
      if (error instanceof PolicyDecisionException) {
        return new Set<GlobalAction>();
      }
      throw error;
    }
    const actions: ReadonlySet<GlobalAction> = new Set(result ?? []);
    // Do not cache a failure so a later successful evaluation is used.
    if (result !== undefined) {
      if (this.cache.size >= MAX_CACHED_ROLE_SETS) {
        this.cache.clear();
      }
      this.cache.set(key, actions);
    }
    return actions;
  }

  /**
   * Allowed actions for the OIDC userinfo of a logged in user.
   */
  getAllowedActionsForUserInfo(userinfo: unknown): ReadonlySet<GlobalAction> {
    return this.getAllowedActions(GlobalActionService.rolesFromUserInfo(userinfo));
  }

  isAllowed(roles: readonly string[], action: GlobalAction): boolean {
    return this.getAllowedActions(roles).has(action);
  }

  static rolesFromUserInfo(userinfo: unknown): string[] {
    return UserUtil.rolesFromUserInfo(userinfo);
  }
}
