// Thread de envio: mantém as conexões e envia o que está na fila, cada item UMA vez.
// Não reenvia nada por conta própria: avisa as falhas, e o processo principal decide olhando as pendentes.
import { parentPort, workerData } from 'node:worker_threads';
import { criarTransporte } from './transporte.js';
import { criarRitmo } from './ritmo.js';
import { criarEspera } from './espera.js';
import { C } from './contadores.js';

const { config, contadores: buffer } = workerData;
const contadores = new Int32Array(buffer);
const transporte = criarTransporte(config);
const ritmo = criarRitmo(transporte.vias);
const espera = criarEspera(config.timeout);
const livres = Array.from({ length: transporte.vias }, (_, i) => i);
const vias = livres.map(() => ({ cancelar: null, inicio: 0, expirou: false }));
const fila = []; // [id, corpo]
const latencias = [];
let proximo = 0;
let falhas = []; // [id, tipo, enviada em]
let cpu;

const somar = (i) => Atomics.add(contadores, i, 1);
const parado = () => Atomics.load(contadores, C.parar) === 1;

function falhou(id, tipo, inicio) {
  if (falhas.length === 0) {
    setTimeout(() => { parentPort.postMessage({ t: 'falhas', itens: falhas }); falhas = []; }, 10);
  }
  falhas.push([id, tipo, performance.timeOrigin + inicio]);
}

function anotar(id, via, status, retryAfter) {
  const agora = performance.now();
  if (status >= 200 && status < 300) {
    const ms = agora - via.inicio;
    latencias.push(ms);
    espera.medir(ms);
    ritmo.anotar('ok');
    return somar(C.confirmadas);
  }
  // "firme" = a API respondeu que falhou. "muda" = não se sabe se ela recebeu.
  falhou(id, status ? 'firme' : 'muda', via.inicio);
  if (status === 0) {
    ritmo.anotar('muda');
    return somar(via.expirou ? C.sem_resposta : C.conexao_caiu);
  }
  if (status === 429) { ritmo.limitado(retryAfter, agora); return somar(C.http_429); }
  if (status >= 500) { ritmo.anotar('5xx'); return somar(C.http_5xx); }
  // Token recusado ou bloqueio: insistir só pioraria.
  if (status === 401 || status === 403) Atomics.store(contadores, C.parar, 1);
  somar(C.outros_4xx);
}

function enviar() {
  if (parado() || ritmo.pausado(performance.now())) return;
  while (proximo < fila.length && livres.length && transporte.vias - livres.length < ritmo.limite) {
    const n = livres.pop();
    const via = vias[n];
    const [id, corpo] = fila[proximo++];
    somar(C.iniciadas);
    via.inicio = performance.now();
    via.expirou = false;
    via.cancelar = transporte.iniciar(n, corpo, (status, retryAfter) => {
      via.cancelar = null;
      livres.push(n);
      anotar(id, via, status, retryAfter);
      enviar();
    });
  }
}

const vigiar = () => {
  const agora = performance.now();
  const limite = espera.ms;
  for (const via of vias) {
    if (via.cancelar && !via.expirou && agora - via.inicio > limite) { via.expirou = true; via.cancelar(); }
  }
  espera.ajustar(ritmo.avaliar(agora));
  enviar();
};

let vigia;
parentPort.on('message', async (m) => {
  if (m.t === 'aquecer') {
    let ok = true;
    // Duas voltas: a primeira abre as conexões, a segunda confere se continuam boas.
    for (let volta = 0; volta < 2; volta++) {
      const r = await Promise.all(Array.from({ length: config.conexoes }, (_, i) => transporte.aquecer(i)));
      ok = r.every((s) => s === 200);
    }
    parentPort.postMessage({ t: 'quente', ok });
  } else if (m.t === 'autorizar') transporte.autorizar(m.token);
  else if (m.t === 'enviar') {
    for (const item of m.itens) fila.push(item);
    cpu ??= performance.eventLoopUtilization();
    vigia ??= setInterval(vigiar, 20);
    enviar();
  } else if (m.t === 'resumir') {
    clearInterval(vigia);
    parentPort.postMessage({ t: 'resumo', uso: performance.eventLoopUtilization(cpu).utilization, latencias, espera: espera.ms });
  } else if (m.t === 'fechar') {
    clearInterval(vigia);
    Atomics.store(contadores, C.parar, 1);
    await transporte.fechar();
    parentPort.close();
  }
});
