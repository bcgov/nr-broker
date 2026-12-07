import { createMock } from '@golevelup/ts-vitest';
import { MongoEntityRepository } from '@mikro-orm/mongodb';
import { ObjectId } from 'mongodb';
import { RedisClientType } from 'redis';
import { describe, expect, it, vi } from 'vitest';
import { CollectionConfigEntity } from '../entity/collection-config.entity';
import { VertexEntity } from '../entity/vertex.entity';
import { CollectionMongoRepository } from '../mongo/collection-mongo.repository';
import { GraphMongoRepository } from '../mongo/graph-mongo.repository';
import { PersistenceRedisUtilService } from '../persistence-redis-util.service';
import { GraphRedisRepository } from './graph-redis.repository';

describe('GraphRedisRepository reindex batches', () => {
  it('limits the vertex query and waits for each Redis write', async () => {
    const id = new ObjectId();
    const vertex = createMock<VertexEntity>({ _id: id, id: id.toString(), collection: 'project', name: 'Example' });
    const find = vi.fn().mockResolvedValue([vertex]);
    let finishWrite: () => void = () => undefined;
    const write = vi.fn(() => new Promise<void>((resolve) => {
      finishWrite = resolve;
    }));
    const repo = new GraphRedisRepository(
      createMock<GraphMongoRepository>(),
      createMock<CollectionMongoRepository>({ getCollectionByVertexId: vi.fn().mockResolvedValue({}) }),
      createMock<PersistenceRedisUtilService>(),
      createMock<MongoEntityRepository<CollectionConfigEntity>>({
        findOne: vi.fn().mockResolvedValue({ fields: {} }),
        findAll: vi.fn().mockResolvedValue([{ collection: 'project' }]),
      }),
      createMock<MongoEntityRepository<VertexEntity>>({ find }),
      createMock<RedisClientType>({ json: { set: write } }),
    );

    const pending = repo.reindexCacheBatch(null, 1);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    let done = false;
    void pending.then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    finishWrite();
    await expect(pending).resolves.toBe(id.toString());
    expect(find).toHaveBeenCalledWith(
      { collection: { $in: ['project'] } },
      { orderBy: { _id: 'ASC' }, limit: 1 },
    );
  });

  it('uses the last id as an exclusive cursor and completes a short batch', async () => {
    const find = vi.fn().mockResolvedValue([]);
    const repo = new GraphRedisRepository(
      createMock<GraphMongoRepository>(),
      createMock<CollectionMongoRepository>(),
      createMock<PersistenceRedisUtilService>(),
      createMock<MongoEntityRepository<CollectionConfigEntity>>({
        findAll: vi.fn().mockResolvedValue([{ collection: 'project' }]),
      }),
      createMock<MongoEntityRepository<VertexEntity>>({ find }),
      createMock<RedisClientType>(),
    );
    const id = new ObjectId();
    await expect(repo.reindexCacheBatch(id.toString(), 100)).resolves.toBeNull();
    expect(find).toHaveBeenCalledWith(
      { collection: { $in: ['project'] }, _id: { $gt: id } },
      { orderBy: { _id: 'ASC' }, limit: 100 },
    );
  });

  it('waits for other writes to finish before reporting a batch failure', async () => {
    const ids = [new ObjectId(), new ObjectId()];
    const vertices = ids.map((id) =>
      createMock<VertexEntity>({ _id: id, id: id.toString(), collection: 'project', name: 'Example' }),
    );
    let finishWrite: () => void = () => undefined;
    const write = vi.fn()
      .mockRejectedValueOnce(new Error('Redis write failed'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        finishWrite = resolve;
      }));
    const repo = new GraphRedisRepository(
      createMock<GraphMongoRepository>(),
      createMock<CollectionMongoRepository>({ getCollectionByVertexId: vi.fn().mockResolvedValue({}) }),
      createMock<PersistenceRedisUtilService>(),
      createMock<MongoEntityRepository<CollectionConfigEntity>>({
        findOne: vi.fn().mockResolvedValue({ fields: {} }),
        findAll: vi.fn().mockResolvedValue([{ collection: 'project' }]),
      }),
      createMock<MongoEntityRepository<VertexEntity>>({ find: vi.fn().mockResolvedValue(vertices) }),
      createMock<RedisClientType>({ json: { set: write } }),
    );

    const pending = repo.reindexCacheBatch(null, 2);
    const result = pending.catch((error: Error) => error);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    let done = false;
    void result.then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    finishWrite();
    await expect(result).resolves.toMatchObject({ message: 'Redis write failed' });
  });
});
