// Controla quantos envios podem ficar abertos ao mesmo tempo.
// 429: corta pela metade na hora e não volta a subir.
// 5xx e falta de resposta: a API oficial tem cerca de 15% de cada mesmo com pouco ritmo,
// então só corta quando passam bastante disso, sinal de sobrecarga de verdade. Depois sobe devagar.
const MINIMO = 2;
const JANELA = 250;
const AMOSTRA = 40;
const MAX_5XX = 0.3;
const MAX_FALHAS = 0.5;

export function criarRitmo(maximo) {
  let teto = maximo;
  let limite = maximo;
  let pausaAte = 0;
  let ultimo429 = -Infinity;
  let inicio = 0;
  let total = 0;
  let erros = 0;
  let mudas = 0;

  const cortar = () => { limite = Math.max(MINIMO, Math.floor(limite / 2)); };

  return {
    get limite() { return limite; },
    pausado: (agora) => agora < pausaAte,
    anotar(tipo) {
      total++;
      if (tipo === '5xx') erros++;
      else if (tipo === 'muda') mudas++;
    },
    limitado(retryAfter, agora) {
      const seg = Number(retryAfter);
      const espera = Number.isFinite(seg) ? seg * 1000 : Date.parse(retryAfter) - Date.now();
      pausaAte = Math.max(pausaAte, agora + (espera > 0 ? espera : 1000));
      if (agora - ultimo429 < JANELA) return;
      ultimo429 = agora;
      cortar();
      teto = limite;
    },
    // Chamado sempre; devolve true quando a janela mostrou sobrecarga.
    avaliar(agora) {
      if (total < AMOSTRA || agora - inicio < JANELA) return false;
      const sobrecarga = erros / total > MAX_5XX || (erros + mudas) / total > MAX_FALHAS;
      if (sobrecarga) cortar();
      else if (limite < teto) limite = Math.min(teto, Math.ceil(limite * 1.25));
      inicio = agora;
      total = erros = mudas = 0;
      return sobrecarga;
    },
  };
}
