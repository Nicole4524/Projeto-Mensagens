import { parseArgs } from 'node:util';

export const URL_OFICIAL = 'https://arquietura-aula.sonax.net.br';
export const IDENTIDADE = { nome: 'Nicole', ip: '192.168.0.143' };

const AJUDA = `Uso: npm run desafio -- [opções]
  --protocolo=h1|h2     HTTP/1.1 ou HTTP/2 (padrão h2)
  --conexoes=N          conexões abertas no total (padrão 8)
  --simultaneos=N       envios abertos ao mesmo tempo, no total (padrão 240; no h1 = conexões).
                        A API oficial recusa acima de cerca de 256
  --processos=N         threads de envio (padrão 1)
  --timeout=MS          espera máxima por uma resposta (padrão 90000)
  --folga=MS            idade mínima para reenviar o que ficou sem resposta (padrão 60000)
  --url=URL             endereço da API de teste (padrão https://127.0.0.1:8443)
  --json                mostra só o resultado, em uma linha JSON
  --oficial             usa a API OFICIAL (sem isso, ela nunca é chamada)`;

const inteiro = (nome, valor, max) => {
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`--${nome} precisa ser um inteiro de 1 a ${max}`);
  return n;
};

export function lerConfig(args) {
  const { values: v } = parseArgs({
    args,
    options: {
      protocolo: { type: 'string', default: 'h2' }, conexoes: { type: 'string', default: '8' },
      simultaneos: { type: 'string' }, processos: { type: 'string', default: '1' },
      timeout: { type: 'string', default: '90000' }, folga: { type: 'string', default: '60000' }, url: { type: 'string' },
      json: { type: 'boolean', default: false }, oficial: { type: 'boolean', default: false }, ajuda: { type: 'boolean' },
    },
  });
  if (v.ajuda) { console.log(AJUDA); process.exit(0); }
  if (!['h1', 'h2'].includes(v.protocolo)) throw new Error('--protocolo precisa ser h1 ou h2');
  if (v.oficial && v.url) throw new Error('--oficial e --url não podem ser usados juntos');

  const origem = new URL(v.oficial ? URL_OFICIAL : v.url ?? 'https://127.0.0.1:8443').origin;
  // Trava: um endereço da oficial em --url não passa sem --oficial.
  if (!v.oficial && new URL(origem).hostname.replace(/\.$/, '').endsWith('sonax.net.br')) {
    throw new Error('Para usar a API oficial é preciso --oficial');
  }
  const processos = inteiro('processos', v.processos, 16);
  const conexoes = Math.max(processos, inteiro('conexoes', v.conexoes, 2000));
  const simultaneos = v.protocolo === 'h1' ? conexoes : Math.max(conexoes, inteiro('simultaneos', v.simultaneos ?? '240', 5000));
  return {
    oficial: v.oficial, json: v.json, origem, protocolo: v.protocolo, processos, conexoes, simultaneos,
    timeout: inteiro('timeout', v.timeout, 300000), folga: inteiro('folga', v.folga, 300000),
    // Só a API de teste usa certificado próprio; na oficial o certificado é sempre conferido.
    conferirCertificado: v.oficial,
  };
}
