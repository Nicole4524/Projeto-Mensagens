import { readFileSync } from 'node:fs';
import Redis from 'ioredis';

const lua = (nome) => readFileSync(new URL(`./lua/${nome}.lua`, import.meta.url), 'utf8');

export const redis = new Redis({
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT || 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  enableAutoPipelining: true,
  maxRetriesPerRequest: 2,
  commandTimeout: 5000,
});

redis.on('error', (err) => console.error(`[redis] ${err.message}`));

redis.defineCommand('mensagem', { numberOfKeys: 9, lua: lua('mensagem') });
redis.defineCommand('encerramento', { numberOfKeys: 4, lua: lua('encerramento') });
