import { describe, expect, it } from 'vitest';
import { UserUtil } from './user.util';

describe('UserUtil', () => {
  const util = new UserUtil();
  const map = (userInfo: unknown) =>
    util.mapUserToUserRolesDto('vertex', userInfo).roles;

  it('keeps only string roles from the roles claim', () => {
    expect(map({ client_roles: ['admin', 1, null, 'user'] })).toEqual([
      'admin',
      'user',
    ]);
  });

  it('returns an empty array when the roles claim is missing or not an array', () => {
    expect(map({})).toEqual([]);
    expect(map({ client_roles: 'admin' })).toEqual([]);
  });
});
