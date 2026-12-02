import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';
import { REDIS_QUEUES } from '../constants';

@Injectable()
export class GraphReindexQueueService implements OnModuleDestroy {
  private queue?: Queue;

  constructor(
    @Inject('BULL_REDIS_CONNECTION') private readonly connection: ConnectionOptions,
  ) {}

  public getQueue(): Queue {
    this.queue ??= new Queue(REDIS_QUEUES.GRAPH_REINDEX, {
      connection: this.connection,
      defaultJobOptions: { removeOnComplete: true },
    });
    return this.queue;
  }

  public async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }
}
