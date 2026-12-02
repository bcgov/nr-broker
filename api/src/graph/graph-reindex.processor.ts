import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MikroORM, RequestContext } from '@mikro-orm/core';
import type { Job } from 'bullmq';
import { GraphReindexProcessorModule } from './graph-reindex-processor.module';
import { GraphReindexService } from './graph-reindex.service';

const logger = new Logger('GraphReindexProcessor');
let app: ReturnType<typeof NestFactory.createApplicationContext> | undefined;

export default async function process(job: Job<{ id: string }>): Promise<void> {
  app ??= NestFactory.createApplicationContext(GraphReindexProcessorModule);
  const context = await app;
  const reindex = context.get(GraphReindexService);
  try {
    await RequestContext.create(context.get(MikroORM).em, () => reindex.process(job.data.id));
  } catch (error) {
    try {
      await reindex.fail(job.data.id);
    } catch (releaseError) {
      logger.error('Failed to release graph reindex state', releaseError);
    }
    throw error;
  }
}
