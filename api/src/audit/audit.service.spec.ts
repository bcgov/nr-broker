import { beforeEach, describe, it, expect, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { AuditService } from './audit.service';
import { AxiosError } from 'axios';
import { createMock } from '@golevelup/ts-vitest';
import { AuditStreamerService } from './audit-streamer.service';
import { UserUtil } from '../util/user.util';
import { ActionEmbeddable, ENVIRONMENT_NAMES } from '../intention/entity/action.embeddable';
import { CloudEmbeddable } from '../intention/entity/cloud.embeddable';
import { IntentionEntity } from '../intention/entity/intention.entity';
import { IntentionServiceEmbeddable } from '../intention/entity/intention-service.embeddable';
import { TransactionEmbeddable } from '../intention/entity/transaction.embeddable';
import { EventEmbeddable } from '../intention/entity/event.embeddable';

describe('AuditService', () => {
  let service: AuditService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [AuditService],
    })
      .useMocker(() => {
        return vi.fn();
      })
      .compile();

    service = module.get<AuditService>(AuditService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it.each([
    {
      cloud: CloudEmbeddable.fromDto({
        source: { provider: 'aws', region: 'source-region', propStrategy: 'merge' },
        target: { provider: 'azure', region: 'target-region', propStrategy: 'replace' },
      }),
      expected: {
        origin: { provider: 'aws', region: 'source-region', propStrategy: 'merge', prop: {} },
        target: { provider: 'azure', region: 'target-region', propStrategy: 'replace', prop: {} },
      },
    },
    {
      cloud: CloudEmbeddable.fromDto({ target: { provider: 'azure' } }),
      expected: { target: { provider: 'azure', prop: {} } },
    },
    { cloud: undefined, expected: undefined },
  ])('maps action clouds to audit origin and target', ({ cloud, expected }) => {
    const stream = createMock<AuditStreamerService>();
    const auditService = new AuditService(stream, createMock<UserUtil>());
    const intention = {
      event: new EventEmbeddable('test', 'test'),
      transaction: new TransactionEmbeddable('transaction-hash', 'transaction-token'),
    } as IntentionEntity;
    const action = {
      id: 'action-id',
      cloud,
      service: new IntentionServiceEmbeddable(ENVIRONMENT_NAMES.TEST, 'service', 'project'),
      trace: new TransactionEmbeddable('trace-hash', 'trace-token'),
    } as ActionEmbeddable;

    auditService.recordIntentionActionLifecycle(undefined, intention, action, 'start');

    const document = JSON.parse(JSON.stringify(stream.putRecord.mock.calls[0][0]));
    expect(document.cloud).toEqual(expected);
    if (document.cloud) {
      expect(document.cloud).not.toHaveProperty('source');
    }
  });

  it('records GitHub catalog diagnostics as a dedicated audit event', () => {
    const putRecord = vi.fn();
    const auditService = new AuditService({ putRecord } as any, {} as any);
    const failure = new Error('GitHub query failed');

    auditService.recordGitHubCatalogSync(
      'end',
      'failure',
      'GitHub catalog scan failed',
      {
        organization: 'example',
        repository: 'service',
        repositoryId: 'repository-id',
        repositoryUrl: 'https://github.com/example/service',
        failure,
      },
    );

    expect(putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'GitHub catalog scan failed',
        event: expect.objectContaining({
          action: 'sync-github-catalog',
          type: 'end',
          outcome: 'failure',
        }),
        labels: expect.objectContaining({
          github_organization: 'example',
          github_repository: 'service',
          repository_id: 'repository-id',
        }),
        url: { full: 'https://github.com/example/service' },
        error: { type: 'Error', message: 'GitHub query failed' },
      }),
    );
  });

  it.each([
    new AxiosError('Access denied', 'ERR_BAD_REQUEST', undefined, undefined, { status: 403 } as any),
    { state: 'partial', errorCode: '403', errorMessage: 'Access denied' },
  ])('preserves error codes and messages in sync audit records', (failure) => {
    const putRecord = vi.fn();
    const auditService = new AuditService({ putRecord } as any, {} as any);

    auditService.recordToolsSync('end', 'failure', 'Tool secret sync failed', undefined, undefined, failure);

    expect(putRecord).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ code: '403', message: 'Access denied' }),
    }));
  });

  it('records graph sync events with a separate audit action', () => {
    const putRecord = vi.fn();
    const auditService = new AuditService({ putRecord } as any, {} as any);
    const failure = Object.assign(new Error('Sync service unavailable'), { code: '503' });

    auditService.recordGraphSync('end', 'failure', 'Graph sync failed', undefined, undefined, failure);

    expect(putRecord).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Graph sync failed',
      event: expect.objectContaining({
        action: 'sync-graph',
        type: 'end',
        outcome: 'failure',
      }),
      error: expect.objectContaining({ code: '503', message: 'Sync service unavailable' }),
    }));
  });

  it('records a policy decision with the supplied decision id', () => {
    const putRecord = vi.fn();
    const auditService = new AuditService({ putRecord } as any, {} as any);

    auditService.recordPolicyDecision(
      'success',
      undefined,
      {
        id: 'decision-uuid-1',
        revision: 'rev',
        source: 'none',
        duration: Temporal.Duration.from({
          seconds: 0,
          milliseconds: 1,
          microseconds: 500,
        }),
        entrypoint: 'broker/graph/provenance/allow',
        start: Temporal.Instant.from('2026-12-22T10:00:00.000Z'),
        end: Temporal.Instant.from('2026-12-22T10:00:00.0015Z'),
        request: { headers: {}, ip: '10.0.0.1' },
      },
    );

    expect(putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          action: 'policy-decision',
          id: 'decision-uuid-1',
          // The rounded duration in milliseconds, like the other events.
          duration: 2,
          duration_ns: 1_500_000,
          // The instants are serialized as ISO strings.
          start: '2026-12-22T10:00:00Z',
          end: '2026-12-22T10:00:00.0015Z',
        }),
      }),
    );
  });

  it('records the request user on a policy decision', () => {
    const putRecord = vi.fn();
    const userUtil = createMock<UserUtil>();
    userUtil.mapUserToUserRolesDto.mockReturnValue({
      domain: 'example.gov.bc.ca',
      email: 'user@example.gov.bc.ca',
      guid: 'user-guid',
      name: 'Example User',
      roles: ['developer'],
      username: 'exampleuser',
    } as any);
    const auditService = new AuditService({ putRecord } as any, userUtil);

    auditService.recordPolicyDecision('success', undefined, {
      id: 'decision-uuid-2',
      revision: 'rev',
      source: 'file policy.wasm',
      duration: Temporal.Duration.from({ milliseconds: 5 }),
      entrypoint: 'broker/graph/provenance/allow',
      start: Temporal.Instant.from('2026-12-22T10:00:00.000Z'),
      end: Temporal.Instant.from('2026-12-22T10:00:00.005Z'),
      request: {
        headers: {},
        ip: '10.0.0.1',
        user: { userinfo: { sub: 'user-guid' } },
      },
    });

    expect(putRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        user: expect.objectContaining({
          domain: 'example.gov.bc.ca',
          email: 'user@example.gov.bc.ca',
          full_name: 'Example User',
          id: 'user-guid',
          name: 'exampleuser',
          roles: ['developer'],
        }),
      }),
    );
  });
});
