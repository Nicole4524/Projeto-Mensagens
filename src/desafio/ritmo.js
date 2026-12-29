// Controla quantos envios rápidos podem ficar abertos ao mesmo tempo (os lentos não contam).
// 429: corta pela metade na hora e não volta a subir.
// 5xx: a API oficial responde cerca de 15% mesmo com pouco ritmo, então só corta quando
// passam bastante disso, sinal de sobrecarga de verdade. Depois sobe devagar.
const MINIMO = 8;
const JANELA = 250;
const AMOSTRA = 40;
const MAX_5XX = 0.3;

export function criarRitmo(maximo) {
  let teto = maximo;
  let limite = maximo;
  let pausaAte = 0;
  let ultimo429 = -Infinity;
  let inicio = 0;
  let total = 0;
  let erros = 0;

  const cortar = () => { limite = Math.max(Math.min(MINIMO, maximo), Math.floor(limite / 2)); };

  return {
    get limite() { return limite; },
    pausado: (agora) => agora < pausaAte,
    anotar(erro) { total++; if (erro) erros++; },
    limitado(retryAfter, agora) {
      const seg = Number(retryAfter);
      const espera = Number.isFinite(seg) ? seg * 1000 : Date.parse(retryAfter) - Date.now();
      pausaAte = Math.max(pausaAte, agora + (espera > 0 ? espera : 1000));
      if (agora - ultimo429 < JANELA) return;
      ultimo429 = agora;
      cortar();
      teto = limite;
    },
    avaliar(agora) {
      if (total < AMOSTRA || agora - inicio < JANELA) return;
      if (erros / total > MAX_5XX) cortar();
      else if (limite < teto) limite = Math.min(teto, Math.ceil(limite * 1.25));
      inicio = agora;
      total = erros = 0;
    },
  };
}
