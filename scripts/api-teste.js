// API de teste do desafio: imita as rotas da oficial para treinar sem tocar nela.
// Uso: node scripts/api-teste.js [--porta=8443] [--host=127.0.0.1] [--processos=4] [--atraso=27]
// Falhas (desligadas por padrão, valores de 0 a 1): --erros5xx=0.02 --lentas=0.01 --lentas-ms=1500 --perdidas=0.005
//   --limite=2000 (requisições por segundo; acima disso responde 429)
//   --tardias=0.001 --tardias-ms=3000 (só registra e responde depois desse tempo; com --tardias-mudas, nunca responde)
//   --tardias-max=8000 (com ele, o atraso é sorteado entre --tardias-ms e --tardias-max)
//   --gateway=0.02 (responde 504 na hora, mas registra depois do atraso)
//   --abertos=256 (recusa com 502 o que passar desse total de envios abertos)
//   --bloqueio=2000 (depois de tantos 502, recusa tudo com 503 por 10 s)
//   --perfil-oficial: imita o que a oficial mostrou em 29/12/2026: 15% de 500, 35% de lentas de 2 a 8 s,
//     256 abertos e bloqueio. Usa 1 processo, para o limite de abertos ser exato
import cluster from 'node:cluster';
import http2 from 'node:http2';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const texto = (padrao) => ({ type: 'string', default: padrao });
const { values: op } = parseArgs({
  options: {
    porta: texto('8443'), host: texto('127.0.0.1'), processos: texto('4'), atraso: texto('27'), total: texto('10000'),
    erros5xx: texto('0'), lentas: texto('0'), 'lentas-ms': texto('1500'), perdidas: texto('0'), limite: texto('0'),
    tardias: texto('0'), 'tardias-ms': texto('3000'), gateway: texto('0'), 'tardias-max': texto('0'), abertos: texto('0'), bloqueio: texto('0'), 'tardias-mudas': { type: 'boolean', default: false }, 'perfil-oficial': { type: 'boolean', default: false },
  },
});
if (op['perfil-oficial']) {
  const perfil = { erros5xx: '0.15', tardias: '0.35', 'tardias-ms': '2000', 'tardias-max': '8000', abertos: '256', bloqueio: '2000', processos: '1' };
  // O que foi pedido na linha de comando vale mais que o perfil.
  for (const [k, v] of Object.entries(perfil)) if (!process.argv.some((x) => x.startsWith(`--${k}=`))) op[k] = v;
}
const N = Object.fromEntries(Object.entries(op).filter(([k]) => k !== 'host').map(([k, v]) => [k, Number(v)]));

if (cluster.isPrimary) principal();
else atendente();

// ---------- Processo principal: dono do estado (quem chegou, duplicadas, tempo) ----------
function principal() {
  cluster.schedulingPolicy = cluster.SCHED_RR;
  const { key, cert } = gerarCertificado();
  let d = null; // desafio atual
  let prontos = 0;
  const ranking = [];
  const esperando = new Map(); // criação -> atendentes que faltam confirmar

  const criar = (w, m) => {
    const mensagens = Array.from({ length: N.total }, (_, i) => ({ id: i + 1, texto: textoAleatorio(i + 1) }));
    d = {
      token: randomBytes(24).toString('hex'), nome: m.nome, chegou: new Uint8Array(N.total + 1),
      validas: 0, duplicadas: 0, invalidas: 0, inicio: 0, fim: 0,
    };
    // Só responde depois que todos os atendentes conhecem o desafio.
    const todos = Object.values(cluster.workers);
    esperando.set(d.token, { faltam: todos.length, w, rid: m.rid });
    for (const x of todos) x.send({ t: 'desafio', token: d.token, mensagens });
  };

  const registrar = (w, m) => {
    const saida = m.itens.map(([rid, token, id]) => {
      if (!d || token !== d.token) return [rid, 'antigo'];
      if (id === 0) { d.invalidas++; return [rid, 'invalida']; }
      if (d.chegou[id]) { d.duplicadas++; return [rid, 'duplicada']; }
      d.chegou[id] = 1;
      if (++d.validas === N.total) {
        d.fim = performance.now();
        ranking.push({ nome: d.nome, tempo_ms: Math.round(d.fim - d.inicio) });
      }
      return [rid, 'ok'];
    });
    w.send({ t: 'registrado', saida });
  };

  const consultar = (w, m) => {
    let r = null;
    if (m.qual === 'ranking') r = ranking;
    else if (d && m.token === d.token) {
      r = m.qual === 'status'
        ? {
          total: N.total, recebidas: d.validas, pendentes: N.total - d.validas, duplicadas: d.duplicadas,
          invalidas: d.invalidas, concluido: d.fim > 0, tempo_ms: Math.round((d.fim || performance.now()) - d.inicio),
        }
        : { pendentes: Array.from({ length: N.total }, (_, i) => i + 1).filter((id) => !d.chegou[id]) };
    }
    w.send({ t: 'consulta', rid: m.rid, r });
  };

  cluster.on('message', (w, m) => {
    if (m.t === 'lote') registrar(w, m);
    else if (m.t === 'consultar') consultar(w, m);
    else if (m.t === 'criar') criar(w, m);
    else if (m.t === 'conhecido') {
      const e = esperando.get(m.token);
      if (--e.faltam === 0) {
        esperando.delete(m.token);
        d.inicio = performance.now();
        e.w.send({ t: 'criado', rid: e.rid, token: m.token });
      }
    } else if (m.t === 'pronto' && ++prontos === N.processos) {
      console.log(`API de teste em https://${op.host}:${op.porta} (${N.processos} processos, atraso ${N.atraso} ms)`);
      const falhas = ['erros5xx', 'lentas', 'perdidas', 'limite', 'tardias', 'gateway', 'abertos', 'bloqueio'].filter((k) => N[k]).map((k) => `${k}=${N[k]}`);
      console.log(`Falhas simuladas: ${falhas.join(', ') || 'nenhuma'}`);
    }
  });
  cluster.on('exit', () => { console.error('Um processo da API de teste caiu'); process.exit(1); });
  for (let i = 0; i < N.processos; i++) cluster.fork().send({ t: 'certificado', key, cert });
}

