import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';

@Injectable()
export class RuntimeRedis implements OnModuleDestroy {
  private readonly logger = new Logger(RuntimeRedis.name);
  private readonly client = new Redis({
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    lazyConnect: true,
    connectTimeout: 1500,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
  });
  private readonly namespace =
    'oneul:' +
    (process.env.REDIS_NAMESPACE ||
      new URL(process.env.DATABASE_URL!).pathname.slice(1)) +
    ':';

  constructor() {
    this.client.on('error', () => this.logger.warn('인증 Redis 연결 오류'));
  }

  key(key: string) {
    return this.namespace + key;
  }

  async run<T>(operation: (redis: Redis) => Promise<T>): Promise<T> {
    try {
      return await operation(this.client);
    } catch {
      throw new ServiceUnavailableException('인증 저장소가 응답하지 않습니다');
    }
  }

  onModuleDestroy() {
    this.client.disconnect();
  }
}
