// Guarda o progresso no Redis (chaves desafio:*). É opcional: nada aqui atrasa ou interrompe os envios.
import Redis from 'ioredis';

const VALIDADE = 7 * 24 * 3600;

export function criarProgresso(aviso) {
  if (!process.env.REDIS_HOST) return { anotar() {}, async fechar() {} };
  const chave = `desafio:${new Date().toISOString()}`;
  const redis = new Redis({
    host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT || 6379),
    password: process.env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: 1, commandTimeout: 1000, connectTimeout: 2000,
  });
  let avisou = false;
  const falhou = () => { if (!avisou) { avisou = true; aviso('Redis indisponível: o progresso não será salvo.'); } };
  redis.on('error', falhou);
  let ultima = Promise.resolve();
  return {
    anotar(dados) { ultima = redis.multi().hset(chave, dados).expire(chave, VALIDADE).exec().catch(falhou); },
    async fechar() { await ultima; redis.disconnect(); },
  };
}