// Textos com acento, aspas, quebra de linha e emoji: pegam erro de codificação.
function textoAleatorio(id) {
  const extras = ['ação "rápida"', 'linha 1\nlinha 2', 'barra \\ e tab\t', 'emoji 🚀', 'ﬁm €', '  espaços  '];
  return `Mensagem ${id} ${extras[id % extras.length]} ${randomBytes(20).toString('base64')}`;
}

function gerarCertificado() {
  const candidatos = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe'];
  const pasta = mkdtempSync(join(tmpdir(), 'api-teste-'));
  const [k, c] = ['k.pem', 'c.pem'].map((n) => join(pasta, n));
  try {
    for (const exe of candidatos) {
      if (exe.includes('/') && !existsSync(exe)) continue;
      try {
        execFileSync(exe, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
          '-days', '7', '-subj', '/CN=api-teste', '-keyout', k, '-out', c], { stdio: 'ignore' });
        return { key: readFileSync(k, 'utf8'), cert: readFileSync(c, 'utf8') };
      } catch { /* tenta o próximo */ }
    }
  } finally {
    rmSync(pasta, { recursive: true, force: true });
  }
  throw new Error(`openssl não encontrado ou falhou`);
}

// ---------- Atendentes: recebem as requisições e conferem o texto ----------
function atendente() {
  let desafio = null; // { token, textos, corpo }
  let rid = 0;
  const aguardando = new Map();
  let lote = [];
  let janela = 0;
  let naJanela = 0;

  const pedir = (m) => new Promise((ok) => { aguardando.set(++rid, ok); process.send({ ...m, rid }); });
  const registrar = (token, id) => new Promise((ok) => {
    aguardando.set(++rid, ok);
    if (lote.length === 0) setImmediate(() => { process.send({ t: 'lote', itens: lote }); lote = []; });
    lote.push([rid, token, id]);
  });
  const resolver = (id, v) => { const f = aguardando.get(id); aguardando.delete(id); f?.(v); };

  process.on('message', (m) => {
    if (m.t === 'certificado') ouvir(m);
    else if (m.t === 'desafio') {
      const textos = [];
      for (const x of m.mensagens) textos[x.id] = x.texto;
      desafio = { token: m.token, textos, corpo: JSON.stringify({ token: m.token, total: N.total, mensagens: m.mensagens }) };
      process.send({ t: 'conhecido', token: m.token });
    } else if (m.t === 'criado') resolver(m.rid, m.token);
    else if (m.t === 'consulta') resolver(m.rid, m.r);
    else for (const [id, v] of m.saida) resolver(id, v);
  });

  const passouDoLimite = () => {
    if (!N.limite) return false;
    const agora = Math.floor(performance.now() / 1000);
    if (agora !== janela) { janela = agora; naJanela = 0; }
    return ++naJanela > N.limite / N.processos;
  };

  let abertos = 0;
  let recusados = 0;
  let bloqueadoAte = 0;
  // Devolve o código da recusa, ou 0 se o envio pode entrar.
  const recusar = (res) => {
    if (!N.abertos) return 0;
    if (performance.now() < bloqueadoAte) return 503;
    if (abertos >= N.abertos) {
      if (N.bloqueio && ++recusados >= N.bloqueio) { recusados = 0; bloqueadoAte = performance.now() + 10000; }
      return 502;
    }
    abertos++;
    let saiu = false;
    const sair = () => { if (!saiu) { saiu = true; abertos--; } };
    res.on('close', sair);
    res.on('finish', sair);
    return 0;
  };
  const atraso = () => N['tardias-ms'] + Math.max(0, N['tardias-max'] - N['tardias-ms']) * Math.random();

  const responder = (res, chegada, codigo, corpo, extra = 0, cab = {}) => {
    const falta = N.atraso + extra - (performance.now() - chegada);
    setTimeout(() => {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', ...cab });
      res.end(typeof corpo === 'string' ? corpo : JSON.stringify(corpo));
    }, Math.max(0, falta));
  };

  const lerCorpo = (req) => new Promise((ok, erro) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(partes).toString('utf8'))); } catch { ok(null); } });
    req.on('error', erro);
  });

  const receberMensagem = async (req, res, chegada, token) => {
    const recusa = recusar(res);
    const m = await lerCorpo(req);
    if (recusa) return responder(res, chegada, recusa, { erro: 'recusado' });
    if (!desafio || token !== desafio.token) return responder(res, chegada, 401, { erro: 'token' });
    if (passouDoLimite()) return responder(res, chegada, 429, { erro: 'limite' }, 0, { 'retry-after': '1' });

    const sorteio = Math.random();
    const da5xx = sorteio < N.erros5xx;
    const perde = !da5xx && sorteio < N.erros5xx + N.perdidas;
    // Metade das falhas acontece antes de registrar e metade depois: só /pendentes diz qual foi.
    // No perfil da oficial, 5xx nunca registra.
    const antes = (da5xx && op['perfil-oficial']) || Math.random() < 0.5;
    if ((da5xx || perde) && antes) return falhar(res, chegada, da5xx);

    const valida = m && Object.keys(m).length === 2 && typeof m.texto === 'string'
      && Number.isInteger(m.id) && desafio.textos[m.id] === m.texto;
    const gateway = Math.random() < N.gateway;
    if (gateway || Math.random() < N.tardias) {
      if (gateway) responder(res, chegada, 504, { erro: 'gateway' });
      setTimeout(async () => {
        const r = await registrar(token, valida ? m.id : 0);
        if (!gateway && !op['tardias-mudas']) responder(res, chegada, r === 'invalida' ? 400 : 201, { status: r });
      }, atraso());
      return;
    }
    const r = await registrar(token, valida ? m.id : 0);
    if (da5xx || perde) return falhar(res, chegada, da5xx);
    const extra = Math.random() < N.lentas ? N['lentas-ms'] : 0;
    responder(res, chegada, r === 'invalida' ? 400 : 201, { status: r }, extra);
  };

  // Resposta perdida: metade derruba a conexão, metade nunca responde.
  const falhar = (res, chegada, da5xx) => {
    if (da5xx) return responder(res, chegada, op['perfil-oficial'] ? 500 : 503, { erro: 'simulado' });
    if (Math.random() < 0.5) (res.stream ?? res.socket).destroy();
  };

  const tratar = async (req, res) => {
    const chegada = performance.now();
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const rota = `${req.method} ${req.url}`;
    if (rota === 'POST /desafios/mensagens') return receberMensagem(req, res, chegada, token);
    if (rota === 'GET /desafios/ranking') return responder(res, chegada, 200, await pedir({ t: 'consultar', qual: 'ranking' }));
    if (rota === 'POST /desafios') {
      const b = await lerCorpo(req);
      if (typeof b?.nome !== 'string' || typeof b?.ip !== 'string') return responder(res, chegada, 400, { erro: 'nome e ip' });
      await pedir({ t: 'criar', nome: b.nome });
      return responder(res, performance.now(), 200, desafio.corpo);
    }
    if (rota === 'GET /desafios/status' || rota === 'GET /desafios/pendentes') {
      const r = await pedir({ t: 'consultar', qual: rota.split('/')[2], token });
      return r ? responder(res, chegada, 200, r) : responder(res, chegada, 401, { erro: 'token' });
    }
    responder(res, chegada, 404, { erro: 'rota' });
  };

  const ouvir = ({ key, cert }) => {
    const s = http2.createSecureServer({ key, cert, allowHTTP1: true, settings: { maxConcurrentStreams: 100 } });
    s.on('request', (req, res) => tratar(req, res).catch(() => res.destroy?.()));
    s.on('sessionError', () => {});
    s.on('tlsClientError', () => {});
    s.keepAliveTimeout = 65000;
    s.listen({ port: N.porta, host: op.host, backlog: 4096 }, () => process.send({ t: 'pronto' }));
  };
}
