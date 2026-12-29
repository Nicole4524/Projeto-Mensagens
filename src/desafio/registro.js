// Registro da execução, para entender depois o que aconteceu. Só ids, tempos e códigos: nunca textos nem token.
import { mkdirSync, writeFileSync } from 'node:fs';

const ms = (n) => Math.round(n * 10) / 10;
export const percentil = (v, q) => (v.length ? ms(v[Math.min(v.length - 1, Math.floor(q * v.length))]) : null);

export function resumir(envios) {
  const codigos = {};
  const certas = [];
  for (const [, , resultado, duracao] of envios) {
    codigos[resultado] = (codigos[resultado] ?? 0) + 1;
    if (resultado >= 200 && resultado < 300) certas.push(duracao);
  }
  certas.sort((a, b) => a - b);
  const lentas = certas.filter((d) => d > 1000);
  return {
    codigos,
    resposta_ms: { p50: percentil(certas, 0.5), p80: percentil(certas, 0.8), p95: percentil(certas, 0.95), max: percentil(certas, 1) },
    lentas: { quantas: lentas.length, menor: percentil(lentas, 0), metade: percentil(lentas, 0.5), maior: percentil(lentas, 1) },
    menor_limite: envios.reduce((m, e) => Math.min(m, e[4]), Infinity),
  };
}

export function gravar({ inicio, config, envios, consultas, resultado }) {
  mkdirSync('logs', { recursive: true });
  const nome = `logs/desafio-${new Date(inicio).toISOString().replace(/[:.]/g, '-')}.log`;
  const linhas = [
    JSON.stringify({ inicio: new Date(inicio).toISOString(), config, resultado }),
    '# consulta: ms desde a criação, pendentes, duração, suspeitas, reenviadas',
    ...consultas.map((c) => `C ${ms(c[0] - inicio)} ${c.slice(1).map(ms).join(' ')}`),
    '# envio: ms desde a criação, id, resultado, duração, limite por thread',
    ...envios.sort((a, b) => a[0] - b[0]).map((e) => `E ${ms(e[0] - inicio)} ${e.slice(1).join(' ')}`),
  ];
  writeFileSync(nome, `${linhas.join('\n')}\n`);
  return nome;
}
