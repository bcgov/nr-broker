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

  /**
   * Returns if the user has the specified global action.
   * @param action The user's actions can also include permission actions, which are checked
   * directly by the helper functions below.
   * @returns boolean
   */
  public can(action: Exclude<GlobalAction, 'permission:sudo' | 'permission:update' | 'permission:delete' | 'permission:approve'>) {
    return this.globalActions.has(action);
  }

  /**
   * Returns if the user has sudo permission for the specified vertex.
   * @param permissions The user's object permissions.
   * @param vertex The vertex to check.
   * @returns boolean
   */
  public hasSudo(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.globalActions.has('permission:sudo') ||
      permissions.sudo.indexOf(vertex) !== -1
    );
  }

  /**
   * Returns if the user has update permission for the specified vertex.
   * @param permissions The user's object permissions.
   * @param vertex The vertex to check.
   * @returns boolean
   */
  public hasUpdate(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.globalActions.has('permission:update') ||
      permissions.update.indexOf(vertex) !== -1
    );
  }

  /**
   * Returns if the user has delete permission for the specified vertex.
   * @param permissions The user's object permissions.
   * @param vertex The vertex to check.
   * @returns boolean
   */
  public hasDelete(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.globalActions.has('permission:delete') ||
      permissions.delete.indexOf(vertex) !== -1
    );
  }

  /**
   * Returns if the user has approve permission for the specified vertex.
   * @param permissions The user's object permissions.
   * @param vertex The vertex to check.
   * @returns boolean
   */
  public hasApprove(permissions: UserPermissionDto, vertex: string) {
    if (!permissions) {
      return false;
    }
    return (
      this.globalActions.has('permission:approve') ||
      permissions.approve.indexOf(vertex) !== -1
    );
  }
}
