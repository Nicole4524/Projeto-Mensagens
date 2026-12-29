// A partir de quanto tempo um envio é "lento" e deixa de ocupar vaga: acompanha o tempo real das
// respostas rápidas (média + 4 desvios, como o TCP, e nunca menos que o dobro da média).
// O envio lento continua aberto, esperando a resposta: a API ainda pode estar processando.
const MINIMA = 250;
const INICIAL = 1000;

export function criarEspera() {
  let media = 0;
  let desvio = 0;
  return {
    get ms() { return media ? Math.max(MINIMA, 2 * media, media + 4 * desvio) : INICIAL; },
    medir(ms) {
      if (!media) { media = ms; desvio = ms / 2; return; }
      desvio += (Math.abs(ms - media) - desvio) / 32;
      media += (ms - media) / 32;
    },
  };
}
