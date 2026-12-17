import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';

describe('intention event email template', () => {
  const template = readFileSync(
    resolve(__dirname, '../../../scripts/db/templates/intention-event-notification-email.ejs'),
    'utf8',
  );
  const context = {
    user: { name: 'Test user' },
    channel: 'application-deployed',
    serviceName: 'service',
    environmentName: 'development',
    outcome: 'failure',
    projectName: 'project',
    userName: 'Deploy user',
    intention: 'intention-id',
    brokerUrl: 'http://localhost:3000',
    collectionId: 'service-id',
  };

  it('renders the channel and omits optional fields when absent', () => {
    const html = ejs.render(template, context);
    expect(html).toContain('application-deployed');
    expect(html).toContain('Deploy user');
    expect(html).not.toContain('Trigger');
    expect(html).not.toContain('Job URL');
  });

  it('renders optional trigger and URL independently', () => {
    const withTrigger = ejs.render(template, { ...context, triggerId: 'trigger-1' });
    expect(withTrigger).toContain('Trigger');
    expect(withTrigger).toContain('trigger-1');
    expect(withTrigger).not.toContain('Job URL');

    const withUrl = ejs.render(template, { ...context, eventUrl: 'https://example.test/job' });
    expect(withUrl).toContain('Job URL');
    expect(withUrl).toContain('https://example.test/job');
    expect(withUrl).not.toContain('Trigger');
  });

  it('omits the deployed-by section when the user name is absent', () => {
    const html = ejs.render(template, { ...context, userName: undefined });
    expect(html).not.toContain('Deployed by');
  });
});
