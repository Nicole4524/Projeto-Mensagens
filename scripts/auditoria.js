// Percorre toda a auditoria, página por página, e verifica os invariantes.
export async function baixarAuditoria(base, tipo) {
  const todos = [];
  let cursor = null;
  let paginas = 0;
  do {
    const url = `${base}/auditoria?tipo=${tipo}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const res = await fetch(url);
    if (res.status !== 200) throw new Error(`auditoria ${tipo}: HTTP ${res.status}`);
    const corpo = await res.json();
    if (!Array.isArray(corpo.registros) || !('proximo_cursor' in corpo)) throw new Error('formato inválido');
    todos.push(...corpo.registros);
    cursor = corpo.proximo_cursor;
    paginas++;
  } while (cursor !== null);
  return { registros: todos, paginas };
}

export async function verificar(base, confirmadas /* Map trace_id -> {chave, texto} */) {
  const [c, p, m] = await Promise.all(['contatos', 'protocolos', 'mensagens'].map((t) => baixarAuditoria(base, t)));
  const erros = [];
  const strs = (r, campos) => campos.every((k) => typeof r[k] === 'string');

  const contatoPorId = new Map();
  const chaves = new Set();
  for (const r of c.registros) {
    if (!strs(r, ['id', 'chave_contato'])) erros.push(`contato com campo não-string: ${JSON.stringify(r)}`);
    if (chaves.has(r.chave_contato)) erros.push(`contato duplicado: ${r.chave_contato}`);
    if (contatoPorId.has(r.id)) erros.push(`id de contato duplicado: ${r.id}`);
    chaves.add(r.chave_contato);
    contatoPorId.set(r.id, r);
  }

  const protPorId = new Map();
  const abertosPorContato = new Map();
  for (const r of p.registros) {
    if (!strs(r, ['id', 'contato_id', 'status'])) erros.push(`protocolo com campo não-string: ${JSON.stringify(r)}`);
    if (!contatoPorId.has(r.contato_id)) erros.push(`protocolo sem contato: ${r.id}`);
    if (r.status !== 'aberto' && r.status !== 'fechado') erros.push(`status inválido: ${r.status}`);
    if (r.status === 'aberto') abertosPorContato.set(r.contato_id, (abertosPorContato.get(r.contato_id) ?? 0) + 1);
    protPorId.set(r.id, r);
  }
  for (const [cid, n] of abertosPorContato) if (n > 1) erros.push(`contato ${cid} com ${n} protocolos abertos`);

  const msgPorTrace = new Map();
  for (const r of m.registros) {
    if (!strs(r, ['id', 'trace_id', 'protocolo_id', 'texto'])) erros.push(`mensagem com campo não-string: ${JSON.stringify(r)}`);
    if (msgPorTrace.has(r.trace_id)) erros.push(`mensagem duplicada: ${r.trace_id}`);
    msgPorTrace.set(r.trace_id, r);
    if (!protPorId.has(r.protocolo_id)) erros.push(`mensagem sem protocolo: ${r.id}`);
  }

  for (const [trace, esperado] of confirmadas) {
    const r = msgPorTrace.get(trace);
    if (!r) { erros.push(`confirmada e não salva: ${trace}`); continue; }
    if (r.texto !== esperado.texto) erros.push(`texto divergente: ${trace}`);
    const prot = protPorId.get(r.protocolo_id);
    const cont = prot && contatoPorId.get(prot.contato_id);
    if (!cont || cont.chave_contato !== esperado.chave) erros.push(`vínculo incorreto: ${trace}`);
  }

  return {
    erros,
    totais: { contatos: c.registros.length, protocolos: p.registros.length, mensagens: m.registros.length },
    paginas: { contatos: c.paginas, protocolos: p.paginas, mensagens: m.paginas },
    m: m.registros, p: p.registros, c: c.registros,
  };
}
