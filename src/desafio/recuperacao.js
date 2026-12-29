// Entrega tudo: acompanha as falhas e reenvia DURANTE a execução, sempre depois de consultar as pendentes.
import { setTimeout as dormir } from 'node:timers/promises';
import { C, terminadas } from './contadores.js';

const ENTRE_CONSULTAS = 100;
const SEM_AVANCO = 60000;
const MAX_TENTATIVAS = 40;

const agora = () => performance.timeOrigin + performance.now();

// enviarIds(ids) põe na fila das threads; aoFalhar(f) registra quem recebe as falhas.
export async function entregarTudo({ ids, contadores, controle, folga, enviarIds, aoFalhar }) {
  const conhecidas = new Set(ids);
  const suspeitas = new Map(); // id -> { firme, enviada }
  const tentativas = new Map();
  let pedidas = ids.length;
  let faltam = ids.length;
  let ultimoAvanco = agora();
  let aviso;

  aoFalhar((itens) => { for (const [id, tipo, enviada] of itens) suspeitas.set(id, { firme: tipo === 'firme', enviada }); });
  enviarIds(ids);

  while (!contadores[C.parar]) {
    await dormir(suspeitas.size || contadores[C.iniciadas] >= pedidas ? ENTRE_CONSULTAS : 10);
    if (!suspeitas.size && contadores[C.iniciadas] < pedidas) continue;

    const consulta = agora();
    // Só vale para esta consulta o que já tinha falhado antes dela.
    const candidatas = [...suspeitas];
    const tudoTerminou = terminadas(contadores) >= pedidas;
    let pendentes;
    try {
      pendentes = new Set(await controle.pendentes());
    } catch (e) {
      if (!e.formatoDesconhecido) throw e;
      if (!tudoTerminou) continue;
      // Sem saber o que falta, não reenvia nada: vale o que a API confirmou envio por envio.
      aviso = e.message;
      faltam = ids.length - contadores[C.confirmadas];
      break;
    }
    if (pendentes.size < faltam) ultimoAvanco = consulta;
    faltam = pendentes.size;
    if (faltam === 0) break;
    for (const id of pendentes) if (!conhecidas.has(id)) throw new Error('A API listou uma pendente que não foi entregue a nós');
    if (consulta - ultimoAvanco > SEM_AVANCO) break;

    const reenviar = [];
    for (const [id, s] of candidatas) {
      // A situação mudou enquanto a consulta ia e voltava: fica para a próxima.
      if (suspeitas.get(id) !== s) continue;
      if (!pendentes.has(id)) { suspeitas.delete(id); continue; }
      // Sem resposta e ainda pendente: a API pode estar processando. Reenviar cedo criaria duplicada.
      if (!s.firme && consulta - s.enviada < folga) continue;
      const n = (tentativas.get(id) ?? 0) + 1;
      if (n > MAX_TENTATIVAS) continue;
      tentativas.set(id, n);
      suspeitas.delete(id);
      reenviar.push(id);
    }
    // Confirmada, mas ainda na lista: trata como sem resposta e espera a folga.
    if (tudoTerminou && candidatas.length === 0 && suspeitas.size === 0) {
      for (const id of pendentes) suspeitas.set(id, { firme: false, enviada: consulta });
    }
    if (reenviar.length) { pedidas += reenviar.length; enviarIds(reenviar); }
  }
  return { faltam, enviadas: contadores[C.iniciadas], aviso };
}
