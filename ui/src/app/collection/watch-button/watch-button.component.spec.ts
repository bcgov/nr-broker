import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { WatchButtonComponent } from './watch-button.component';

describe('WatchButtonComponent', () => {
  let fixture: ComponentFixture<WatchButtonComponent>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [WatchButtonComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    fixture = TestBed.createComponent(WatchButtonComponent);
    fixture.componentRef.setInput('vertexId', 'service-vertex');
    fixture.componentRef.setInput('watchConfigs', [
      { channel: 'application-deployed', title: 'Deployment', description: '', events: [
        { event: 'failure', title: 'Failure', description: '' },
      ] },
      { channel: 'smoke-test', title: 'Smoke test', description: '', events: [
        { event: 'failure', title: 'Failure', description: '' },
      ] },
    ]);
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne((request) => request.url.endsWith('/service-vertex/watch')).flush({
      watches: [{ channel: 'application-deployed', events: ['failure'] }],
      defaultWatches: [],
    });
    fixture.detectChanges();
  });

  it('does not select a newly configured channel in an existing explicit watch', () => {
    expect(fixture.componentInstance.channelSelections()).toEqual([
      { channel: 'application-deployed', events: ['failure'] },
      { channel: 'smoke-test', events: [] },
    ]);
  });

  it('saves unselected channels without an empty events array', () => {
    vi.spyOn(TestBed.inject(MatDialog), 'open').mockReturnValue({
      afterClosed: () => of([
        { channel: 'application-deployed', events: [] },
        { channel: 'smoke-test', events: ['failure'] },
      ]),
    } as never);

    fixture.componentInstance.enableCustom();
    const request = http.expectOne((req) => req.method === 'POST' && req.url.endsWith('/service-vertex/watch'));
    expect(request.request.body).toEqual({ watches: [
      { channel: 'application-deployed' },
      { channel: 'smoke-test', events: ['failure'] },
    ] });
    request.flush({});
  });

  it('treats a default channel without event filters as subscribed to all its events', async () => {
    fixture.componentRef.setInput('vertexId', 'default-service');
    fixture.detectChanges();
    http.expectOne((request) => request.url.endsWith('/default-service/watch')).flush({
      watches: [],
      defaultWatches: [{ channel: 'smoke-test' }],
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.channelSelections()).toEqual([
      { channel: 'application-deployed', events: [] },
      { channel: 'smoke-test', events: ['failure'] },
    ]);
  });
});
