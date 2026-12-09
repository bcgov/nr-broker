import { Injectable, inject } from '@angular/core';
import { CURRENT_USER } from '../app-initialize.factory';
import { UserPermissionDto } from './persistence/dto/user-permission.dto';
import { UserSelfDto } from './persistence/dto/user.dto';
import { GlobalAction } from './policy/dto/global-action.dto';

@Injectable({
  providedIn: 'root',
})
export class PermissionService {
  readonly user = inject<UserSelfDto>(CURRENT_USER);

  /**
   * Global actions the policy allows for the logged in user. They are static
   * for the session, so the list loaded with the user on start up is used.
   */
  private readonly globalActions: ReadonlySet<GlobalAction>;
  constructor() {
    this.globalActions = new Set(this.user?.globalActions ?? []);
  }

  public can(action: GlobalAction) {
    return this.globalActions.has(action);
  }

  public hasSudo(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return this.can('permission:sudo') || permissions.sudo.indexOf(vertex) !== -1;
  }

  public hasUpdate(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.can('permission:update') || permissions.update.indexOf(vertex) !== -1
    );
  }

  public hasDelete(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.can('permission:delete') || permissions.delete.indexOf(vertex) !== -1
    );
  }

  public hasApprove(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.can('permission:approve') ||
      permissions.approve.indexOf(vertex) !== -1
    );
  }
}
