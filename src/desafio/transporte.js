// Duas formas de enviar, com a mesma interface:
//   iniciar(via, corpo, aoTerminar) -> cancelar    aoTerminar(status, retryAfter); status 0 = sem resposta
// "via" é uma vaga de envio: no h1 é uma conexão; no h2, um espaço dentro de uma conexão compartilhada.
import http2 from 'node:http2';
import { Client } from 'undici';

const ROTA = '/desafios/mensagens';
const AQUECER = '/desafios/ranking';
// Teto de envios abertos por conexão HTTP/2. Se o servidor anunciar menos, vale o dele.
const POR_CONEXAO = 100;

export function criarTransporte({ origem, protocolo, conexoes, conferirCertificado }) {
  return protocolo === 'h1'
    ? http1(origem, conexoes, conferirCertificado)
    : http2Transporte(origem, conexoes, conferirCertificado);
}

function http1(origem, conexoes, rejectUnauthorized) {
  const clientes = Array.from({ length: conexoes }, () => new Client(origem, {
    pipelining: 1, keepAliveTimeout: 60000, headersTimeout: 0, bodyTimeout: 0, connect: { rejectUnauthorized },
  }));
  let cabecalhos;

  const pedir = (via, opcoes, aoTerminar) => {
    let controle = null;
    let cancelado = false;
    let status = 0;
    let espera;
    clientes[via].dispatch(opcoes, {
      onRequestStart(c) { controle = c; if (cancelado) c.abort(new Error('tempo esgotado')); },
      onResponseStart(_c, s, h) { status = s; espera = h['retry-after']; },
      onResponseData() {},
      onResponseEnd() { aoTerminar(status, espera); },
      onResponseError() { aoTerminar(0); },
    });
    return () => { cancelado = true; controle?.abort(new Error('tempo esgotado')); };
  };

  return {
    vias: conexoes,
    capacidade: () => conexoes,
    aquecer: (via) => new Promise((ok) => pedir(via, { method: 'GET', path: AQUECER }, ok)),
    autorizar(token) { cabecalhos = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }; },
    iniciar: (via, corpo, fim) => pedir(via, { method: 'POST', path: ROTA, headers: cabecalhos, body: corpo }, fim),
    fechar: () => Promise.all(clientes.map((c) => c.destroy())),
  };
}

function http2Transporte(origem, conexoes, rejectUnauthorized) {
  const sessoes = new Array(conexoes).fill(null);
  let cabecalhos;

  // Abre de novo a conexão que tiver caído ou recebido um aviso de encerramento.
  const sessao = (i) => {
    let s = sessoes[i];
    if (!s || s.closed || s.destroyed) {
      s = http2.connect(origem, { rejectUnauthorized });
      s.on('error', () => {});
      s.on('goaway', () => s.close());
      sessoes[i] = s;
    }
    return s;
  };

  const pedir = (via, cab, corpo, aoTerminar) => {
    let terminou = false;
    let status = 0;
    let espera;
    const fim = (s) => { if (!terminou) { terminou = true; aoTerminar(s, espera); } };
    let st;
    try { st = sessao(via % conexoes).request(cab, { endStream: !corpo }); } catch { setImmediate(fim, 0); return () => {}; }
    st.on('response', (h) => { status = h[':status']; espera = h['retry-after']; });
    st.on('end', () => fim(status));
    st.on('error', () => fim(0));
    st.on('close', () => fim(0));
    st.resume();
    if (corpo) st.end(corpo);
    return () => st.close(http2.constants.NGHTTP2_CANCEL);
  };

  return {
    vias: conexoes * POR_CONEXAO,
    // As vias são numeradas em rodízio entre as conexões, então cortar as últimas corta igual em todas.
    capacidade: () => conexoes * Math.min(POR_CONEXAO, ...sessoes.map((s) => s?.remoteSettings?.maxConcurrentStreams ?? POR_CONEXAO)),
    aquecer: (via) => new Promise((ok) => pedir(via, { ':method': 'GET', ':path': AQUECER }, null, ok)),
    autorizar(token) {
      cabecalhos = { ':method': 'POST', ':path': ROTA, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    },
    iniciar: (via, corpo, fim) => pedir(via, cabecalhos, corpo, fim),
    fechar: async () => { for (const s of sessoes) s?.destroy(); },
  };
}
