import { TestBed } from '@angular/core/testing';
import { CURRENT_USER } from '../app-initialize.factory';
import { PermissionService } from './permission.service';
import { GlobalAction } from './policy/dto/global-action.dto';
import { UserPermissionDto } from './persistence/dto/user-permission.dto';

function createService(globalActions?: GlobalAction[]) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [{ provide: CURRENT_USER, useValue: { globalActions } }],
  });
  return TestBed.inject(PermissionService);
}

const permissions = {
  sudo: ['owned'],
  update: [],
  delete: [],
  approve: [],
} as unknown as UserPermissionDto;

describe('PermissionService', () => {
  it('allows only the global actions from the logged in user', () => {
    const service = createService(['team:create']);
    expect(service.can('team:create')).toBe(true);
    expect(service.can('graph:edge:add')).toBe(false);
  });

  it('allows nothing when the user has no global actions', () => {
    expect(createService().can('team:create')).toBe(false);
  });

  it('overrides object permissions with permission global actions', () => {
    expect(createService([]).hasSudo(permissions, 'other')).toBe(false);
    expect(createService([]).hasSudo(permissions, 'owned')).toBe(true);
  });

  it('allows any object when the permission global action is held', () => {
    expect(createService(['permission:sudo']).hasSudo(permissions, 'other')).toBe(true);
  });
});
