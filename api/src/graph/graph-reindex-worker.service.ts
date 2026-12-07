import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { ConnectionOptions, Job } from 'bullmq';
import { join } from 'path';
import { BULL_STALLED_INTERVAL_MS, QUEUE_PROCESSING, REDIS_QUEUES } from '../constants';
import { GraphReindexQueueService } from './graph-reindex-queue.service';
import { GraphReindexService } from './graph-reindex.service';

@Injectable()
export class GraphReindexWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GraphReindexWorkerService.name);
  private worker?: Worker;

  constructor(
    @Inject('BULL_REDIS_CONNECTION') private readonly connection: ConnectionOptions,
    private readonly queue: GraphReindexQueueService,
    private readonly reindex: GraphReindexService,
  ) {}

  public async onModuleInit(): Promise<void> {
    const enabled = QUEUE_PROCESSING.split(',').map((value) => value.trim());
    if (!enabled.includes('all') && !enabled.includes(REDIS_QUEUES.GRAPH_REINDEX)) {
      return;
    }
    await this.queue.getQueue().setGlobalConcurrency(1);
    this.worker = new Worker(
      REDIS_QUEUES.GRAPH_REINDEX,
      join(__dirname, 'graph-reindex.processor.js'),
      { connection: this.connection, concurrency: 1, stalledInterval: BULL_STALLED_INTERVAL_MS },
    );
    this.worker.on('error', (error: Error) => {
      this.logger.error(`Graph reindex worker error: ${error.message}`, error.stack);
    });
    this.worker.on('failed', (job: Job<{ id: string }> | undefined, error: Error) => {
      this.logger.error(`Graph reindex job ${job?.id} failed: ${error.message}`, error.stack);
      if (job) {
        void this.reindex.fail(job.data.id).catch((releaseError: unknown) => {
          this.logger.error('Failed to release graph reindex state', releaseError);
        });
      }
    });
    this.logger.log('Graph reindex worker started.');
  }

  public async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
