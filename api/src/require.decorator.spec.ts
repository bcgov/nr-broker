import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  REQUIRE_METADATA_KEY,
  RequireAnyOf,
  allowGlobalActions,
  allowTeamRoleManageForTeam,
} from './require.decorator';
import { RequireGlobalAction } from './require.decorator';

describe('RequireAnyOf', () => {
  it('keeps the rules of every decorator on a route', () => {
    class TestController {
      @RequireGlobalAction('collection:sync')
      @RequireAnyOf(allowTeamRoleManageForTeam())
      sync() {
        return undefined;
      }
    }

    expect(
      Reflect.getMetadata(REQUIRE_METADATA_KEY, TestController.prototype.sync),
    ).toEqual([allowTeamRoleManageForTeam(), allowGlobalActions('collection:sync')]);
  });
});
