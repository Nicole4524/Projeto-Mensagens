// Faz UM desafio e termina: aquece, cria, envia, confere as pendentes e mostra o resultado.
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { setTimeout as dormir } from 'node:timers/promises';
import { lerConfig, IDENTIDADE } from './config.js';
import { criarControle } from './controle.js';
import { criarProgresso } from './progresso.js';

const MAX_SEM_AVANCO = 5;

const dividir = (total, partes, i) => Math.floor(total / partes) + (i < total % partes ? 1 : 0);

function criarEnviadores(config, contadores) {
  return Array.from({ length: config.processos }, (_, i) => {
    const w = new Worker(new URL('./enviador.js', import.meta.url), {
      workerData: {
        contadores,
        config: {
          ...config,
          conexoes: dividir(config.conexoes, config.processos, i),
          simultaneos: dividir(config.simultaneos, config.processos, i),
        },
      },
    });
    const falha = new Promise((_, erro) => w.once('error', erro));
    falha.catch(() => {});
    const esperar = (t) => Promise.race([falha, new Promise((ok) => {
      const f = (m) => { if (m.t === t) { w.off('message', f); ok(m); } };
      w.on('message', f);
    })]);
    return { w, esperar };
  });
}

async function executar(config, log) {
  const contadores = new Int32Array(new SharedArrayBuffer(6 * 4));
  const controle = criarControle(config);
  const enviadores = criarEnviadores(config, contadores.buffer);
  const progresso = criarProgresso(log);
  const conta = () => ({
    confirmadas: contadores[0], sem_resposta: contadores[1], http_429: contadores[2], http_5xx: contadores[3], outros_4xx: contadores[4],
  });
  let relogio;
  try {
    log(`Aquecendo ${config.conexoes} conexões (${config.protocolo})...`);
    const quentes = enviadores.map((e) => { const p = e.esperar('quente'); e.w.postMessage({ t: 'aquecer' }); return p; });
    const [rs] = await Promise.all([Promise.all(quentes), controle.aquecer()]);
    if (!rs.every((r) => r.ok)) throw new Error('Nem todas as conexões aqueceram. Nenhum desafio foi criado.');

    log('Criando o desafio...');
    const pedido = performance.now();
    const d = await controle.criarDesafio(IDENTIDADE);
    const criado = performance.now();
    for (const e of enviadores) e.w.postMessage({ t: 'autorizar', token: d.token });
    const corpos = new Map(d.mensagens.map((m) => [m.id, JSON.stringify({ id: m.id, texto: m.texto })]));

    const enviarTodos = (ids) => Promise.all(enviadores.map((e, i) => {
      const parte = [];
      for (let j = i; j < ids.length; j += enviadores.length) parte.push(corpos.get(ids[j]));
      const p = e.esperar('fim');
      e.w.postMessage({ t: 'enviar', corpos: parte });
      return p;
    }));
    relogio = setInterval(() => progresso.anotar({ estado: 'enviando', total: d.total, ...conta() }), 500);

    const usos = await enviarTodos([...corpos.keys()]);
    const primeiraVolta = performance.now();
    let enviadas = corpos.size;
    let rodadas = 0;
    let semAvanco = 0;
    let faltam = [];
    let anterior = Infinity;
    let aviso;
    for (;;) {
      try {
        faltam = await controle.pendentes();
      } catch (e) {
        if (!e.formatoDesconhecido) throw e;
        // Sem saber o que falta, não reenvia nada: vale o que a API confirmou envio por envio.
        aviso = e.message;
        faltam = { length: corpos.size - contadores[0] };
        break;
      }
      if (faltam.length === 0 || contadores[5]) break;
      if (faltam.some((id) => !corpos.has(id))) throw new Error('A API listou uma pendente que não foi entregue a nós');
      semAvanco = faltam.length < anterior ? 0 : semAvanco + 1;
      if (semAvanco >= MAX_SEM_AVANCO) break;
      anterior = faltam.length;
      // Um envio sem resposta ainda pode estar sendo processado: espera e confere de novo antes de reenviar.
      await dormir(250 * (semAvanco + 1));
      const depois = await controle.pendentes();
      if (depois.length < faltam.length) { anterior = Infinity; continue; }
      rodadas++;
      enviadas += depois.length;
      log(`Reenviando ${depois.length} pendentes (rodada ${rodadas})...`);
      await enviarTodos(depois);
    }
    const fim = performance.now();
    const status = await controle.status();
    const ms = (n) => Math.round(n * 10) / 10;
    const resultado = {
      completo: faltam.length === 0, total: d.total, faltam: faltam.length,
      // Do pedido de criação até a última resposta: inclui a ida e a volta, então é um pouco maior que o da API.
      tempo_local_ms: ms((rodadas ? fim : primeiraVolta) - pedido), criacao_ms: ms(criado - pedido),
      enviadas, rodadas_de_reenvio: rodadas, ...conta(),
      aviso, uso_cpu_envio: usos.map((u) => Math.round(u.uso * 100)), interrompido: contadores[5] === 1, status,
    };
    clearInterval(relogio);
    progresso.anotar({ estado: resultado.completo ? 'completo' : 'incompleto', total: d.total, ...conta(), tempo_ms: resultado.tempo_local_ms });
    return resultado;
  } finally {
    clearInterval(relogio);
    for (const e of enviadores) e.w.postMessage({ t: 'fechar' });
    await Promise.all([progresso.fechar(), controle.fechar()]);
  }
}

function mostrar(r, config) {
  const tempo = r.status?.tempo_ms ?? r.tempo_local_ms;
  console.log(`
${r.completo ? 'Todas as mensagens foram entregues.' : `INCOMPLETO: faltam ${r.faltam} mensagens.`}
API: ${config.oficial ? 'OFICIAL' : 'teste'} | ${config.protocolo}, ${config.conexoes} conexões, ${config.simultaneos} simultâneos, ${config.processos} thread(s)
Tempo total: ${(tempo / 1000).toFixed(3)} s ${r.status?.tempo_ms ? '(medido pela API)' : '(medido aqui)'}
Mensagens por segundo: ${Math.round((r.total - r.faltam) / (tempo / 1000))}
Duplicadas: ${r.status?.duplicadas ?? 'a API não informou'} | Inválidas: ${r.status?.invalidas ?? 'a API não informou'}
Falhas no caminho: ${r.sem_resposta} sem resposta, ${r.http_429} de 429, ${r.http_5xx} de 5xx, ${r.outros_4xx} outros 4xx
Reenvios: ${r.enviadas - r.total} em ${r.rodadas_de_reenvio} rodada(s)
Status da API: ${JSON.stringify(r.status)}${r.aviso ? `\nAVISO: ${r.aviso}. Nada foi reenviado.` : ''}`);
}

try {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = lerConfig(process.argv.slice(2));
  const resultado = await executar(config, config.json ? () => {} : console.log);
  if (config.json) console.log(JSON.stringify(resultado));
  else mostrar(resultado, config);
  process.exitCode = resultado.completo ? 0 : 1;
} catch (e) {
  console.error(`Erro: ${e.message}`);
  process.exitCode = 1;
}
