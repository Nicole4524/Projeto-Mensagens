// Compara configurações do desafio na API DE TESTE: repete cada uma e mostra a mediana e o pior tempo.
// Uso: node scripts/comparar-desafio.js [--vezes=5] [--url=https://...] "--conexoes=128" "--protocolo=h2 --conexoes=8"
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const rodar = promisify(execFile);
const PROGRAMA = fileURLToPath(new URL('../src/desafio/index.js', import.meta.url));
const args = process.argv.slice(2);
const opcao = (nome) => args.find((a) => a.startsWith(`--${nome}=`) && !a.includes(' '))?.split('=')[1];
const vezes = Number(opcao('vezes') ?? 5);
const url = opcao('url');
const configs = args.filter((a) => !/^--(vezes|url)=\S*$/.test(a));
if (!configs.length || configs.some((c) => c.includes('--oficial'))) {
  console.error('Informe as configurações entre aspas. Este script só usa a API de teste.');
  process.exit(1);
}

const resultados = configs.map(() => []);
// Uma volta por todas as configurações de cada vez: se a máquina oscilar, oscila para todas.
for (let v = 0; v < vezes; v++) {
  for (const [i, c] of configs.entries()) {
    const { stdout } = await rodar(process.execPath, [PROGRAMA, ...c.split(/\s+/), ...(url ? [`--url=${url}`] : []), '--json'])
      .catch((e) => ({ stdout: e.stdout || JSON.stringify({ completo: false, erro: e.stderr }) }));
    const r = JSON.parse(stdout);
    if (r.erro) console.error(`${c}: ${r.erro.trim()}`);
    resultados[i].push(r);
  }
}

console.table(configs.map((c, i) => {
  const rs = resultados[i];
  const t = rs.map((r) => r.tempo_api_ms ?? Infinity).sort((a, b) => a - b);
  const soma = (f) => rs.reduce((s, r) => s + (f(r) ?? 0), 0);
  const mediana = t[Math.floor(t.length / 2)];
  return {
    config: c, mediana_ms: mediana, pior_ms: t.at(-1), melhor_ms: t[0], msg_s: Math.round(10_000_000 / mediana),
    completas: `${rs.filter((r) => r.completo).length}/${vezes}`,
    dup: soma((r) => r.status?.duplicadas), inval: soma((r) => r.status?.invalidas),
    falhas: soma((r) => r.sem_resposta + r.conexao_caiu + r.http_429 + r.http_5xx + r.outros_4xx), reenvios: soma((r) => r.enviadas - r.total),
    cpu_envio: `${Math.max(...rs.flatMap((r) => r.uso_cpu_envio ?? [0]))}%`,
  };
}));
