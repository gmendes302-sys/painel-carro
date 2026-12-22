// Relatório mensal: junta os dados dos últimos 30 dias num pedido de análise para o Claude.
import { TRENDS } from './trips.js';
import { itemStatus } from './maint.js';

const DAY = 86400000;
const n = (x, d = 0) => (x == null || Number.isNaN(x) ? '—' : x.toFixed(d).replace('.', ','));
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

export function buildMonthlyReport({ car, km, kmSource, trips, runs, survey, dtcLog, plan, now = Date.now() }) {
  const from = now - 30 * DAY;
  const prevFrom = now - 60 * DAY;
  const real = trips.filter((t) => !t.demo);
  const all = real.length ? real : trips;
  const month = all.filter((t) => new Date(t.start).getTime() >= from);
  const prev = all.filter((t) => { const x = new Date(t.start).getTime(); return x >= prevFrom && x < from; });
  const L = [];

  L.push('Faça uma análise preventiva do meu carro com base nos dados do último mês, coletados pelo OBD2 e por um monitor de bateria.');
  L.push('');
  L.push(`## Carro\n${car}`);
  if (km != null) L.push(`Quilometragem atual: ${Math.round(km).toLocaleString('pt-BR')} km (${kmSource})`);

  L.push('\n## Uso nos últimos 30 dias');
  if (month.length) {
    const tkm = month.reduce((a, t) => a + t.km, 0);
    const tmin = month.reduce((a, t) => a + t.minutes, 0);
    const short = month.filter((t) => t.km < 5).length;
    L.push(`- ${month.length} viagens, ${n(tkm)} km, ${n(tmin / 60, 1)} h de motor ligado`);
    L.push(`- Viagens curtas (menos de 5 km): ${short} de ${month.length}`);
    L.push(`- Tempo parado com motor ligado: ${n(avg(month.map((t) => t.idlePct)))}% em média`);
    L.push(`- Velocidade média em movimento: ${n(avg(month.map((t) => t.avgSpeed)))} km/h`);
    if (all !== real) L.push('- (dados do modo demonstração, não do carro real)');
  } else {
    L.push('- Nenhuma viagem gravada no período.');
  }

  L.push('\n## Indicadores (média deste mês × mês anterior)');
  for (const tr of TRENDS) {
    const a = avg(month.map((t) => t[tr.key]).filter((x) => x != null));
    const b = avg(prev.map((t) => t[tr.key]).filter((x) => x != null));
    if (a == null) continue;
    const range = month.map((t) => t[tr.key]).filter((x) => x != null);
    L.push(`- ${tr.name}: ${n(a, tr.dec)} ${tr.unit} (mín. ${n(Math.min(...range), tr.dec)}, máx. ${n(Math.max(...range), tr.dec)})` +
      (b != null ? ` · mês anterior ${n(b, tr.dec)} ${tr.unit}` : ''));
  }

  const dtcs = (dtcLog || []).filter((d) => new Date(d.date).getTime() >= from);
  L.push('\n## Códigos de falha lidos no período');
  if (dtcs.length) {
    for (const d of dtcs.slice(-10)) {
      L.push(`- ${new Date(d.date).toLocaleDateString('pt-BR')}: ${d.stored.length ? d.stored.join(', ') : 'nenhum confirmado'}${d.pending.length ? ` · pendentes: ${d.pending.join(', ')}` : ''}`);
    }
  } else L.push('- Nenhuma leitura de códigos registrada no período.');

  if (survey) {
    L.push(`\n## Último levantamento da central (${new Date(survey.data).toLocaleDateString('pt-BR')})`);
    const inc = (survey.prontidao?.monitors || []).filter((m) => !m.complete).map((m) => m.name);
    if (survey.prontidao) L.push(`- Luz de injeção: ${survey.prontidao.mil ? 'acesa' : 'apagada'}; monitores incompletos: ${inc.length ? inc.join(', ') : 'nenhum'}`);
    const near = (survey.modo06 || []).filter((t) => !t.pass || (t.margin != null && t.margin < 15));
    L.push(near.length
      ? `- Testes internos perto do limite: ${near.map((t) => `${t.nome} (${t.pass ? Math.round(t.margin) + '% de folga' : 'reprovado'})`).join('; ')}`
      : `- Testes internos: ${(survey.modo06 || []).length} testes, todos com folga.`);
    if (survey.freezeFrame) L.push(`- Freeze frame: ${Object.entries(survey.freezeFrame).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }

  const lastRuns = (runs || []).filter((r) => !r.demo).slice(-2);
  if (lastRuns.length) {
    L.push('\n## Medições de desempenho');
    for (const r of lastRuns) {
      L.push(`- ${r.name} (${new Date(r.date).toLocaleDateString('pt-BR')}): ` +
        Object.entries(r.results).map(([k, v]) => `${k} km/h ${n(v, 2)} s`).join(', ') +
        (r.peaks?.boost ? `, turbo máx. ${n(r.peaks.boost.value, 2)} bar` : ''));
    }
  }

  if (plan?.items?.length) {
    L.push(`\n## Manutenção (plano: ${plan.source})`);
    for (const it of plan.items) {
      const st = itemStatus(it, km, now);
      const when = it.lastDate ? `feito em ${new Date(it.lastDate).toLocaleDateString('pt-BR')}${it.lastKm != null ? ` aos ${it.lastKm.toLocaleString('pt-BR')} km` : ''}` : 'sem registro';
      const left = [
        st.kmLeft != null && (st.kmLeft >= 0 ? `faltam ${Math.round(st.kmLeft).toLocaleString('pt-BR')} km` : `passou ${Math.round(-st.kmLeft).toLocaleString('pt-BR')} km`),
        st.daysLeft != null && (st.daysLeft >= 0 ? `${st.daysLeft} dias` : `atrasado ${-st.daysLeft} dias`),
      ].filter(Boolean).join(' / ');
      const lvl = { due: ' · VENCIDO', soon: ' · PRÓXIMO', ok: ' · em dia', unknown: '' }[st.level];
      L.push(`- ${it.name}: a cada ${it.km ? it.km.toLocaleString('pt-BR') + ' km' : ''}${it.km && it.months ? ' ou ' : ''}${it.months ? it.months + ' meses' : ''} · ${when}${lvl}${left ? ` (${left})` : ''}`);
    }
  }

  L.push('\n## O que eu quero saber');
  L.push('1. O que merece atenção agora, em ordem de prioridade, e o que pode esperar.');
  L.push('2. Tendências preocupantes nos indicadores e o que cada uma pode significar NESTE modelo e motor (pesquise relatos de donos e boletins técnicos).');
  L.push('3. Se o meu padrão de uso (viagens curtas, tempo parado) exige cuidados extras, por exemplo com o filtro de partículas, o ARLA 32 ou a bateria.');
  L.push('4. Manutenções que devo antecipar ou incluir na próxima revisão.');
  L.push('5. O que eu devo observar ou medir no próximo mês.');
  return L.join('\n');
}
