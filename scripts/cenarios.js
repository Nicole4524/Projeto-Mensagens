// Testes funcionais das regras do enunciado. Rode com a API recém-iniciada com --reset.
import { verificar } from './auditoria.js';
import { randomUUID } from 'node:crypto';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
let falhas = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✔' : '✘'} ${msg}`); if (!cond) falhas++; };

async function post(corpo, ct = 'application/json') {
  const res = await fetch(`${BASE}/eventos`, { method: 'POST', headers: { 'content-type': ct }, body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo) });
  await res.arrayBuffer();
  return res.status;
}
const msg = (chave, texto, trace = randomUUID()) => ({ tipo: 'mensagem', trace_id: trace, chave_contato: chave, texto });
const enc = (chave, trace = randomUUID()) => ({ tipo: 'encerramento', trace_id: trace, chave_contato: chave });

const chave = `cen-${Date.now()}`;

// 1) rajada simultânea no primeiro atendimento, com reenvios do mesmo trace no meio
const rajada = Array.from({ length: 50 }, (_, i) => msg(chave, `m${i}`));
const reenviosSimultaneos = rajada.slice(0, 10);
const st1 = await Promise.all([...rajada, ...reenviosSimultaneos].map((e) => post(e)));
ok(st1.every((s) => s === 200), 'rajada inicial: todas 200');

let a = await verificar(BASE, new Map());
const contatosDaChave = a.c.filter((r) => r.chave_contato === chave);
ok(contatosDaChave.length === 1, 'rajada: um único contato');
const cid = contatosDaChave[0].id;
let prots = a.p.filter((r) => r.contato_id === cid);
ok(prots.length === 1 && prots[0].status === 'aberto', 'rajada: um único protocolo aberto');
const p1 = prots[0].id;
ok(a.m.filter((r) => r.protocolo_id === p1).length === 50, 'rajada: 50 mensagens, sem duplicar reenvios');

// 2) reenvio depois do 200 com texto diferente preserva o original
ok((await post({ ...rajada[0], texto: 'ALTERADO' })) === 200, 'reenvio pós-200 devolve 200');
a = await verificar(BASE, new Map());
ok(a.m.find((r) => r.trace_id === rajada[0].trace_id).texto === 'm0', 'reenvio preserva registro original');

// 3) encerramento -> nova mensagem abre novo protocolo
const e1 = enc(chave);
ok((await post(e1)) === 200, 'encerramento devolve 200');
const depois = msg(chave, 'depois');
ok((await post(depois)) === 200, 'mensagem após encerramento devolve 200');
a = await verificar(BASE, new Map());
prots = a.p.filter((r) => r.contato_id === cid);
const p2 = prots.find((r) => r.status === 'aberto')?.id;
ok(prots.length === 2 && prots.find((r) => r.id === p1).status === 'fechado' && p2 && p2 !== p1, 'novo protocolo aberto, antigo fechado');
ok(a.m.find((r) => r.trace_id === depois.trace_id).protocolo_id === p2, 'nova mensagem no protocolo novo');
ok(a.m.filter((r) => r.protocolo_id === p1).length === 50, 'mensagens antigas continuam no protocolo anterior');

// 4) reenvio do mesmo encerramento após reabertura não fecha o novo
ok((await post(e1)) === 200, 'reenvio do encerramento devolve 200');
a = await verificar(BASE, new Map());
ok(a.p.find((r) => r.id === p2).status === 'aberto', 'protocolo novo continua aberto');

// 5) reenvio de mensagem antiga não migra para o protocolo novo
ok((await post(rajada[5])) === 200, 'reenvio de mensagem antiga devolve 200');
a = await verificar(BASE, new Map());
ok(a.m.filter((r) => r.trace_id === rajada[5].trace_id).length === 1 && a.m.find((r) => r.trace_id === rajada[5].trace_id).protocolo_id === p1, 'mensagem antiga continua única e no protocolo original');

// 6) encerramento de contato inexistente / sem protocolo
ok((await post(enc(`inexistente-${Date.now()}`))) === 200, 'encerramento de contato inexistente devolve 200');
ok((await post(enc(chave))) === 200 && (await post(enc(chave))) === 200, 'encerramento duplo (sem protocolo aberto) devolve 200');

// 7) charset no content-type
ok((await post(msg(chave, 'utf8 çãé'), 'application/json; charset=utf-8')) === 200, 'aceita content-type com charset');

// 8) entradas inválidas -> 400 (nunca 5xx)
ok((await post('{quebrado')) === 400, 'JSON inválido -> 400');
ok((await post({ tipo: 'mensagem', trace_id: 'x', chave_contato: 'y' })) === 400, 'mensagem sem texto -> 400');
ok((await post({ tipo: 'outro', trace_id: 'x', chave_contato: 'y' })) === 400, 'tipo desconhecido -> 400');

// 9) integridade geral
a = await verificar(BASE, new Map());
ok(a.erros.length === 0, `auditoria sem inconsistências ${a.erros.slice(0, 3).join('; ')}`);

console.log(falhas ? `\n${falhas} falha(s)` : '\nTodos os cenários passaram');
process.exit(falhas ? 1 : 0);
