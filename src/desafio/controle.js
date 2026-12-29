// Conexão separada para criar o desafio e consultar status e pendentes.
import { Client } from 'undici';
import { setTimeout as dormir } from 'node:timers/promises';

export function criarControle({ origem, conferirCertificado }) {
  const cliente = new Client(origem, { keepAliveTimeout: 60000, connect: { rejectUnauthorized: conferirCertificado } });
  let token;

  const pedir = async (method, path, corpo, limite = 30000) => {
    const { statusCode, headers, body } = await cliente.request({
      method, path, signal: AbortSignal.timeout(limite),
      headers: { ...(token && { authorization: `Bearer ${token}` }), ...(corpo && { 'content-type': 'application/json' }) },
      body: corpo && JSON.stringify(corpo),
    });
    return { status: statusCode, espera: Number(headers['retry-after']) || 0, texto: await body.text() };
  };

  // Consultas podem ser repetidas à vontade; criar o desafio, nunca.
  const consultar = async (path) => {
    let motivo;
    for (let i = 0; i < 10; i++) {
      try {
        const r = await pedir('GET', path, undefined, 3000);
        if (r.status === 200) return JSON.parse(r.texto);
        motivo = `HTTP ${r.status}`;
        if (r.status !== 429 && r.status < 500) break;
        await dormir(Math.max(r.espera * 1000, 50 * 2 ** i));
      } catch (e) {
        motivo = e.code ?? e.name;
        await dormir(50 * 2 ** i);
      }
    }
    throw new Error(`GET ${path} falhou: ${motivo}`);
  };

  return {
    aquecer: () => consultar('/desafios/ranking'),
    async criarDesafio(identidade) {
      const r = await pedir('POST', '/desafios', identidade);
      if (r.status < 200 || r.status > 299) throw new Error(`Criar o desafio falhou: HTTP ${r.status}`);
      const d = JSON.parse(r.texto);
      token = d.token;
      if (typeof token !== 'string' || !Array.isArray(d.mensagens) || d.mensagens.length !== d.total) {
        throw new Error('A API respondeu a criação do desafio em um formato inesperado');
      }
      return d;
    },
    status: () => consultar('/desafios/status').then((s) => semToken(s, token)),
    pendentes: () => consultar('/desafios/pendentes').then(idsPendentes),
    fechar: () => cliente.destroy(),
  };
}

// O formato de /pendentes na oficial não está documentado: aceita os mais prováveis e, na dúvida, para.
export function idsPendentes(r) {
  const lista = Array.isArray(r) ? r : ['pendentes', 'mensagens', 'ids'].map((k) => r?.[k]).find(Array.isArray);
  const ids = lista?.map((x) => (typeof x === 'object' ? x?.id : x));
  if (!ids || ids.some((id) => id === undefined || id === null)) {
    // Mostra só os nomes e os tipos dos campos, nunca os valores.
    const tipo = (v) => (Array.isArray(v) ? 'lista' : typeof v);
    const campos = tipo(r) === 'object' && r ? Object.entries(r).slice(0, 10).map(([k, v]) => `${k}: ${tipo(v)}`) : [tipo(r)];
    throw Object.assign(new Error(`Formato de /desafios/pendentes desconhecido (${campos.join(', ')})`), { formatoDesconhecido: true });
  }
  return ids;
}

const semToken = (o, token) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'token' || v === token ? undefined : v)));
