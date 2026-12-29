// Controla quantos envios podem ficar abertos ao mesmo tempo, contando os lentos.
// 429: corta pela metade na hora e não volta a subir.
// 500: a API oficial responde cerca de 15% mesmo com pouco ritmo; só corta se passar bastante disso.
// 502, 503 e outros 5xx: a API está recusando. Diminui logo, e com 503 em sequência para de enviar
// e testa com um envio de cada vez até ela voltar.
const MINIMO = 8;
const JANELA = 250;
const AMOSTRA = 20;
// Os 500 têm amostra maior: com poucas respostas, 15% às vezes parece 30% por acaso.
const AMOSTRA_500 = 150;
const MAX_500 = 0.4;
const MAX_RECUSAS = 0.05;
const SEQUENCIA_503 = 5;
const PAUSA = 2000;

export function criarRitmo(maximo) {
  const minimo = Math.min(MINIMO, maximo);
  let teto = maximo;
  let limite = maximo;
  let pausaAte = 0;
  let ultimo429 = -Infinity;
  let sequencia = 0;
  let bloqueada = false;
  let sondando = false;
  let inicio = 0;
  let total = 0;
  let total500 = 0;
  let erros = 0;
  let recusas = 0;

  const cortar = (fator) => { limite = Math.max(minimo, Math.floor(limite * fator)); };

  return {
    get limite() { return limite; },
    podeEnviar(abertas, agora) {
      if (agora < pausaAte || abertas >= limite) return false;
      if (!bloqueada) return true;
      if (sondando) return false;
      sondando = true;
      return true;
    },
    anotar(status, agora) {
      total++;
      total500++;
      if (status === 503) {
        sondando = false;
        if (++sequencia >= SEQUENCIA_503) { bloqueada = true; pausaAte = agora + PAUSA; }
      } else {
        // Qualquer outra resposta mostra que a API voltou a atender.
        sequencia = 0;
        bloqueada = sondando = false;
      }
      if (status === 500) erros++;
      else if (status > 500) recusas++;
    },
    // O envio de teste ficou sem resposta: libera outro.
    semResposta() { sondando = false; },
    limitado(retryAfter, agora) {
      const seg = Number(retryAfter);
      const espera = Number.isFinite(seg) ? seg * 1000 : Date.parse(retryAfter) - Date.now();
      pausaAte = Math.max(pausaAte, agora + (espera > 0 ? espera : 1000));
      if (agora - ultimo429 < JANELA) return;
      ultimo429 = agora;
      cortar(0.5);
      teto = limite;
    },
    avaliar(agora) {
      if (total < AMOSTRA || agora - inicio < JANELA) return;
      if (recusas / total > MAX_RECUSAS) cortar(0.8);
      else if (total500 >= AMOSTRA_500 && erros / total500 > MAX_500) cortar(0.5);
      else if (limite < teto) limite = Math.min(teto, limite + Math.max(1, Math.floor(teto / 50)));
      inicio = agora;
      total = recusas = 0;
      if (total500 >= AMOSTRA_500) total500 = erros = 0;
    },
  };
}
