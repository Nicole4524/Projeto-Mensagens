// Posições do contador compartilhado entre o processo principal e as threads de envio.
export const C = { confirmadas: 0, sem_resposta: 1, http_429: 2, http_5xx: 3, outros_4xx: 4, conexao_caiu: 5, iniciadas: 6, parar: 7, maior_resposta: 8 };
export const TAMANHO = 9;

export const lerFalhas = (c) => ({
  sem_resposta: c[C.sem_resposta], http_429: c[C.http_429], http_5xx: c[C.http_5xx],
  outros_4xx: c[C.outros_4xx], conexao_caiu: c[C.conexao_caiu],
});
export const terminadas = (c) => c[C.confirmadas] + Object.values(lerFalhas(c)).reduce((a, b) => a + b, 0);
