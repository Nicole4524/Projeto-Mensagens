import Fastify from 'fastify';
import { redis, pool, conexao } from './redis.js';
import { KEYS_MENSAGEM, KEYS_ENCERRAMENTO, AUDITORIA } from './keys.js';
import { gravarEmLote } from './lote.js';

const PORT = Number(process.env.PORT ?? 3001);
const MAX_EM_VOO = Number(process.env.MAX_EM_VOO ?? 5000);
const PAGINA = 2000;
// LOTE=1 liga a gravação em lote; sem ela, cada evento vai sozinho ao Redis.
const LOTE = process.env.LOTE === '1';

const app = Fastify({
  logger: false,
  bodyLimit: 16384,
  // 65 min: maior que o keepalive_timeout do upstream no Nginx (1h), para a API nunca fechar antes dele.
  keepAliveTimeout: 3900000,
  onProtoPoisoning: 'ignore',
  onConstructorPoisoning: 'ignore',
});

const schemaEventos = {
  body: {
    type: 'object',
    required: ['tipo', 'trace_id', 'chave_contato'],
    properties: {
      tipo: { type: 'string', enum: ['mensagem', 'encerramento'] },
      trace_id: { type: 'string', minLength: 1, maxLength: 128 },
      chave_contato: { type: 'string', minLength: 1, maxLength: 256 },
      texto: { type: 'string', maxLength: 12000 },
    },
    if: { properties: { tipo: { const: 'mensagem' } } },
    then: { required: ['texto'] },
  },
};

let emVoo = 0;

app.post('/eventos', { schema: schemaEventos }, async (req, reply) => {
  if (emVoo >= MAX_EM_VOO) return reply.code(503).send();
  emVoo++;
  try {
    const { tipo, trace_id, chave_contato, texto } = req.body;
    if (LOTE) {
      await gravarEmLote(tipo, trace_id, chave_contato, texto);
    } else if (tipo === 'mensagem') {
      await conexao().mensagem(...KEYS_MENSAGEM, trace_id, chave_contato, texto);
    } else {
      await conexao().encerramento(...KEYS_ENCERRAMENTO, trace_id, chave_contato);
    }
  } finally {
    emVoo--;
  }
  return reply.code(200).send();
});

const schemaAuditoria = {
  querystring: {
    type: 'object',
    required: ['tipo'],
    properties: {
      tipo: { type: 'string', enum: ['contatos', 'protocolos', 'mensagens'] },
      cursor: { type: 'string', pattern: '^[0-9]+$' },
    },
  },
};

app.get('/auditoria', { schema: schemaAuditoria }, async (req, reply) => {
  const { hash, seq } = AUDITORIA[req.query.tipo];
  const cursor = req.query.cursor ? Number(req.query.cursor) : 0;
  const max = Number((await redis.get(seq)) ?? 0);
  const fim = Math.min(cursor + PAGINA, max);
  let itens = '';
  if (fim > cursor) {
    const ids = [];
    for (let i = cursor + 1; i <= fim; i++) ids.push(String(i));
    const vals = await redis.hmget(hash, ...ids);
    itens = vals.filter((v) => v !== null).join(',');
  }
  const proximo = fim < max ? `"${fim}"` : 'null';
  reply
    .code(200)
    .header('content-type', 'application/json; charset=utf-8')
    .header('cache-control', 'no-store');
  return reply.send(`{"registros":[${itens}],"proximo_cursor":${proximo}}`);
});

app.get('/health', async () => 'ok');

app.setErrorHandler((err, req, reply) => {
  const s = err.statusCode;
  if (s >= 400 && s < 500) return reply.code(s).send({ erro: err.code ?? 'requisicao_invalida' });
  return reply.code(503).send();
});

await Promise.all(pool.map((c) => c.ping()));
// backlog: fila de conexões novas. O padrão (511) estourava quando a carga começa direto no máximo.
await app.listen({ host: '0.0.0.0', port: PORT, backlog: 65535 });
process.send?.('ready');

const encerrar = async () => {
  try {
    await app.close();
    await Promise.all(pool.map((c) => c.quit()));
  } finally {
    process.exit(0);
  }
};
process.on('SIGINT', encerrar);
process.on('SIGTERM', encerrar);
