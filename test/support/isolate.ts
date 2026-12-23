import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';

// AppModule starts timers and the MQTT reconciler at boot. Never apply a developer's
// broker passwords, session keys or queue name to a disposable test database.
const id = randomUUID();
process.env.MQTT_ADMIN_PASSWORD = '';
process.env.MQTT_PASSWORD = '';
process.env.SESSION_QUEUE = 'oneul-test-' + id;
process.env.REDIS_NAMESPACE = 'test-' + id;

// BullMQ retains delayed jobs and metadata after close. Remove only this
// suite's generated keys after all its Nest instances have shut down.
afterAll(async () => {
  const url = process.env.DATABASE_URL;
  if (!url || !new URL(url).pathname.startsWith('/oneul_test_')) return;
  if (/\/(app|mqtt)\.e2e-spec\.ts$/.test(expect.getState().testPath ?? ''))
    return;
  const redis = new Redis({
    host: process.env.REDIS_HOST ?? '127.0.0.1',
    port: Number(process.env.REDIS_PORT ?? 6379),
    maxRetriesPerRequest: 1,
    connectTimeout: 1500,
  });
  try {
    for (const pattern of [
      'bull:oneul-test-' + id + ':*',
      'oneul:test-' + id + ':*',
    ]) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          200,
        );
        if (keys.length) await redis.unlink(...keys);
        cursor = next;
      } while (cursor !== '0');
    }
  } finally {
    redis.disconnect();
  }
});
