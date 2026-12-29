// Faz UM desafio e termina: aquece, cria, envia, recupera as falhas e mostra o resultado.
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { lerConfig, IDENTIDADE } from './config.js';
import { C, TAMANHO, lerFalhas } from './contadores.js';
import { criarControle } from './controle.js';
import { criarProgresso } from './progresso.js';
import { entregarTudo } from './recuperacao.js';
import { gravar, resumir } from './registro.js';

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
    const pedir = (m, resposta) => Promise.race([falha, new Promise((ok) => {
      const f = (r) => { if (r.t === resposta) { w.off('message', f); ok(r); } };
      w.on('message', f);
      w.postMessage(m);
    })]);
    return { w, falha, pedir };
  });
}

const ms = (n) => Math.round(n * 10) / 10;

async function executar(config, log) {
  const contadores = new Int32Array(new SharedArrayBuffer(TAMANHO * 4));
  const controle = criarControle(config);
  const enviadores = criarEnviadores(config, contadores.buffer);
  const progresso = criarProgresso(log);
  const conta = () => ({ confirmadas: contadores[C.confirmadas], ...lerFalhas(contadores) });
  const consultas = [];
  let relogio;
  let inicio = 0;
  let resultado = null;
  try {
    log(`Aquecendo ${config.conexoes} conexões (${config.protocolo})...`);
    const [quentes] = await Promise.all([
      Promise.all(enviadores.map((e) => e.pedir({ t: 'aquecer' }, 'quente'))), controle.aquecer(),
    ]);
    if (!quentes.every((r) => r.ok)) throw new Error('Nem todas as conexões aqueceram. Nenhum desafio foi criado.');
    log(`Até ${quentes.reduce((n, q) => n + q.capacidade, 0)} envios abertos ao mesmo tempo, contando os lentos.`);

    log('Criando o desafio...');
    const pedido = performance.now();
    const d = await controle.criarDesafio(IDENTIDADE);
    const criado = performance.now();
    inicio = performance.timeOrigin + criado;
    for (const e of enviadores) e.w.postMessage({ t: 'autorizar', token: d.token });
    const corpos = new Map(d.mensagens.map((m) => [m.id, JSON.stringify({ id: m.id, texto: m.texto })]));
    relogio = setInterval(() => progresso.anotar({ estado: 'enviando', total: d.total, ...conta() }), 500);

    const entrega = await Promise.race([...enviadores.map((e) => e.falha), entregarTudo({
      ids: [...corpos.keys()], contadores, controle, folga: config.folga, consultas,
      enviarIds: (ids) => enviadores.forEach((e, i) => {
        const itens = [];
        for (let j = i; j < ids.length; j += enviadores.length) itens.push([ids[j], corpos.get(ids[j])]);
        if (itens.length) e.w.postMessage({ t: 'enviar', itens });
      }),
      aoFalhar: (f) => enviadores.forEach((e) => e.w.on('message', (m) => { if (m.t === 'falhas') f(m.itens); })),
    })]);
    const fim = performance.now();
    clearInterval(relogio);
    const resumos = await Promise.all(enviadores.map((e) => e.pedir({ t: 'resumir' }, 'resumo')));
    const status = await controle.status();
    const resumo = resumir(resumos.flatMap((r) => r.registro));
    resultado = {
      completo: entrega.faltam === 0, total: d.total, faltam: entrega.faltam,
      // Do pedido de criação até a consulta que não achou pendentes: um pouco maior que o tempo da API.
      tempo_local_ms: ms(fim - pedido), criacao_ms: ms(criado - pedido), tempo_api_ms: status.tempo_ms ?? status.tempoMs ?? null,
      enviadas: entrega.enviadas, ...conta(),
      ...resumo, ainda_abertas: resumos.reduce((n, r) => n + r.abertas, 0),
      uso_cpu_envio: resumos.map((r) => Math.round(r.uso * 100)),
      interrompido: contadores[C.parar] === 1, aviso: entrega.aviso, status,
    };
    progresso.anotar({ estado: resultado.completo ? 'completo' : 'incompleto', total: d.total, ...conta(), tempo_ms: resultado.tempo_local_ms });
    return resultado;
  } finally {
    clearInterval(relogio);
    if (inicio) {
      // Grava mesmo se algo deu errado: é justamente quando o registro mais ajuda.
      try {
        const envios = (await Promise.all(enviadores.map((e) => e.pedir({ t: 'resumir' }, 'resumo')))).flatMap((r) => r.registro);
        const { oficial, protocolo, conexoes, simultaneos, processos } = config;
        log(`Registro da execução: ${gravar({ inicio, config: { oficial, protocolo, conexoes, simultaneos, processos }, envios, consultas, resultado })}`);
      } catch (e) { log(`Não consegui gravar o registro: ${e.message}`); }
    }
    for (const e of enviadores) e.w.postMessage({ t: 'fechar' });
    await Promise.all([progresso.fechar(), controle.fechar()]);
  }
}

function mostrar(r, config) {
  const tempo = r.tempo_api_ms ?? r.tempo_local_ms;
  const l = r.resposta_ms;
  console.log(`
${r.completo ? 'Todas as mensagens foram entregues.' : `INCOMPLETO: faltam até ${r.faltam} mensagens.`}
API: ${config.oficial ? 'OFICIAL' : 'teste'} | ${config.protocolo}, ${config.conexoes} conexões, ${config.simultaneos} simultâneos, ${config.processos} thread(s)
Tempo total: ${(tempo / 1000).toFixed(3)} s ${r.tempo_api_ms ? '(medido pela API)' : '(medido aqui)'}
Mensagens por segundo: ${Math.round((r.total - r.faltam) / (tempo / 1000))}
Duplicadas: ${r.status.duplicadas ?? 'a API não informou'} | Inválidas: ${r.status.invalidas ?? 'a API não informou'}
Falhas no caminho: ${r.sem_resposta} sem resposta, ${r.conexao_caiu} de conexão, ${r.http_429} de 429, ${r.http_5xx} de 5xx, ${r.outros_4xx} outros 4xx
Reenvios: ${r.enviadas - r.total}
Respostas por código: ${JSON.stringify(r.codigos)}
Tempo de resposta (ms): metade até ${l.p50}, 80% até ${l.p80}, 95% até ${l.p95}, pior ${l.max} | criação ${r.criacao_ms}
Lentas (mais de 1 s): ${r.lentas.quantas}${r.lentas.quantas ? `, de ${r.lentas.menor} a ${r.lentas.maior} ms, metade até ${r.lentas.metade}` : ''} | ainda abertas no fim: ${r.ainda_abertas}
Menor limite do freio, por thread: ${r.menor_limite}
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
