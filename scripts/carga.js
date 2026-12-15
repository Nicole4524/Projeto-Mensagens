// Teste de carga com verificação de corretude.
// Uso: node scripts/carga.js [mensagens] [concorrencia] [contatos]
import { Pool } from 'undici';
import { randomUUID } from 'node:crypto';
import { verificar } from './auditoria.js';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const TOTAL = Number(process.argv[2] ?? 200_000);
const CONC = Number(process.argv[3] ?? 256);
const CONTATOS = Number(process.argv[4] ?? 5_000);
const TAXA_REENVIO = 0.05;
const TAXA_ENCERRAMENTO = 0.02;

const pool = new Pool(BASE, { connections: CONC, pipelining: 1 });
const rodada = Date.now().toString(36);

// Gera a fila de eventos
const fila = [];
const enviadas = [];
for (let i = 0; i < TOTAL; i++) {
  const chave = `ct-${rodada}-${Math.floor(Math.random() * CONTATOS)}`;
  const r = Math.random();
  if (r < TAXA_ENCERRAMENTO) fila.push({ tipo: 'encerramento', trace_id: randomUUID(), chave_contato: chave });
  else if (r < TAXA_ENCERRAMENTO + TAXA_REENVIO && enviadas.length) fila.push(enviadas[Math.floor(Math.random() * enviadas.length)]);
  const e = { tipo: 'mensagem', trace_id: randomUUID(), chave_contato: chave, texto: `Olá, mensagem ${i} — fatura nº ${i % 997}` };
  fila.push(e);
  enviadas.push(e);
}

const confirmadas = new Map();
const lat = [];
let erros = 0, ok = 0, idx = 0;
const statusCont = {};

async function worker() {
  while (idx < fila.length) {
    const e = fila[idx++];
    const t0 = performance.now();
    try {
      const { statusCode, body } = await pool.request({ path: '/eventos', method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) });
      await body.dump();
      statusCont[statusCode] = (statusCont[statusCode] ?? 0) + 1;
      if (statusCode === 200) {
        ok++;
        lat.push(performance.now() - t0);
        if (e.tipo === 'mensagem' && !confirmadas.has(e.trace_id)) confirmadas.set(e.trace_id, { chave: e.chave_contato, texto: e.texto });
      } else erros++;
    } catch (err) {
      erros++;
      statusCont.excecao = (statusCont.excecao ?? 0) + 1;
    }
  }
}

console.log(`Enviando ${fila.length} eventos (${TOTAL} mensagens únicas), concorrência ${CONC}, ${CONTATOS} contatos...`);
const t0 = performance.now();
await Promise.all(Array.from({ length: CONC }, worker));
const seg = (performance.now() - t0) / 1000;
await pool.close();

lat.sort((a, b) => a - b);
const pct = (q) => lat[Math.min(lat.length - 1, Math.floor(q * lat.length))].toFixed(2);
console.log(`Tempo: ${seg.toFixed(2)}s  |  ${(fila.length / seg).toFixed(0)} req/s`);
console.log(`Status: ${JSON.stringify(statusCont)}  |  erros: ${erros}`);
console.log(`Latência (ms): p50 ${pct(0.5)}  p90 ${pct(0.9)}  p99 ${pct(0.99)}  max ${lat[lat.length - 1].toFixed(2)}`);

const tA = performance.now();
const a = await verificar(BASE, confirmadas);
console.log(`Auditoria em ${((performance.now() - tA) / 1000).toFixed(2)}s: ${JSON.stringify(a.totais)} páginas ${JSON.stringify(a.paginas)}`);
console.log(`Mensagens únicas confirmadas: ${confirmadas.size}`);
console.log(a.erros.length ? `INCONSISTÊNCIAS (${a.erros.length}):\n  ${a.erros.slice(0, 20).join('\n  ')}` : 'Auditoria OK: sem duplicatas, vínculos corretos, nada confirmado faltando');
process.exit(a.erros.length || erros ? 1 : 0);
