import { createMock } from '@golevelup/ts-vitest';
import { ConflictException } from '@nestjs/common';
import { RedisClientType } from 'redis';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REDIS_QUEUES } from '../constants';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { GraphReindexQueueService } from './graph-reindex-queue.service';
import { GraphReindexService } from './graph-reindex.service';

describe('GraphReindexService', () => {
  let state: string | null;
  const enqueue = vi.fn();
  const begin = vi.fn();
  const batch = vi.fn();
  const finish = vi.fn();
  let service: GraphReindexService;

  beforeEach(() => {
    vi.resetAllMocks();
    state = null;
    const redis = createMock<RedisClientType>({
      get: vi.fn(async () => state),
      set: vi.fn(async (_key, value) => {
        if (state) return null;
        state = String(value);
        return 'OK';
      }),
      eval: vi.fn(async (script, options) => {
        const [id, value] = options.arguments;
        if (!state || JSON.parse(state).id !== id) return 0;
        if (script.includes("redis.call('DEL'")) {
          state = null;
        } else {
          state = value;
        }
        return 1;
      }),
    });
    service = new GraphReindexService(
      redis,
      createMock<GraphReindexQueueService>({
        getQueue: vi.fn().mockReturnValue({ add: enqueue }),
      }),
      createMock<GraphRepository>({
        beginReindexCache: begin,
        reindexCacheBatch: batch,
        finishReindexCache: finish,
      }),
    );
  });

  it('queues one rebuild and rejects overlapping requests', async () => {
    await service.start();
    await expect(service.start()).rejects.toBeInstanceOf(ConflictException);
    expect(enqueue).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledWith(
      REDIS_QUEUES.GRAPH_REINDEX,
      { id: expect.any(String) },
    );
  });

  it('processes bounded batches using the saved cursor and finishes', async () => {
    batch.mockResolvedValueOnce('next-cursor').mockResolvedValueOnce(null);
    await service.start();
    const id = enqueue.mock.calls[0][1].id;

    await service.process(id);
    expect(begin).toHaveBeenCalledOnce();
    expect(batch).toHaveBeenNthCalledWith(1, null, 100);
    expect(enqueue).toHaveBeenCalledTimes(2);

    await service.process(id);
    expect(begin).toHaveBeenCalledOnce();
    expect(batch).toHaveBeenNthCalledWith(2, 'next-cursor', 100);
    expect(finish).toHaveBeenCalledOnce();
    expect(state).toBeNull();
  });

  it('resumes from saved progress if a job runs again', async () => {
    batch.mockResolvedValueOnce('cursor-1').mockResolvedValueOnce('cursor-2');
    await service.start();
    const id = enqueue.mock.calls[0][1].id;
    await service.process(id);
    await service.process(id);
    expect(begin).toHaveBeenCalledOnce();
    expect(batch).toHaveBeenNthCalledWith(2, 'cursor-1', 100);
  });

  it('releases the active state when enqueueing fails', async () => {
    enqueue.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(service.start()).rejects.toThrow('Redis unavailable');
    expect(state).toBeNull();
  });

  it('does not let an old job release or process a newer rebuild', async () => {
    await service.start();
    const oldId = enqueue.mock.calls[0][1].id;
    await service.fail(oldId);
    await service.start();
    const currentState = state;
    await service.process(oldId);
    await service.fail(oldId);
    expect(state).toBe(currentState);
    expect(begin).not.toHaveBeenCalled();
  });
});
