// Controla quantos envios podem ficar abertos ao mesmo tempo.
// 429 ou 5xx: corta pela metade. Depois de um 429 não volta a subir; depois de 5xx, sobe devagar.
const MINIMO = 2;
const ENTRE_CORTES = 250;

export function criarRitmo(maximo) {
  let teto = maximo;
  let limite = maximo;
  let ultimaMudanca = 0;
  let pausaAte = 0;

  return {
    get limite() { return limite; },
    pausado: (agora) => agora < pausaAte,
    problema(status, retryAfter, agora) {
      if (status === 429) {
        const seg = Number(retryAfter);
        const espera = Number.isFinite(seg) ? seg * 1000 : Date.parse(retryAfter) - Date.now();
        pausaAte = Math.max(pausaAte, agora + (espera > 0 ? espera : 1000));
      }
      if (agora - ultimaMudanca < ENTRE_CORTES) return;
      ultimaMudanca = agora;
      limite = Math.max(MINIMO, Math.floor(limite / 2));
      if (status === 429) teto = limite;
    },
    recuperar(agora) {
      if (limite >= teto || agora - ultimaMudanca < ENTRE_CORTES) return;
      ultimaMudanca = agora;
      limite = Math.min(teto, Math.ceil(limite * 1.25));
    },
  };
}
