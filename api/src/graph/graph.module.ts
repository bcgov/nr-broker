import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { UtilModule } from '../util/util.module';
import { GraphController } from './graph.controller';
import { GraphService } from './graph.service';
import { AuthModule } from '../auth/auth.module';
import { RedisModule } from '../redis/redis.module';
import { AwsModule } from '../aws/aws.module';
import { BullModule } from '../bull/bull.module';
import { IntentionSyncService } from './sync/intention-sync.service';
import { OpensearchSyncService } from './sync/opensearch-sync.service';
import { CatalogGraphSyncService } from './sync/catalog-graph-sync.service';
import { CatalogInstanceSyncService } from './sync/catalog-instance-sync.service';
import { CatalogSyncService } from './sync/catalog-sync.service';
import { PolicyModule } from '../policy/policy.module';
import { GraphReindexService } from './graph-reindex.service';
import { GraphReindexQueueService } from './graph-reindex-queue.service';
import { GraphReindexWorkerService } from './graph-reindex-worker.service';

/**
 * The graph module allows users to interact with the graph database.
 */
@Module({
  imports: [
    AuthModule,
    AwsModule,
    AuditModule,
    PersistenceModule,
    RedisModule,
    UtilModule,
    BullModule,
    PolicyModule,
  ],
  controllers: [GraphController],
  providers: [
    GraphService,
    GraphReindexService,
    GraphReindexQueueService,
    GraphReindexWorkerService,
    IntentionSyncService,
    OpensearchSyncService,
    CatalogGraphSyncService,
    CatalogInstanceSyncService,
    CatalogSyncService,
  ],
  exports: [GraphService, IntentionSyncService, CatalogSyncService],
})
export class GraphModule {}
