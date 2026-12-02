import { createMock } from '@golevelup/ts-vitest';
import type { ConnectionOptions } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REDIS_QUEUES } from '../constants';
import { GraphReindexQueueService } from './graph-reindex-queue.service';
import { GraphReindexService } from './graph-reindex.service';
import { GraphReindexWorkerService } from './graph-reindex-worker.service';

const { workers } = vi.hoisted(() => ({
  workers: [] as Array<{
    queue: string;
    processor: string;
    options: { concurrency: number };
    handlers: Record<string, (...args: never[]) => void>;
    close: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...await importOriginal<typeof import('bullmq')>(),
  Worker: class {
    handlers: Record<string, (...args: never[]) => void> = {};
    close = vi.fn().mockResolvedValue(undefined);

    constructor(
      public queue: string,
      public processor: string,
      public options: { concurrency: number },
    ) {
      workers.push(this);
    }

    on(event: string, handler: (...args: never[]) => void) {
      this.handlers[event] = handler;
      return this;
    }
  },
}));

afterEach(() => {
  workers.length = 0;
});

describe('GraphReindexWorkerService', () => {
  it('starts a globally serial worker using a child-process processor', async () => {
    const setGlobalConcurrency = vi.fn().mockResolvedValue(undefined);
    const service = new GraphReindexWorkerService(
      createMock<ConnectionOptions>(),
      createMock<GraphReindexQueueService>({
        getQueue: vi.fn().mockReturnValue({ setGlobalConcurrency }),
      }),
      createMock<GraphReindexService>(),
    );

    await service.onModuleInit();
    expect(setGlobalConcurrency).toHaveBeenCalledWith(1);
    expect(workers).toHaveLength(1);
    expect(workers[0].queue).toBe(REDIS_QUEUES.GRAPH_REINDEX);
    expect(workers[0].processor).toMatch(/graph-reindex\.processor\.js$/);
    expect(workers[0].options.concurrency).toBe(1);
    await service.onModuleDestroy();
    expect(workers[0].close).toHaveBeenCalledOnce();
  });
});
