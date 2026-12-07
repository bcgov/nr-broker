import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSlideToggleHarness } from '@angular/material/slide-toggle/testing';

import { IntentionPanelComponent } from './intention-panel.component';

describe('IntentionPanelComponent', () => {
  let component: IntentionPanelComponent;
  let fixture: ComponentFixture<IntentionPanelComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IntentionPanelComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(IntentionPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('id', '1');
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne((request) => request.url.endsWith('/v1/intention/1')).flush({
      id: '1',
      event: { provider: 'pipeline', reason: 'Job triggered' },
      user: {},
      transaction: { outcome: 'rejected' },
      actions: [{
        id: 'install',
        action: 'package-installation',
        service: { project: 'project', name: 'service', environment: 'test' },
        ruleViolation: { message: 'Not allowed', key: 'package.version' },
        package: { name: 'package', version: '1.0' },
      }],
    });
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('toggles inline help for intention and conditional action fields', async () => {
    const toggle = await TestbedHarnessEnvironment.loader(fixture).getHarness(MatSlideToggleHarness);
    const text = () => fixture.nativeElement.textContent as string;

    expect(await toggle.isChecked()).toBe(false);
    expect(text()).not.toContain('A short description of what triggered the use of Broker.');
    expect(text()).not.toContain('The action field and value associated with the rule violation.');

    await toggle.check();
    expect(text()).toContain('A short description of what triggered the use of Broker.');
    expect(text()).toContain('The action field and value associated with the rule violation.');
    expect(text()).toContain('The recorded package version.');

    await toggle.uncheck();
    expect(text()).not.toContain('A short description of what triggered the use of Broker.');
    expect(text()).not.toContain('The action field and value associated with the rule violation.');
    expect(text()).toContain('Job triggered');
  });
});
