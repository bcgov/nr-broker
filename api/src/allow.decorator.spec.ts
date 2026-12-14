import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ALLOW_METADATA_KEY,
  AllowAnyOf,
  allowGlobalActions,
  allowTeamRoleManageForTeam,
} from './allow.decorator';
import { RequireGlobalAction } from './global-action.decorator';

describe('AllowAnyOf', () => {
  it('keeps the rules of every decorator on a route', () => {
    class TestController {
      @RequireGlobalAction('collection:sync')
      @AllowAnyOf(allowTeamRoleManageForTeam())
      sync() {
        return undefined;
      }
    }

    expect(
      Reflect.getMetadata(ALLOW_METADATA_KEY, TestController.prototype.sync),
    ).toEqual([allowTeamRoleManageForTeam(), allowGlobalActions('collection:sync')]);
  });
});
