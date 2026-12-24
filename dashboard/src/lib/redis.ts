import Redis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379/0';

declare global {
  // eslint-disable-next-line no-var
  var __agRedisClient: Redis | undefined;
}

function createRedisInstance(lazy = true): Redis {
  const client = new Redis(REDIS_URL, {
    connectTimeout: 1500,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    lazyConnect: lazy,
    enableOfflineQueue: false,
    retryStrategy(times) {
      if (times > 3) {
        return Math.min(times * 1000, 5000);
      }
      return Math.min(times * 250, 1500);
    },
  });

  client.on('error', () => {
    // Prevent unhandled error crashes when Redis is temporarily offline
  });

  return client;
}

export async function getRedis(): Promise<Redis | null> {
  try {
    if (!global.__agRedisClient) {
      global.__agRedisClient = createRedisInstance(true);
    }
    const client = global.__agRedisClient;

    if (client.status === 'wait' || client.status === 'end' || client.status === 'close') {
      if (client.status === 'end') {
        global.__agRedisClient = createRedisInstance(true);
        await global.__agRedisClient.connect();
        return global.__agRedisClient;
      }
      await client.connect();
    } else if (client.status === 'connecting' || client.status === 'reconnecting') {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Redis connect timeout')), 1200);
        client.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        client.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    }

    const pong = await client.ping();
    if (pong === 'PONG') {
      return client;
    }
    return null;
  } catch {
    return null;
  }
}

export function createRedisSubscriber(): Redis {
  const sub = new Redis(REDIS_URL, {
    connectTimeout: 1500,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    retryStrategy(times) {
      if (times > 2) return null;
      return 300;
    },
  });

  sub.on('error', () => {
    // Silence unhandled errors on subscriber disconnect/offline
  });

  return sub;
}
