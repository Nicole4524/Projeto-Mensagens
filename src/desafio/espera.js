// Quanto esperar por uma resposta antes de liberar a vaga: acompanha o tempo real das respostas,
// como o TCP faz (média + 4 desvios, e nunca menos que o dobro da média). Liberar cedo é seguro, porque o reenvio só acontece
// depois de consultar as pendentes e de respeitar a folga.
const MINIMA = 250;
const INICIAL = 1000;

export function criarEspera(maxima) {
  let media = 0;
  let desvio = 0;
  let extra = 1;
  return {
    get ms() { return Math.min(maxima, Math.max(MINIMA, media ? Math.max(2 * media, media + 4 * desvio) : INICIAL) * extra); },
    medir(ms) {
      if (!media) { media = ms; desvio = ms / 2; return; }
      desvio += (Math.abs(ms - media) - desvio) / 32;
      media += (ms - media) / 32;
    },
    // Na sobrecarga as respostas atrasam: espera mais, em vez de desistir de todas.
    ajustar(sobrecarga) { extra = sobrecarga ? Math.min(8, extra * 2) : Math.max(1, extra * 0.9); },
  };
}
