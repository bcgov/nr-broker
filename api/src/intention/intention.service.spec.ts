import { beforeEach, describe, it, expect, vi } from 'vitest';
import { MikroORM } from '@mikro-orm/core';
import { of } from 'rxjs';
import { Test, TestingModule } from '@nestjs/testing';
import { IntentionService } from './intention.service';
import { BullService } from '../bull/bull.service';
import { AuditService } from '../audit/audit.service';
import { ActionService } from './action.service';
import { ActionUtil } from '../util/action.util';
import { CommunicationQueueService } from '../communication/communication-queue.service';
import { IntentionSyncService } from '../graph/sync/intention-sync.service';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { CollectionRepository } from '../persistence/interfaces/collection.repository';
import { IntentionRepository } from '../persistence/interfaces/intention.repository';
import { SystemRepository } from '../persistence/interfaces/system.repository';
import { PersistenceUtilService } from '../persistence/persistence-util.service';
import { IntentionUtilService } from './intention-util.service';
import { ValidatorUtil } from '../util/validator.util';
import { IntentionValidationRuleEngine } from './validation/intention-validation-rule.engine';
import { VaultService } from '../vault/vault.service';
import { BadRequestException } from '@nestjs/common';
import { IntentionDto } from './dto/intention.dto';
import { IntentionEntity } from './entity/intention.entity';
import { ObjectId } from 'mongodb';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

