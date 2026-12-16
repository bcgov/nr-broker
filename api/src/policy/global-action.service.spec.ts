import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GLOBAL_ACTIONS } from './dto/global-action.dto';
import { GlobalActionService } from './global-action.service';
import { PolicyService } from './policy.service';

function createService(evaluate: ReturnType<typeof vi.fn>) {
  return new GlobalActionService({ evaluate } as unknown as PolicyService);
}

describe('GlobalActionService', () => {
  it('evaluates the policy with unique, sorted roles and caches the result', () => {
    const evaluate = vi.fn(() => ['team:create']);
    const service = createService(evaluate);

    const first = service.getAllowedActions(['b', 'a', 'b']);
    const second = service.getAllowedActions(['a', 'b']);

    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledWith('broker/global/allowed/actions', {
      roles: ['a', 'b'],
    });
    expect(first).toBe(second);
    expect(service.isAllowed(['a', 'b'], 'team:create')).toBe(true);
    expect(service.isAllowed(['a', 'b'], 'graph:edge:add')).toBe(false);
  });

  it('allows nothing and retries when the policy returns no result', () => {
    const evaluate = vi
      .fn()
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(['team:create']);
    const service = createService(evaluate);

    expect(service.getAllowedActions(['admin']).size).toBe(0);
    expect(service.getAllowedActions(['admin']).has('team:create')).toBe(true);
    expect(evaluate).toHaveBeenCalledTimes(2);
  });

  it('reads roles from userinfo and ignores invalid values', () => {
    expect(
      GlobalActionService.rolesFromUserInfo({ client_roles: ['admin', 1] }),
    ).toEqual(['admin']);
    expect(GlobalActionService.rolesFromUserInfo({})).toEqual([]);
    expect(
      GlobalActionService.rolesFromUserInfo({ client_roles: 'admin' }),
    ).toEqual([]);
  });
});

describe('global action catalog', () => {
  it('matches the actions in the Rego catalog', () => {
    const rego = readFileSync(
      resolve(__dirname, '../../../opa/policies/global/catalog.rego'),
      'utf8',
    );
    const regoActions = [...rego.matchAll(/^\t"([^"]+)",$/gm)].map(
      (match) => match[1],
    );
    expect([...regoActions].sort()).toEqual([...GLOBAL_ACTIONS].sort());
  });
});
