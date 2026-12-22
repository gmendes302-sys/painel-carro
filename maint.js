// Plano de manutenção por km e por tempo.

const KEY = 'painel-carro:manutencao';
const DAY = 86400000;

// Sugestão inicial para picape diesel. NÃO é o plano oficial: confira no manual
// ou use o botão que pede ao Claude o plano da montadora.
export const SUGGESTED = [
  { name: 'Óleo do motor e filtro de óleo', km: 10000, months: 12 },
  { name: 'Filtro de combustível (diesel)', km: 20000, months: 24, notes: 'Drenar a água do separador quando o painel avisar.' },
  { name: 'Filtro de ar do motor', km: 20000, months: 24, notes: 'Antes, se rodar em estrada de terra.' },
  { name: 'Filtro de cabine (ar-condicionado)', km: 10000, months: 12 },
  { name: 'Rodízio e calibragem dos pneus', km: 10000, months: 6 },
  { name: 'Fluido de freio', km: null, months: 24 },
  { name: 'Líquido de arrefecimento', km: 60000, months: 60 },
  { name: 'Correia de acessórios', km: 60000, months: 60 },
  { name: 'Revisão na concessionária (garantia)', km: 10000, months: 12 },
  { name: 'Teste da bateria', km: null, months: 12 },
];

let seq = 0;
const newId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

export function loadPlan() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY));
    if (p && Array.isArray(p.items)) return p;
  } catch {}
  return { source: 'sugestão', items: SUGGESTED.map((x) => ({ id: newId(), ...x, lastKm: null, lastDate: null })), log: [] };
}

export function savePlan(plan) {
  localStorage.setItem(KEY, JSON.stringify(plan));
}

// Situação de um item: quanto falta em km e em dias, e o nível de urgência.
export function itemStatus(item, km, now = Date.now()) {
  const st = { level: 'unknown', kmLeft: null, daysLeft: null, pct: null };
  if (item.km && item.lastKm != null && km != null) {
    st.kmLeft = item.lastKm + item.km - km;
    st.pct = Math.max(st.pct ?? 0, (km - item.lastKm) / item.km);
  }
  if (item.months && item.lastDate) {
    const due = new Date(item.lastDate).getTime() + item.months * 30.44 * DAY;
    st.daysLeft = Math.round((due - now) / DAY);
    st.pct = Math.max(st.pct ?? 0, (now - new Date(item.lastDate).getTime()) / (item.months * 30.44 * DAY));
  }
  if (st.pct == null) return st; // nunca registrado
  const soonKm = item.km ? Math.max(1000, item.km * 0.1) : 0;
  if ((st.kmLeft != null && st.kmLeft <= 0) || (st.daysLeft != null && st.daysLeft <= 0)) st.level = 'due';
  else if ((st.kmLeft != null && st.kmLeft <= soonKm) || (st.daysLeft != null && st.daysLeft <= 30)) st.level = 'soon';
  else st.level = 'ok';
  return st;
}

// Marca um item como feito.
export function markDone(plan, id, km, date = new Date()) {
  const it = plan.items.find((x) => x.id === id);
  if (!it) return;
  it.lastKm = km ?? it.lastKm;
  it.lastDate = date.toISOString().slice(0, 10);
  plan.log = [...(plan.log || []), { id, name: it.name, km: it.lastKm, date: it.lastDate }].slice(-200);
}

// Lê o plano que o Claude devolveu (JSON dentro do texto colado) e mantém o histórico dos itens com o mesmo nome.
export function importPlan(plan, text) {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error('Não encontrei a lista do plano (entre colchetes [ ]) no texto colado.');
  let arr;
  try {
    arr = JSON.parse(m[0]);
  } catch {
    throw new Error('O texto colado não está no formato esperado. Copie a resposta inteira do Claude.');
  }
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const items = [];
  for (const x of arr) {
    const name = x.nome || x.name;
    const km = Number(x.km) || null;
    const months = Number(x.meses ?? x.months) || null;
    if (!name || (!km && !months)) continue;
    const old = plan.items.find((o) => norm(o.name) === norm(name));
    items.push({ id: old?.id || newId(), name, km, months, notes: x.obs || x.notes || '', lastKm: old?.lastKm ?? null, lastDate: old?.lastDate ?? null });
  }
  if (!items.length) throw new Error('A lista colada não tem itens válidos.');
  // itens antigos com histórico que não vieram no plano novo são mantidos
  for (const o of plan.items) if ((o.lastKm != null || o.lastDate) && !items.some((i) => i.id === o.id)) items.push(o);
  return { ...plan, source: 'Claude', importedAt: new Date().toISOString(), items };
}

export function buildPlanPrompt(car) {
  return [
    `Preciso do plano de manutenção preventiva oficial do meu carro: ${car}.`,
    'Pesquise o manual do proprietário e o plano de revisões da montadora no Brasil. Se o manual tiver plano para uso severo, use-o (uso urbano com trânsito, viagens curtas, diesel S10 brasileiro, poeira).',
    'Inclua óleo e filtros, filtro de combustível e dreno de água, filtro de ar, filtro de cabine, fluidos (freio, arrefecimento, câmbio, diferencial e transferência, se houver), correias, velas aquecedoras, ARLA 32/SCR, filtro de partículas, pneus e revisões da garantia.',
    'Primeiro explique em poucas linhas as fontes e o que é uso severo nesse carro. Depois, no final, devolva o plano SOMENTE como uma lista JSON neste formato exato, para eu colar no meu app:',
    '[{"nome": "Óleo do motor e filtro", "km": 10000, "meses": 12, "obs": "especificação do óleo"}]',
    'Use null em km ou meses quando o item for só por tempo ou só por quilometragem.',
  ].join('\n');
}