describe('IntentionService', () => {
  let service: IntentionService;
  let auditService: AuditService;
  let actionService: ActionService;
  let actionUtil: ActionUtil;
  let collectionRepository: CollectionRepository;
  let intentionRepository: IntentionRepository;
  let intentionValidationRuleEngine: IntentionValidationRuleEngine;
  let communicationQueueService: CommunicationQueueService;

  function validJwtUser() {
    const now = Math.floor(Date.now() / 1000);
    return {
      client_id: 'client-id',
      exp: now + 3600,
      iat: now,
      nbf: now,
      jti: 'jti-1',
      sub: 'sub-1',
    } as any;
  }

  beforeEach(async () => {
    auditService = {
      recordIntentionOpen: vi.fn(),
      recordActionAuthorization: vi.fn(),
      recordIntentionClose: vi.fn(),
    } as unknown as AuditService;
    actionService = {
      validate: vi.fn(),
    } as unknown as ActionService;
    actionUtil = new ActionUtil();
    communicationQueueService = {
      queue: vi.fn().mockResolvedValue(undefined),
    } as unknown as CommunicationQueueService;
    const intentionSync = {
      sync: vi.fn(),
    } as unknown as IntentionSyncService;
    collectionRepository = {
      getCollectionByKeyValue: vi.fn(),
      getCollectionById: vi.fn(),
      getCollectionByVertexId: vi.fn(),
      getCollectionConfigByName: vi.fn(),
    } as unknown as CollectionRepository;
    intentionRepository = {
      addIntention: vi.fn(),
      getIntentionByToken: vi.fn(),
      getVaultTokenAccessors: vi.fn().mockResolvedValue([]),
      removeVaultTokenAccessors: vi.fn(),
      closeIntention: vi.fn().mockResolvedValue(true),
    } as unknown as IntentionRepository;
    const systemRepository = {
      getRegisteryJwtByClaimJti: vi.fn(),
    } as unknown as SystemRepository;
    const persistenceUtilService = {
      getEnvMap: vi.fn(),
    } as unknown as PersistenceUtilService;
    const intentionUtilService = {
      convertUserDtoToEmbed: vi.fn(),
    } as unknown as IntentionUtilService;
    const validatorUtil = {
      validate: vi.fn(),
    } as unknown as ValidatorUtil;
    const graphRepository = {
      getUpstreamVertex: vi.fn(),
      getServiceDetails: vi.fn(),
      getVertexByParentIdAndName: vi.fn(),
      getBrokerAccountServices: vi.fn(),
    } as unknown as GraphRepository;
    intentionValidationRuleEngine = {
      validate: vi.fn(),
      getRules: vi.fn(),
    } as unknown as IntentionValidationRuleEngine;
    const bullService = {
      registerWorker: vi.fn(),
      registerLeaderJob: vi.fn(),
      enqueue: vi.fn(),
    } as unknown as BullService;
    const vaultService = {
      postAuthTokenRevokeAccessor: vi.fn().mockReturnValue(of({})) } as unknown as VaultService;
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IntentionService,
        { provide: AuditService, useValue: auditService },
        { provide: ActionService, useValue: actionService },
        { provide: ActionUtil, useValue: actionUtil },
        { provide: CommunicationQueueService, useValue: communicationQueueService },
        { provide: IntentionSyncService, useValue: intentionSync },
        { provide: GraphRepository, useValue: graphRepository },
        { provide: CollectionRepository, useValue: collectionRepository },
        { provide: IntentionRepository, useValue: intentionRepository },
        { provide: SystemRepository, useValue: systemRepository },
        { provide: PersistenceUtilService, useValue: persistenceUtilService },
        { provide: IntentionUtilService, useValue: intentionUtilService },
        { provide: ValidatorUtil, useValue: validatorUtil },
        { provide: IntentionValidationRuleEngine, useValue: intentionValidationRuleEngine },
        { provide: BullService, useValue: bullService },
        { provide: VaultService, useValue: vaultService },
        { provide: MikroORM, useValue: {} },
      ],
    }).compile();

    service = module.get<IntentionService>(IntentionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('quickStartPreflight', () => {
    it('should pass when there is exactly one action', () => {
      const intentionDto: IntentionDto = {
        actions: [{ action: 'backup' } as any],
      } as any as IntentionDto;

      expect(() => service.quickStartPreflight(intentionDto)).not.toThrow();
    });

    it('should throw when there are no actions', () => {
      const intentionDto: IntentionDto = {
        actions: [],
      } as any as IntentionDto;

      expect(() => service.quickStartPreflight(intentionDto)).toThrow(BadRequestException);
    });

    it('should throw when there are multiple actions', () => {
      const intentionDto: IntentionDto = {
        actions: [
          { action: 'backup' } as any,
          { action: 'install' } as any,
        ],
      } as any as IntentionDto;

      expect(() => service.quickStartPreflight(intentionDto)).toThrow(BadRequestException);
    });
  });

  describe('open', () => {
    it('should throw when no valid JWT user info', async () => {
      const req = { user: {} } as any;
      const intentionDto: IntentionDto = {
        actions: [{ action: 'backup' } as any],
      } as any as IntentionDto;

      await expect(service.open(req, intentionDto)).rejects.toThrow(BadRequestException);
    });

    it('should throw when TTL is below minimum', async () => {
      const req = { user: validJwtUser() } as any;
      const intentionDto: IntentionDto = {
        actions: [{ action: 'backup' } as any],
      } as any as IntentionDto;

      await expect(service.open(req, intentionDto, 10)).rejects.toThrow(BadRequestException);
    });

    it('should throw when TTL exceeds maximum', async () => {
      const req = { user: validJwtUser() } as any;
      const intentionDto: IntentionDto = {
        actions: [{ action: 'backup' } as any],
      } as any as IntentionDto;

      await expect(service.open(req, intentionDto, 2000)).rejects.toThrow(BadRequestException);
    });

    describe('notification channels', () => {
      const serviceId = new ObjectId();
      const vertexId = new ObjectId();

      function action(
        channel?: string,
        id = serviceId,
        actionName = 'package-configure',
      ) {
        return {
          action: actionName,
          channel,
          lifecycle: 'ended',
          service: {
            id,
            name: 'my-service',
            project: 'my-project',
            environment: 'development',
          },
          user: { full_name: 'User' },
        };
      }

      function intention(actions: ReturnType<typeof action>[]) {
        return {
          id: 'intention-id',
          actions,
          event: { url: 'https://ci.example/run/1', trigger: { id: 'run-1' } },
          transaction: { start: new Date().toISOString() },
        } as unknown as IntentionEntity;
      }

      it('accepts a non-empty action channel and rejects an intention channel', async () => {
        const payload = {
          event: { provider: 'test', reason: 'test' },
          user: { name: 'user' },
          actions: [{
            action: 'package-configure',
            id: 'configure',
            channel: 'smoke-test',
            provision: [],
            service: { name: 'my-service', project: 'my-project', environment: 'development' },
          }],
        };
        const options = { whitelist: true, forbidNonWhitelisted: true };
        expect(await validate(plainToInstance(IntentionDto, payload), options)).toHaveLength(0);
        expect(await validate(plainToInstance(IntentionDto, {
          ...payload,
          actions: [{ ...payload.actions[0], channel: '' }],
        }), options))
          .not.toHaveLength(0);
        expect(await validate(plainToInstance(IntentionDto, {
          ...payload,
          channel: 'smoke-test',
        }), options))
          .not.toHaveLength(0);
        expect(await validate(plainToInstance(IntentionDto, {
          ...payload,
          actions: [{ ...payload.actions[0], channel: 42 }],
        }), options)).not.toHaveLength(0);
      });

      it('accepts channels regardless of watch and service configuration', async () => {
        const accountId = new ObjectId();
        const account = { _id: accountId, vertex: new ObjectId() };
        vi.mocked(service['systemRepository'].getRegisteryJwtByClaimJti).mockResolvedValue(
          { accountId } as never,
        );
        vi.mocked(service['persistenceUtilService'].getEnvMap).mockResolvedValue({} as never);
        vi.mocked(collectionRepository.getCollectionByKeyValue).mockResolvedValue(
          { _id: serviceId, vertex: vertexId } as never,
        );
        vi.mocked(collectionRepository.getCollectionById).mockImplementation(async (collection) =>
          collection === 'brokerAccount' ? account as never : { vertex: vertexId } as never,
        );
        vi.mocked(service['graphRepository'].getBrokerAccountServices).mockResolvedValue([] as never);
        const request = { user: validJwtUser() } as never;
        const dto = {
          event: { provider: 'test', reason: 'test' },
          user: { name: 'user' },
          actions: [{
            action: 'package-configure',
            id: 'configure',
            channel: 'smoke-test',
            provision: [],
            service: { name: 'my-service', project: 'my-project', environment: 'development' },
          }],
        } as IntentionDto;

        await service.open(request, dto);
        expect(intentionRepository.addIntention).toHaveBeenCalledWith(
          expect.objectContaining({
            actions: [expect.objectContaining({ channel: 'smoke-test' })],
          }),
        );

        dto.actions[0].channel = 'unconfigured';
        await expect(service.open(request, dto)).resolves.toBeDefined();

        dto.actions[0].channel = 'smoke-test';
        dto.actions[0].service.name = 'missing-service';
        vi.mocked(collectionRepository.getCollectionByKeyValue).mockResolvedValue(null as never);
        await expect(service.open(request, dto)).resolves.toBeDefined();
        expect(intentionRepository.addIntention).toHaveBeenLastCalledWith(
          expect.objectContaining({
            actions: [expect.objectContaining({ channel: 'smoke-test' })],
          }),
        );

        dto.actions = [dto.actions[0]];
        dto.actions[0].channel = undefined;
        vi.mocked(collectionRepository.getCollectionByKeyValue).mockResolvedValue(
          { _id: serviceId, vertex: vertexId } as never,
        );
        await expect(service.open(request, dto)).resolves.toBeDefined();
      });

      it('notifies each distinct service and channel once using the intention outcome', async () => {
        const secondServiceId = new ObjectId();
        const secondVertexId = new ObjectId();
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([
            action('smoke-test'),
            action('smoke-test'),
            action('other-channel'),
            action('smoke-test', secondServiceId),
          ]),
        );
        vi.mocked(collectionRepository.getCollectionById).mockImplementation(async (_collection, id) =>
          ({ vertex: id === secondServiceId.toString() ? secondVertexId : vertexId }) as never,
        );
        vi.mocked(collectionRepository.getCollectionConfigByName).mockResolvedValue(
          {
            watches: [{
              channel: 'smoke-test',
              title: 'Smoke test',
              description: '',
              template: 'custom-smoke-template',
              events: [],
            }],
          } as never,
        );

        await service.close({} as never, 'token', 'failure', undefined);

        expect(communicationQueueService.queue).toHaveBeenCalledTimes(3);
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          vertexId.toString(),
          [{ ref: 'watch', value: 'smoke-test', event: 'failure' }],
          'custom-smoke-template',
          expect.objectContaining({ intention: 'intention-id', triggerId: 'run-1' }),
        );
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          vertexId.toString(),
          [{ ref: 'watch', value: 'other-channel', event: 'failure' }],
          'intention-event-notification',
          expect.objectContaining({ intention: 'intention-id' }),
        );
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          secondVertexId.toString(),
          [{ ref: 'watch', value: 'smoke-test', event: 'failure' }],
          'custom-smoke-template',
          expect.objectContaining({ collectionId: secondServiceId.toString() }),
        );
      });

      it('logs a failed enqueue without failing the closed intention', async () => {
        const secondServiceId = new ObjectId();
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([action('smoke-test'), action('smoke-test', secondServiceId)]),
        );
        vi.mocked(collectionRepository.getCollectionById).mockResolvedValue(
          { vertex: vertexId } as never,
        );
        vi.mocked(communicationQueueService.queue).mockRejectedValueOnce(new Error('queue unavailable'));
        const log = vi.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

        await expect(service.close({} as never, 'token', 'failure', undefined)).resolves.toBeDefined();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('queue unavailable'));
        expect(communicationQueueService.queue).toHaveBeenCalledTimes(2);
      });

      it('does not queue channel notifications when no action declares one', async () => {
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(intention([action()]));
        await service.close({} as never, 'token', 'failure', undefined);
        expect(communicationQueueService.queue).not.toHaveBeenCalled();
      });

      it('does not queue channel notifications when closing fails', async () => {
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([action('smoke-test')]),
        );
        vi.mocked(intentionRepository.closeIntention).mockResolvedValue(false);

        await service.close({} as never, 'token', 'failure', undefined);
        expect(communicationQueueService.queue).not.toHaveBeenCalled();
      });

      it('routes the intention outcome to the action channel', async () => {
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([action('smoke-test')]),
        );
        vi.mocked(collectionRepository.getCollectionById).mockResolvedValue(
          { vertex: vertexId } as never,
        );

        await service.close({} as never, 'token', 'unknown', undefined);
        expect(communicationQueueService.queue).toHaveBeenCalledTimes(1);
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          vertexId.toString(),
          [{ ref: 'watch', value: 'smoke-test', event: 'unknown' }],
          'intention-event-notification',
          expect.objectContaining({ outcome: 'unknown' }),
        );
      });

      it('uses the custom channel for a package installation when one is defined', async () => {
        const install = action('application-deployed', serviceId, 'package-installation');
        Object.assign(install.service, { instanceName: 'my-instance' });
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([install]),
        );
        vi.mocked(collectionRepository.getCollectionById).mockResolvedValue(
          { vertex: vertexId } as never,
        );
        vi.mocked(collectionRepository.getCollectionConfigByName).mockResolvedValue(
          {
            watches: [{
              channel: 'application-deployed',
              title: 'Deployment',
              description: '',
              template: 'intention-deployment-notification',
              events: [],
            }],
          } as never,
        );
        vi.mocked(service['graphRepository'].getVertexByParentIdAndName).mockResolvedValue(
          { id: new ObjectId() } as never,
        );
        vi.mocked(collectionRepository.getCollectionByVertexId).mockResolvedValue(
          { url: 'https://service.example' } as never,
        );

        await service.close({} as never, 'token', 'failure', undefined);
        expect(communicationQueueService.queue).toHaveBeenCalledTimes(1);
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          vertexId.toString(),
          [{ ref: 'watch', value: 'application-deployed', event: 'failure' }],
          'intention-deployment-notification',
          expect.objectContaining({
            channel: 'application-deployed',
            serviceInstanceUrl: 'https://service.example',
          }),
        );
        expect(service['graphRepository'].getVertexByParentIdAndName).toHaveBeenCalledWith(
          'serviceInstance',
          vertexId.toString(),
          'my-instance',
        );
      });

      it('defaults package installations without a channel to the deployment channel', async () => {
        vi.mocked(intentionRepository.getIntentionByToken).mockResolvedValue(
          intention([action(undefined, serviceId, 'package-installation')]),
        );
        vi.mocked(collectionRepository.getCollectionById).mockResolvedValue(
          { vertex: vertexId } as never,
        );

        await service.close({} as never, 'token', 'success', undefined);
        expect(communicationQueueService.queue).toHaveBeenCalledTimes(1);
        expect(communicationQueueService.queue).toHaveBeenCalledWith(
          'intention-event-notification',
          vertexId.toString(),
          [{ ref: 'watch', value: 'application-deployed', event: 'success' }],
          'intention-event-notification',
          expect.objectContaining({ channel: 'application-deployed' }),
        );
      });
    });
  });
});
