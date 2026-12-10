import { Injectable } from '@nestjs/common';
import delve from 'dlv';
import {
  OAUTH2_CLIENT_MAP_DOMAIN,
  OAUTH2_CLIENT_MAP_EMAIL,
  OAUTH2_CLIENT_MAP_GUID,
  OAUTH2_CLIENT_MAP_NAME,
  OAUTH2_CLIENT_MAP_USERNAME,
  OAUTH2_CLIENT_MAP_ROLES,
  OAUTH2_CLIENT_DOMAIN,
} from '../constants';
import { UserRolesDto } from '../collection/dto/user-roles.dto';
import { UserAliasEmbeddable } from '../persistence/entity/user.entity';

@Injectable()
export class UserUtil {
  /**
   * Roles claim from OIDC userinfo as an array of strings.
   */
  public static rolesFromUserInfo(userInfo: unknown): string[] {
    const roles = delve(userInfo as object, OAUTH2_CLIENT_MAP_ROLES, []);
    return Array.isArray(roles)
      ? roles.filter((role): role is string => typeof role === 'string')
      : [];
  }

  public mapUserToUserRolesDto(
    vertex: string,
    userInfo: any,
    alias: UserAliasEmbeddable[] | undefined = undefined,
  ) {
    const userRoles = new UserRolesDto(vertex);

    userRoles.domain = OAUTH2_CLIENT_MAP_DOMAIN
      ? delve(userInfo, OAUTH2_CLIENT_MAP_DOMAIN)
      : OAUTH2_CLIENT_DOMAIN;
    userRoles.email = delve(userInfo, OAUTH2_CLIENT_MAP_EMAIL);
    userRoles.guid = delve(userInfo, OAUTH2_CLIENT_MAP_GUID);
    userRoles.name = delve(userInfo, OAUTH2_CLIENT_MAP_NAME);
    userRoles.roles = UserUtil.rolesFromUserInfo(userInfo);
    userRoles.username = delve(
      userInfo,
      OAUTH2_CLIENT_MAP_USERNAME,
      '',
    ).toLowerCase();
    if (alias) {
      userRoles.alias = alias;
    }
    return userRoles;
  }
}
