// Thread de envio: mantém as conexões e envia o que está na fila, cada item UMA vez.
// Não reenvia nada por conta própria: avisa as falhas, e o processo principal decide olhando as pendentes.
import { parentPort, workerData } from 'node:worker_threads';
import { criarTransporte } from './transporte.js';
import { criarRitmo } from './ritmo.js';
import { criarEspera } from './espera.js';
import { C } from './contadores.js';

// Com estas respostas a API diz que não aceitou. Outros 5xx (502, 504, 520 a 526) vêm do caminho
// até ela, e a mensagem ainda pode ser registrada depois.
const RECUSADA = new Set([429, 500, 503]);

// Só dá um envio lento como perdido depois de ver várias respostas lentas chegarem, e com o dobro da pior.
const LENTAS_VISTAS = 20;

const { config, contadores: buffer } = workerData;
const contadores = new Int32Array(buffer);
const transporte = criarTransporte(config);
const ritmo = criarRitmo(config.simultaneos);
const espera = criarEspera();
const vias = Array.from({ length: transporte.vias }, () => ({ cancelar: null, inicio: 0, lenta: false, expirou: false }));
let livres = [];
const fila = []; // [id, corpo]
const registro = []; // [enviada em, id, resultado, duração em ms, limite na hora]
let proximo = 0;
let rapidas = 0;
let lentasRespondidas = 0;
let falhas = []; // [id, tipo, enviada em]
let cpu;

const somar = (i) => Atomics.add(contadores, i, 1);
const parado = () => Atomics.load(contadores, C.parar) === 1;

function falhou(id, tipo, enviada) {
  if (falhas.length === 0) {
    setTimeout(() => { parentPort.postMessage({ t: 'falhas', itens: falhas }); falhas = []; }, 10);
  }
  falhas.push([id, tipo, enviada]);
}

function anotar(id, via, status, retryAfter) {
  const agora = performance.now();
  const ms = agora - via.inicio;
  const enviada = performance.timeOrigin + via.inicio;
  registro.push([enviada, id, status || (via.expirou ? 'expirou' : 'caiu'), Math.round(ms * 10) / 10, ritmo.limite]);
  if (status >= 200 && status < 300) {
    if (via.lenta) lentasRespondidas++;
    else espera.medir(ms);
    if (ms > contadores[C.maior_resposta]) contadores[C.maior_resposta] = Math.ceil(ms);
    ritmo.anotar(false);
    return somar(C.confirmadas);
  }
  // "firme" = a API respondeu que não aceitou. "muda" = não se sabe se ela recebeu.
  falhou(id, RECUSADA.has(status) || (status >= 400 && status < 500) ? 'firme' : 'muda', enviada);
  if (status === 0) return somar(via.expirou ? C.sem_resposta : C.conexao_caiu);
  if (status === 429) { ritmo.limitado(retryAfter, agora); return somar(C.http_429); }
  if (status >= 500) { ritmo.anotar(true); return somar(C.http_5xx); }
  // Token recusado ou bloqueio: insistir só pioraria.
  if (status === 401 || status === 403) Atomics.store(contadores, C.parar, 1);
  somar(C.outros_4xx);
}

function enviar() {
  if (parado() || ritmo.pausado(performance.now())) return;
  while (proximo < fila.length && livres.length && rapidas < ritmo.limite) {
    // Pega a via livre há mais tempo: espalha os envios por todas as conexões.
    const n = livres.shift();
    const via = vias[n];
    const [id, corpo] = fila[proximo++];
    somar(C.iniciadas);
    rapidas++;
    via.inicio = performance.now();
    via.lenta = via.expirou = false;
    via.cancelar = transporte.iniciar(n, corpo, (status, retryAfter) => {
      via.cancelar = null;
      livres.push(n);
      if (!via.lenta) rapidas--;
      anotar(id, via, status, retryAfter);
      enviar();
    });
  }
}

const vigiar = () => {
  const agora = performance.now();
  const lenta = espera.ms;
  const maximo = lentasRespondidas >= LENTAS_VISTAS
    ? Math.min(config.timeout, Math.max(5000, 2 * contadores[C.maior_resposta] + 1000)) : config.timeout;
  for (const via of vias) {
    if (!via.cancelar || via.expirou) continue;
    const ms = agora - via.inicio;
    if (!via.lenta && ms > lenta) { via.lenta = true; rapidas--; }
    if (ms > maximo) { via.expirou = true; via.cancelar(); }
  }
  ritmo.avaliar(agora);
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
    livres = Array.from({ length: transporte.capacidade() }, (_, i) => i);
    parentPort.postMessage({ t: 'quente', ok, capacidade: livres.length });
  } else if (m.t === 'autorizar') transporte.autorizar(m.token);
  else if (m.t === 'enviar') {
    for (const item of m.itens) fila.push(item);
    cpu ??= performance.eventLoopUtilization();
    vigia ??= setInterval(vigiar, 20);
    enviar();
  } else if (m.t === 'resumir') {
    clearInterval(vigia);
    const abertas = vias.filter((v) => v.cancelar).length;
    parentPort.postMessage({ t: 'resumo', uso: performance.eventLoopUtilization(cpu).utilization, registro, abertas });
  } else if (m.t === 'fechar') {
    clearInterval(vigia);
    Atomics.store(contadores, C.parar, 1);
    await transporte.fechar();
    parentPort.close();
  }
});
