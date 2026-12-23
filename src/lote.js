import { conexao } from './redis.js';
import { KEYS_MENSAGEM } from './keys.js';

// Junta os eventos que chegam no mesmo ciclo do Node e grava todos numa ida só ao Redis.
// Cada requisição só recebe 200 depois que o lote dela foi gravado.
const MAX_EVENTOS = Number(process.env.LOTE_MAX ?? 100);

let atual = null;

const enviar = (lote) => {
  if (lote.enviado) return;
  lote.enviado = true;
  if (atual === lote) atual = null;
  conexao().lote(...KEYS_MENSAGEM, ...lote.args).then(lote.resolver, lote.rejeitar);
};

const novoLote = () => {
  const lote = { args: [], enviado: false };
  lote.gravado = new Promise((resolver, rejeitar) => Object.assign(lote, { resolver, rejeitar }));
  setImmediate(enviar, lote);
  return lote;
};

export const gravarEmLote = (tipo, trace, chave, texto = '') => {
  const lote = (atual ??= novoLote());
  lote.args.push(tipo, trace, chave, texto);
  if (lote.args.length >= MAX_EVENTOS * 4) enviar(lote);
  return lote.gravado;
};
