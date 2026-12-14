import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_METADATA_KEY,
  allowAlternateGlobalActionForBodyValue,
  allowGlobalActions,
  allowGraphPermission,
  allowTeamRoleManageForTeam,
} from '../require.decorator';
import { GlobalAction } from '../policy/dto/global-action.dto';
import { GlobalActionService } from '../policy/global-action.service';
import { BrokerOidcAuthGuard } from './broker-oidc-auth.guard';

function createGuard(
  metadata: Record<string, unknown>,
  allowed: GlobalAction[],
) {
  const reflector = {
    get: vi.fn((key: string) => metadata[key]),
  } as unknown as Reflector;
  const globalActionService = {
    getAllowedActionsForUserInfo: vi.fn(() => new Set(allowed)),
  } as unknown as GlobalActionService;
  return new BrokerOidcAuthGuard(
    {} as never,
    {} as never,
    {} as never,
    reflector,
    globalActionService,
  );
}

function createContext(request: Record<string, unknown>) {
  return {
    getHandler: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const request = (body: unknown = {}) => ({
  isAuthenticated: () => true,
  user: { userinfo: { client_roles: [] } },
  body,
  params: {},
  query: {},
});

describe('BrokerOidcAuthGuard global actions', () => {
  it('rejects unauthenticated requests', async () => {
    const guard = createGuard({}, []);
    await expect(
      guard.canActivate(
        createContext({ ...request(), isAuthenticated: () => false }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows authenticated users on routes without allow rules', async () => {
    const guard = createGuard({}, []);
    expect(await guard.canActivate(createContext(request()))).toBe(true);
  });

  it('allows a route when the user holds every required action', async () => {
    const guard = createGuard(
      { [REQUIRE_METADATA_KEY]: [allowGlobalActions('graph:edge:add')] },
      ['graph:edge:add'],
    );
    expect(await guard.canActivate(createContext(request()))).toBe(true);
  });

  it('denies a route when the user lacks a required action', async () => {
    const guard = createGuard(
      { [REQUIRE_METADATA_KEY]: [allowGlobalActions('graph:edge:add')] },
      ['team:create'],
    );
    expect(await guard.canActivate(createContext(request()))).toBe(false);
  });

  it('allows team user sync only for team vertices with team:role:manage', async () => {
    const metadata = {
      [REQUIRE_METADATA_KEY]: [
        allowGlobalActions('collection:sync'),
        allowTeamRoleManageForTeam(),
      ],
    };
    const id = '507f1f77bcf86cd799439011';
    const syncRequest = { ...request(), params: { id } };
    const guardFor = (collection: string, allowed: GlobalAction[]) => {
      const reflector = {
        get: vi.fn((key: string) => metadata[key as keyof typeof metadata]),
      } as unknown as Reflector;
      const globalActionService = {
        getAllowedActionsForUserInfo: vi.fn(() => new Set(allowed)),
      } as unknown as GlobalActionService;
      return new BrokerOidcAuthGuard(
        {} as never,
        { getVertex: vi.fn(async () => ({ collection })) } as never,
        {} as never,
        reflector,
        globalActionService,
      );
    };

    expect(
      await guardFor('team', ['team:role:manage']).canActivate(
        createContext(syncRequest),
      ),
    ).toBe(true);
    expect(
      await guardFor('project', ['team:role:manage']).canActivate(
        createContext(syncRequest),
      ),
    ).toBe(false);
  });

  it('applies a body value only when the user holds its action', async () => {
    const metadata = {
      [REQUIRE_METADATA_KEY]: [
        allowGlobalActions('graph:vertex:add'),
        allowAlternateGlobalActionForBodyValue({
          path: 'collection',
          value: 'team',
          action: 'team:create',
        }),
      ],
    };
    const body = { collection: 'team' };

    expect(
      await createGuard(metadata, ['team:create']).canActivate(
        createContext(request(body)),
      ),
    ).toBe(true);
    expect(
      await createGuard(metadata, []).canActivate(createContext(request(body))),
    ).toBe(false);
    expect(
      await createGuard(metadata, ['team:create']).canActivate(
        createContext(request({ collection: 'project' })),
      ),
    ).toBe(false);
  });

  it('allows when any rule matches and checks graph permission rules last', async () => {
    const metadata = {
      [REQUIRE_METADATA_KEY]: [
        allowGraphPermission({
          graphObjectType: 'vertex',
          graphIdFromParamKey: 'id',
        }),
        allowAlternateGlobalActionForBodyValue({
          path: 'collection',
          value: 'team',
          action: 'team:create',
        }),
      ],
    };
    const getCollectionByKeyValue = vi.fn();
    const reflector = {
      get: vi.fn((key: string) => metadata[key as keyof typeof metadata]),
    } as unknown as Reflector;
    const guard = new BrokerOidcAuthGuard(
      { getCollectionByKeyValue } as never,
      {} as never,
      {} as never,
      reflector,
      {
        getAllowedActionsForUserInfo: vi.fn(() => new Set(['team:create'])),
      } as never,
    );

    expect(
      await guard.canActivate(
        createContext(request({ collection: 'team' })),
      ),
    ).toBe(true);
    expect(getCollectionByKeyValue).not.toHaveBeenCalled();
  });

  it('denies when rules are set but none match', async () => {
    const metadata = {
      [REQUIRE_METADATA_KEY]: [
        allowGlobalActions('graph:vertex:add'),
        allowTeamRoleManageForTeam(),
      ],
    };
    expect(
      await createGuard(metadata, ['team:create']).canActivate(
        createContext(request()),
      ),
    ).toBe(false);
  });
});
