import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';

describe('intention channel email template', () => {
  const template = readFileSync(
    resolve(__dirname, '../../../scripts/db/templates/intention-channel-notification-email.ejs'),
    'utf8',
  );
  const context = {
    user: { name: 'Test user' },
    channel: 'smoke-test',
    serviceName: 'service',
    environmentName: 'development',
    outcome: 'failure',
    projectName: 'project',
    intention: 'intention-id',
    brokerUrl: 'http://localhost:3000',
    collectionId: 'service-id',
  };

  it('renders when optional trigger and URL are absent', () => {
    const html = ejs.render(template, context);
    expect(html).toContain('smoke-test');
    expect(html).not.toContain('Trigger:');
    expect(html).not.toContain('Job URL:');
  });

  it('renders optional trigger and URL independently', () => {
    const withTrigger = ejs.render(template, { ...context, triggerId: 'trigger-1' });
    expect(withTrigger).toContain('Trigger: trigger-1');
    expect(withTrigger).not.toContain('Job URL:');

    const withUrl = ejs.render(template, { ...context, eventUrl: 'https://example.test/job' });
    expect(withUrl).toContain('Job URL: https://example.test/job');
    expect(withUrl).not.toContain('Trigger:');
  });
});
