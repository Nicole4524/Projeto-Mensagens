// Thread de envio: mantém as conexões e envia a parte dela das mensagens, cada uma UMA vez por rodada.
// Não reenvia nada por conta própria: quem decide é o processo principal, olhando as pendentes.
import { parentPort, workerData } from 'node:worker_threads';
import { criarTransporte } from './transporte.js';
import { criarRitmo } from './ritmo.js';

const { config, contadores: buffer } = workerData;
// 0 confirmadas | 1 sem resposta | 2 429 | 3 5xx | 4 outros 4xx | 5 parar
const contadores = new Int32Array(buffer);
const transporte = criarTransporte(config);
const ritmo = criarRitmo(transporte.vias);
const livres = Array.from({ length: transporte.vias }, (_, i) => i);
const inicio = new Float64Array(transporte.vias);
const cancelar = new Array(transporte.vias).fill(null);
let corpos = [];
let proximo = 0;
let emVoo = 0;
let ativo = false;
let cpu;

const parado = () => Atomics.load(contadores, 5) === 1;

function anotar(status, retryAfter) {
  if (status >= 200 && status < 300) return Atomics.add(contadores, 0, 1);
  if (status === 0) return Atomics.add(contadores, 1, 1);
  if (status === 429 || status >= 500) {
    Atomics.add(contadores, status === 429 ? 2 : 3, 1);
    return ritmo.problema(status, retryAfter, performance.now());
  }
  Atomics.add(contadores, 4, 1);
  // Token recusado ou bloqueio: insistir só pioraria.
  if (status === 401 || status === 403) Atomics.store(contadores, 5, 1);
}

function enviar() {
  if (!ativo) return;
  if (!parado() && !ritmo.pausado(performance.now())) {
    while (proximo < corpos.length && emVoo < ritmo.limite && livres.length) {
      const via = livres.pop();
      emVoo++;
      inicio[via] = performance.now();
      cancelar[via] = transporte.iniciar(via, corpos[proximo++], (status, retryAfter) => {
        cancelar[via] = null;
        livres.push(via);
        emVoo--;
        anotar(status, retryAfter);
        enviar();
      });
    }
  }
  if (emVoo === 0 && (proximo >= corpos.length || parado())) {
    ativo = false;
    clearInterval(vigia);
    parentPort.postMessage({ t: 'fim', uso: performance.eventLoopUtilization(cpu).utilization });
  }
}

let vigia;
const vigiar = () => {
  const agora = performance.now();
  for (let i = 0; i < cancelar.length; i++) if (cancelar[i] && agora - inicio[i] > config.timeout) cancelar[i]();
  ritmo.recuperar(agora);
  enviar();
};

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
    corpos = m.corpos;
    proximo = 0;
    ativo = true;
    cpu = performance.eventLoopUtilization();
    vigia = setInterval(vigiar, 50);
    enviar();
  } else if (m.t === 'fechar') {
    await transporte.fechar();
    parentPort.close();
  }
});
