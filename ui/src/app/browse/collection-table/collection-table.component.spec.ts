import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { CONFIG_ARR, CONFIG_RECORD, CURRENT_USER } from '../../app-initialize.factory';
import { vi } from 'vitest';

import { CollectionTableComponent } from './collection-table.component';
import { ScreenService } from '../../util/screen.service';

// Build a per-collection config record so each collection can control its own
// `showUserRoles` flag.
function buildConfigRecord(showUserRolesByCollection: Record<string, boolean> = {}) {
  return new Proxy(
    {},
    {
      get: (_t, prop: string) => ({
        edges: [],
        color: '000000',
        name: prop,
        browseFields: [],
        fields: {},
        fieldDefaultSort: { field: 'name', direction: 1 },
        showUserRoles: showUserRolesByCollection[prop] === true,
      }),
    },
  );
}

describe('CollectionTableComponent', () => {
  let component: CollectionTableComponent;
  let fixture: ComponentFixture<CollectionTableComponent>;
  let screenSize: ReturnType<typeof signal<'wide' | 'narrow'>>;

  // Creates the component with the given per-collection config record and the
  // `collection` input already set so the component's effects can run safely.
  // Returns the component so callers can set the remaining inputs and re-detect.
  async function create(
    collection: 'user' | 'service' | 'team' | 'project' = 'service',
    showUserRolesByCollection: Record<string, boolean> = {},
  ): Promise<CollectionTableComponent> {
    screenSize = signal<'wide' | 'narrow'>('wide');
    await TestBed.configureTestingModule({
      imports: [CollectionTableComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: CONFIG_ARR, useValue: [] },
        { provide: CONFIG_RECORD, useValue: buildConfigRecord(showUserRolesByCollection) },
        {
          provide: ScreenService,
          useValue: {
            screenSize,
            isDesktopLarge: () => screenSize() === 'wide',
            isXLarge: () => screenSize() === 'wide',
          },
        },
        {
          provide: CURRENT_USER,
          useValue: {
            domain: 'idir',
            email: 'test@example.com',
            guid: '1',
            name: 'Test',
            username: 'test',
            roles: [],
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CollectionTableComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('collection', collection);
    fixture.detectChanges();
    return component;
  }

  it('should create', async () => {
    const comp = await create('service');
    expect(comp).toBeTruthy();
  });

  describe('owner column', () => {
    function owners(count: number) {
      return Array.from({ length: count }, (_, index) => ({
        vertex: { id: `owner-${index}`, name: `Owner ${index + 1}`, collection: 'user' as const },
        edge: { id: `edge-${index}`, name: 'owner', source: `owner-${index}`, target: 'team-1', is: 0, it: 0 },
      }));
    }

    function teamRow(count: number) {
      return {
        type: 'vertex' as const,
        collection: { id: 'team-1', vertex: { id: 'team-1' }, name: 'Team' },
        vertex: { id: 'team-1', collection: 'team' as const, name: 'Team' },
        upstream: owners(count),
        downstream: [],
      };
    }

    it('shows up to two owners as buttons', async () => {
      await create('team');
      component.data.set([
        {
          collection: { id: 'team-1', vertex: { id: 'team-1' }, name: 'Team' },
          upstream: owners(2),
        } as any,
      ]);
      fixture.detectChanges();

      expect(
        fixture.nativeElement.querySelectorAll(
          'button[aria-label^="Open owner"]',
        ).length,
      ).toBe(2);
      expect(fixture.nativeElement.querySelector('.owner-menu-trigger')).toBeNull();
    });

    it('shows a menu instead of buttons when there are more than two owners', async () => {
      await create('team');
      component.data.set([
        {
          collection: { id: 'team-1', vertex: { id: 'team-1' }, name: 'Team' },
          upstream: owners(3),
        } as any,
      ]);
      fixture.detectChanges();

      expect(
        fixture.nativeElement.querySelectorAll(
          'button[aria-label^="Open owner"]',
        ).length,
      ).toBe(0);
      expect(
        fixture.nativeElement.querySelector('.owner-menu-trigger')?.getAttribute('aria-label'),
      ).toBe('Show 3 owners');
      const openInInspector = vi.spyOn(component, 'openInInspector');
      fixture.nativeElement.querySelector('.owner-menu-trigger').click();
      fixture.detectChanges();
      expect(openInInspector).not.toHaveBeenCalled();
    });

    [1, 2].forEach((count) => {
      it(`uses the owner menu for ${count} owners on narrow screens and updates on resize`, async () => {
        await create('team');
        component.data.set([teamRow(count)]);
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Open owner"]').length).toBe(count);
        screenSize.set('narrow');
        fixture.detectChanges();

        const trigger = fixture.nativeElement.querySelector('.owner-menu-trigger');
        expect(trigger?.getAttribute('aria-label')).toBe(`Show ${count} owners`);
        expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Open owner"]').length).toBe(0);

        screenSize.set('wide');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.owner-menu-trigger')).toBeNull();
        expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Open owner"]').length).toBe(count);
      });
    });

    it('does not show an empty owner menu on narrow screens', async () => {
      await create('team');
      screenSize.set('narrow');
      component.data.set([teamRow(0)]);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.owner-menu-trigger')).toBeNull();
      expect(fixture.nativeElement.querySelectorAll('button[aria-label^="Open owner"]').length).toBe(0);
    });
  });

  describe('showUserRoles (Roles button gating)', () => {
    it('shows the Roles button when viewing upstream users of a target that enables showUserRoles', async () => {
      await create('user', { repository: true });
      fixture.componentRef.setInput('direction', 'upstream');
      fixture.componentRef.setInput('target', {
        collection: 'repository',
        vertex: 'repo-1',
        name: 'My Repo',
        options: [],
      });
      fixture.detectChanges();
      expect(component.showUserRoles()).toBe(true);
    });

    it('hides the Roles button when viewing a non-user upstream connection even if the target enables showUserRoles', async () => {
      // Regression: a repository's upstream connections (service, team, project,
      // brokerAccount) must not show the Roles button.
      await create('service', { repository: true });
      fixture.componentRef.setInput('direction', 'upstream');
      fixture.componentRef.setInput('target', {
        collection: 'repository',
        vertex: 'repo-1',
        name: 'My Repo',
        options: [],
      });
      fixture.detectChanges();
      expect(component.showUserRoles()).toBe(false);
    });

    it('hides the Roles button for a downstream view of users', async () => {
      await create('user', { repository: true });
      fixture.componentRef.setInput('direction', 'downstream');
      fixture.componentRef.setInput('target', {
        collection: 'repository',
        vertex: 'repo-1',
        name: 'My Repo',
        options: [],
      });
      fixture.detectChanges();
      expect(component.showUserRoles()).toBe(false);
    });

    it('hides the Roles button when the target collection does not enable showUserRoles', async () => {
      await create('user', { project: false });
      fixture.componentRef.setInput('direction', 'upstream');
      fixture.componentRef.setInput('target', {
        collection: 'project',
        vertex: 'proj-1',
        name: 'My Project',
        options: [],
      });
      fixture.detectChanges();
      expect(component.showUserRoles()).toBe(false);
    });
  });
});
