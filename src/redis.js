import { readFileSync } from 'node:fs';
import Redis from 'ioredis';

const lua = (nome) => readFileSync(new URL(`./lua/${nome}.lua`, import.meta.url), 'utf8');

// Várias conexões por API: evita que uma conexão única vire funil
// quando o Redis está em outra máquina.
const TAMANHO_POOL = Number(process.env.REDIS_POOL ?? 4);

const criarConexao = () => {
  const c = new Redis({
    host: process.env.REDIS_HOST || '127.0.0.1',
    port: Number(process.env.REDIS_PORT || 6379),
    password: process.env.REDIS_PASSWORD || undefined,
    enableAutoPipelining: true,
    maxRetriesPerRequest: 2,
    commandTimeout: 5000,
  });
  c.on('error', (err) => console.error(`[redis] ${err.message}`));
  c.defineCommand('mensagem', { numberOfKeys: 9, lua: lua('mensagem') });
  c.defineCommand('encerramento', { numberOfKeys: 4, lua: lua('encerramento') });
  c.defineCommand('lote', { numberOfKeys: 9, lua: lua('lote') });
  return c;
};

export const pool = Array.from({ length: TAMANHO_POOL }, criarConexao);

// Conexão fixa para a auditoria.
export const redis = pool[0];

// Rodízio entre as conexões para gravar eventos.
let proxima = 0;
export const conexao = () => {
  proxima = (proxima + 1) % TAMANHO_POOL;
  return pool[proxima];
};
