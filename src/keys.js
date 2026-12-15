// Nomes das chaves no Redis. Todo o estado da aplicação vive aqui.
export const K = {
  tr: 'tr', // hash trace_id -> 1 (idempotência)
  ctK: 'ct:k', // hash chave_contato -> contatoId
  ctI: 'ct:i', // hash contatoId -> JSON do contato
  ab: 'ab', // hash contatoId -> protocoloId aberto
  pr: 'pr', // hash protocoloId -> JSON do protocolo
  ms: 'ms', // hash mensagemId -> JSON da mensagem
  seqCt: 'seq:ct',
  seqPr: 'seq:pr',
  seqMs: 'seq:ms',
};

export const KEYS_MENSAGEM = [K.tr, K.ctK, K.ctI, K.ab, K.pr, K.ms, K.seqCt, K.seqPr, K.seqMs];
export const KEYS_ENCERRAMENTO = [K.tr, K.ctK, K.ab, K.pr];

// Auditoria: hash de dados e sequência de cada tipo.
export const AUDITORIA = {
  contatos: { hash: K.ctI, seq: K.seqCt },
  protocolos: { hash: K.pr, seq: K.seqPr },
  mensagens: { hash: K.ms, seq: K.seqMs },
};
