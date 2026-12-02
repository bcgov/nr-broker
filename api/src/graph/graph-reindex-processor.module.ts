import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { MongoDriver } from '@mikro-orm/mongodb';
import { ReflectMetadataProvider } from '@mikro-orm/decorators/legacy';
import { buildBullConnection } from '../bull/bull.service';
import { getMongoDbConnectionUrl } from '../persistence/mongo/mongo.util';
import { PersistenceModule } from '../persistence/persistence.module';
import { GraphReindexQueueService } from './graph-reindex-queue.service';
import { GraphReindexService } from './graph-reindex.service';

@Module({
  imports: [
    MikroOrmModule.forRoot({
      autoLoadEntities: true,
      clientUrl: getMongoDbConnectionUrl(),
      driver: MongoDriver,
      ensureIndexes: false,
      metadataProvider: ReflectMetadataProvider,
    }),
    PersistenceModule,
  ],
  providers: [
    { provide: 'BULL_REDIS_CONNECTION', useFactory: buildBullConnection },
    GraphReindexQueueService,
    GraphReindexService,
  ],
})
export class GraphReindexProcessorModule {}
