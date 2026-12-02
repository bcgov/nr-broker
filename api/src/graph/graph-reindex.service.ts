import { ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RedisClientType } from 'redis';
import { REDIS_QUEUES } from '../constants';
import { GraphRepository } from '../persistence/interfaces/graph.repository';
import { GraphReindexQueueService } from './graph-reindex-queue.service';

const REINDEX_STATE_KEY = 'graph-reindex:state';
const REINDEX_STATE_TTL_SECONDS = 24 * 60 * 60;
const REINDEX_BATCH_SIZE = 100;

interface ReindexState {
  id: string;
  initialized: boolean;
  cursor: string | null;
}

@Injectable()
export class GraphReindexService {
  private readonly logger = new Logger(GraphReindexService.name);

  constructor(
    @Inject('REDIS_CLIENT') private readonly redis: RedisClientType,
    private readonly queue: GraphReindexQueueService,
    private readonly graph: GraphRepository,
  ) {}

  public async start(): Promise<void> {
    const state: ReindexState = { id: randomUUID(), initialized: false, cursor: null };
    const acquired = await this.redis.set(REINDEX_STATE_KEY, JSON.stringify(state), {
      NX: true,
      EX: REINDEX_STATE_TTL_SECONDS,
    });
    if (!acquired) {
      throw new ConflictException('A graph reindex is already in progress.');
    }
    try {
      await this.enqueue(state.id);
    } catch (error) {
      await this.release(state.id);
      throw error;
    }
  }

  public async process(id: string): Promise<void> {
    const raw = await this.redis.get(REINDEX_STATE_KEY);
    if (typeof raw !== 'string') {
      throw new Error(`Graph reindex ${id} has no active state.`);
    }
    const state = JSON.parse(raw) as ReindexState;
    if (state.id !== id) {
      this.logger.warn(`Ignoring an outdated graph reindex job for ${id}.`);
      return;
    }
    if (!state.initialized) {
      await this.graph.beginReindexCache();
      state.initialized = true;
      await this.save(state);
    }

    const cursor = await this.graph.reindexCacheBatch(state.cursor, REINDEX_BATCH_SIZE);
    if (cursor === null) {
      await this.graph.finishReindexCache();
      await this.release(id);
      this.logger.log(`Graph reindex ${id} completed.`);
      return;
    }
    state.cursor = cursor;
    await this.save(state);
    await this.enqueue(id);
  }

  public async fail(id: string): Promise<void> {
    await this.release(id);
  }

  private async enqueue(id: string): Promise<void> {
    await this.queue.getQueue().add(REDIS_QUEUES.GRAPH_REINDEX, { id });
  }

  private async save(state: ReindexState): Promise<void> {
    const result = await this.redis.eval(
      `local current = redis.call('GET', KEYS[1])
       if not current or cjson.decode(current).id ~= ARGV[1] then return 0 end
       redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
       return 1`,
      {
        keys: [REINDEX_STATE_KEY],
        arguments: [state.id, JSON.stringify(state), String(REINDEX_STATE_TTL_SECONDS)],
      },
    );
    if (result !== 1) {
      throw new Error(`Graph reindex ${state.id} lost its active state.`);
    }
  }

  private async release(id: string): Promise<void> {
    await this.redis.eval(
      `local current = redis.call('GET', KEYS[1])
       if current and cjson.decode(current).id == ARGV[1] then
         return redis.call('DEL', KEYS[1])
       end
       return 0`,
      { keys: [REINDEX_STATE_KEY], arguments: [id] },
    );
  }
}
