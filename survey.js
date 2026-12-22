// Levantamento do carro: pergunta à central tudo o que ela informa e monta um relatório.
// Só faz leituras (modos 01, 02, 06 e 09); nunca grava nada no carro.
import { PIDS, hexLines, parseSupported, decodePid, parseMode09, dtcFromHex } from './obd.js';

// Nomes dos dados do modo 01 (SAE J1979).
export const PID_NAMES = {
  '01': 'Status da luz de injeção e monitores', '02': 'Código que gerou o freeze frame', '03': 'Sistema de combustível',
  '04': 'Carga do motor', '05': 'Temp. do líquido de arrefecimento', '06': 'Correção curta B1', '07': 'Correção longa B1',
  '08': 'Correção curta B2', '09': 'Correção longa B2', '0A': 'Pressão de combustível', '0B': 'Pressão do coletor (MAP)',
  '0C': 'Rotação', '0D': 'Velocidade', '0E': 'Avanço de ignição', '0F': 'Temp. do ar de admissão', '10': 'Fluxo de ar (MAF)',
  '11': 'Posição da borboleta', '12': 'Ar secundário', '13': 'Sondas presentes', '14': 'Sonda B1S1', '15': 'Sonda B1S2',
  '16': 'Sonda B1S3', '17': 'Sonda B1S4', '18': 'Sonda B2S1', '19': 'Sonda B2S2', '1A': 'Sonda B2S3', '1B': 'Sonda B2S4',
  '1C': 'Padrão OBD', '1D': 'Sondas presentes (4 bancos)', '1E': 'Entrada auxiliar', '1F': 'Tempo desde a partida',
  '21': 'Km com a luz de injeção acesa', '22': 'Pressão do rail (relativa)', '23': 'Pressão do rail (diesel)',
  '24': 'Sonda larga 1', '25': 'Sonda larga 2', '26': 'Sonda larga 3', '27': 'Sonda larga 4', '28': 'Sonda larga 5',
  '29': 'Sonda larga 6', '2A': 'Sonda larga 7', '2B': 'Sonda larga 8', '2C': 'EGR comandado', '2D': 'Erro do EGR',
  '2E': 'Purga do cânister', '2F': 'Nível de combustível', '30': 'Aquecimentos desde que apagou os códigos',
  '31': 'Km desde que apagou os códigos', '32': 'Pressão do sistema evaporativo', '33': 'Pressão atmosférica',
  '34': 'Sonda larga 1 (corrente)', '35': 'Sonda larga 2 (corrente)', '36': 'Sonda larga 3 (corrente)', '37': 'Sonda larga 4 (corrente)',
  '38': 'Sonda larga 5 (corrente)', '39': 'Sonda larga 6 (corrente)', '3A': 'Sonda larga 7 (corrente)', '3B': 'Sonda larga 8 (corrente)',
  '3C': 'Temp. do catalisador B1S1', '3D': 'Temp. do catalisador B2S1', '3E': 'Temp. do catalisador B1S2', '3F': 'Temp. do catalisador B2S2',
  '41': 'Status dos monitores neste ciclo', '42': 'Tensão do módulo', '43': 'Carga absoluta', '44': 'Lambda comandada',
  '45': 'Borboleta relativa', '46': 'Temp. ambiente', '47': 'Borboleta B', '48': 'Borboleta C', '49': 'Pedal D', '4A': 'Pedal E',
  '4B': 'Pedal F', '4C': 'Borboleta comandada', '4D': 'Tempo com a luz acesa', '4E': 'Tempo desde que apagou os códigos',
  '4F': 'Valores máximos (lambda, tensão, MAP)', '50': 'Valor máximo do MAF', '51': 'Tipo de combustível', '52': '% de etanol',
  '53': 'Pressão evaporativa absoluta', '54': 'Pressão evaporativa', '55': 'Sonda secundária curta B1/B3', '56': 'Sonda secundária longa B1/B3',
  '57': 'Sonda secundária curta B2/B4', '58': 'Sonda secundária longa B2/B4', '59': 'Pressão absoluta do rail', '5A': 'Pedal relativo',
  '5B': 'Vida da bateria híbrida', '5C': 'Temp. do óleo do motor', '5D': 'Momento da injeção', '5E': 'Consumo de combustível (L/h)',
  '5F': 'Norma de emissões', '61': 'Torque pedido', '62': 'Torque real', '63': 'Torque de referência', '64': 'Torque em 5 pontos',
  '65': 'Entradas e saídas auxiliares', '66': 'Fluxo de ar (sensores A/B)', '67': 'Temp. de arrefecimento (sensores)',
  '68': 'Temp. de admissão (sensores)', '69': 'EGR comandado e real', '6A': 'Fluxo de ar diesel (comando/real)', '6B': 'Temp. do EGR',
  '6C': 'Atuador da borboleta', '6D': 'Pressão do rail (comando/real)', '6E': 'Pressão de injeção', '6F': 'Pressão na entrada do turbo',
  '70': 'Controle de pressão do turbo', '71': 'Turbina de geometria variável (VGT)', '72': 'Wastegate', '73': 'Pressão de escape',
  '74': 'Rotação do turbo', '75': 'Temp. do turbo A', '76': 'Temp. do turbo B', '77': 'Temp. do intercooler',
  '78': 'Temp. dos gases de escape B1', '79': 'Temp. dos gases de escape B2', '7A': 'Pressão diferencial do DPF B1',
  '7B': 'Pressão diferencial do DPF B2', '7C': 'Temp. do DPF', '7D': 'Status NOx NTE', '7E': 'Status MP NTE', '7F': 'Tempo de motor ligado',
  '81': 'Tempo de AECD 1', '82': 'Tempo de AECD 2', '83': 'Sensor de NOx', '84': 'Temp. da superfície do coletor',
  '85': 'Sistema de reagente NOx (ARLA 32)', '86': 'Sensor de material particulado', '87': 'Pressão absoluta do coletor',
  '88': 'Sistema de indução SCR', '89': 'AECD 11-15', '8A': 'AECD 16-20', '8B': 'Pós-tratamento diesel', '8C': 'Sensor de O2 (larga)',
  '8D': 'Borboleta G', '8E': 'Torque de atrito do motor', '8F': 'Sensor de MP B1/B2', '90': 'Informação WWH-OBD',
  '91': 'Informação WWH-OBD (ECU)', '92': 'Sistema de controle de combustível', '93': 'Contadores WWH-OBD', '94': 'Alertas e indução NOx',
  '98': 'Temp. dos gases de escape B1 (sensores 5-8)', '99': 'Temp. dos gases de escape B2 (sensores 5-8)', '9A': 'Sistema híbrido/elétrico',
  '9B': 'ARLA 32: concentração, temperatura e nível', '9C': 'Sensor de O2', '9D': 'Fluxo de combustível do motor', '9E': 'Fluxo de escape',
  '9F': 'Uso de combustível', 'A1': 'Sensor de NOx corrigido', 'A2': 'Consumo de combustível por cilindro', 'A3': 'Pressão evaporativa',
  'A4': 'Marcha engatada', 'A5': 'Dosagem de ARLA comandada', 'A6': 'Hodômetro', 'A7': 'Sensor de NOx (concentração)',
  'A8': 'Sensor de NOx corrigido (concentração)', 'A9': 'Status do ABS',
};

export const MODE09_NAMES = {
  '02': 'Chassi (VIN)', '04': 'Calibração', '06': 'Verificação da calibração (CVN)', '08': 'Desempenho dos monitores (gasolina)',
  '0A': 'Nome da central', '0B': 'Desempenho dos monitores (diesel)', '0D': 'Número do motor/ESN', '0F': 'Teste de prontidão',
};

// Itens que mais importam para prever falhas numa picape diesel.
export const HIGHLIGHTS = [
  ['A6', 'Hodômetro (km automático)'], ['7A', 'Pressão do filtro de partículas (DPF)'], ['7C', 'Temperatura do DPF'],
  ['78', 'Temperatura dos gases de escape'], ['83', 'Sensor de NOx'], ['85', 'Sistema do ARLA 32'], ['9B', 'Nível e qualidade do ARLA 32'],
  ['5C', 'Temperatura do óleo'], ['5E', 'Consumo de combustível'], ['69', 'EGR comandado e real'], ['70', 'Controle do turbo'],
  ['74', 'Rotação do turbo'], ['6D', 'Rail comandado e real'], ['7F', 'Horas de motor'], ['A4', 'Marcha engatada'],
];

const ECU_NAMES = {
  '7E8': 'Motor', '7E9': 'Câmbio', '7EA': 'Central 3', '7EB': 'Central 4', '7EC': 'Central 5', '7ED': 'Central 6', '7EE': 'Central 7', '7EF': 'Central 8',
  '18DAF110': 'Motor', '18DAF118': 'Câmbio', '18DAF111': 'Central 2', '18DAF112': 'Central 3', '18DAF117': 'Central 4',
};

// Identifica as centrais que responderam (cabeçalhos ligados com ATH1).
export function parseEcus(resp) {
  const ids = new Set();
  for (const l of hexLines(resp)) {
    const m = l.match(/^([0-9A-F]{8}|[0-9A-F]{3})[0-9A-F]{2}41/);
    if (m) ids.add(m[1]);
  }
  return [...ids].map((id) => ({ id, name: ECU_NAMES[id] || 'Central' }));
}

// Prontidão dos monitores de emissão (bytes B, C e D do PID 01).
export function decodeReadiness([a, b, c, d]) {
  const diesel = !!(b & 0x08);
  const out = { mil: !!(a & 0x80), dtcCount: a & 0x7f, diesel, monitors: [] };
  const add = (name, sup, inc) => sup && out.monitors.push({ name, complete: !inc });
  add('Falha de combustão', b & 0x01, b & 0x10);
  add('Sistema de combustível', b & 0x02, b & 0x20);
  add('Componentes', b & 0x04, b & 0x40);
  const names = diesel
    ? ['Catalisador NMHC', 'Catalisador NOx/SCR', null, 'Pressão do turbo', null, 'Sensor de gases de escape', 'Filtro de partículas (DPF)', 'EGR/VVT']
    : ['Catalisador', 'Catalisador aquecido', 'Sistema evaporativo', 'Ar secundário', 'Ar-condicionado', 'Sonda lambda', 'Aquecedor da sonda', 'EGR/VVT'];
  names.forEach((n, i) => n && add(n, c & (1 << i), d & (1 << i)));
  return out;
}

// Resultados dos testes internos (modo 06, CAN): MID, TID, unidade, valor, mínimo e máximo.
export function parseMode06(resp, mid) {
  const lines = hexLines(resp);
  let data = '';
  if (lines.some((l) => /^[0-9A-F]:/.test(l))) {
    data = lines.filter((l) => /^[0-9A-F]:/.test(l)).map((l) => l.slice(2)).join('');
    data = data.startsWith('46') ? data.slice(2) : data.slice(data.indexOf('46') + 2);
  } else {
    data = lines.filter((l) => l.startsWith('46')).map((l) => l.slice(2)).join('');
  }
  const tests = [];
  for (let i = 0; i + 18 <= data.length; i += 18) {
    const h = data.substr(i, 18);
    if (h.slice(0, 2) !== mid) break;
    const n = (k) => parseInt(h.substr(k, 4), 16);
    const t = { mid, tid: h.substr(2, 2), uas: h.substr(4, 2), value: n(6), min: n(10), max: n(14) };
    t.pass = t.value >= t.min && t.value <= t.max;
    // folga até o limite que importa: só máximo (mín. 0), só mínimo (máx. FFFF) ou os dois
    if (t.min === 0 && t.max > 0 && t.max < 0xffff) t.margin = ((t.max - t.value) / t.max) * 100;
    else if (t.max === 0xffff && t.min > 0) t.margin = Math.min(100, ((t.value - t.min) / t.min) * 100);
    else if (t.max > t.min) t.margin = (Math.min(t.value - t.min, t.max - t.value) / (t.max - t.min)) * 100;
    tests.push(t);
  }
  return tests;
}

const MID_NAMES = {
  '01': 'Sonda B1S1', '02': 'Sonda B1S2', '21': 'Catalisador B1', '22': 'Catalisador B2', '31': 'EGR B1', '32': 'EGR B2',
  '35': 'VVT B1', '39': 'Sistema evaporativo', '61': 'Catalisador NOx/SCR', '71': 'Ar secundário', '81': 'Sistema de combustível B1',
  '82': 'Sistema de combustível B2', '85': 'Pressão do turbo B1', '86': 'Pressão do turbo B2', '90': 'Adsorvedor de NOx B1',
  '98': 'Catalisador SCR B1', '99': 'Catalisador SCR B2', 'A1': 'Falha de combustão geral', 'A2': 'Falha de combustão cil. 1',
  'A3': 'Falha de combustão cil. 2', 'A4': 'Falha de combustão cil. 3', 'A5': 'Falha de combustão cil. 4', 'B0': 'Filtro de partículas B1',
  'B1': 'Filtro de partículas B2',
};
export const midName = (m) => MID_NAMES[m] || (m >= 'A2' && m <= 'AD' ? `Falha de combustão cil. ${parseInt(m, 16) - 0xa1}` : `Monitor ${m}`);

const hexBytes = (resp, prefix) => {
  for (const l of hexLines(resp)) if (l.startsWith(prefix)) return l.slice(prefix.length);
  return null;
};

export async function runSurvey(obd, progress = () => {}) {
  const rep = {
    data: new Date().toISOString(),
    adaptador: obd.elmId || null,
    protocolo: obd.protocol || null,
    can: !!obd.isCan,
    centrais: [],
    tensaoAdaptador: null,
    modo01: {},
    prontidao: null,
    modo09: {},
    modo06: [],
    freezeFrame: null,
    erros: [],
  };
  const ask = async (cmd, t = 4000) => {
    try {
      return await obd.send(cmd, t);
    } catch (e) {
      rep.erros.push(`${cmd}: ${e.message}`);
      return '';
    }
  };

  progress('Lendo tensão e centrais...');
  rep.tensaoAdaptador = (await ask('ATRV')).trim() || null;
  await ask('ATH1');
  rep.centrais = parseEcus(await ask('0100', 6000));
  await ask('ATH0');

  // Modo 01: faixas de PIDs suportados
  const sup = new Set();
  for (const base of ['00', '20', '40', '60', '80', 'A0', 'C0']) {
    if (base !== '00' && !sup.has(base)) break;
    progress(`Procurando dados suportados (${base})...`);
    parseSupported(await ask('01' + base, 6000), base).forEach((x) => sup.add(x));
  }
  const pids = [...sup].filter((p) => !['20', '40', '60', '80', 'A0', 'C0', 'E0'].includes(p)).sort();
  let n = 0;
  for (const pid of pids) {
    progress(`Lendo dados em tempo real (${++n}/${pids.length})...`);
    const r = await ask('01' + pid);
    const known = PIDS.find((p) => p.pid === pid);
    const entry = { nome: PID_NAMES[pid] || `PID ${pid}`, bruto: hexBytes(r, '41' + pid) ?? r.trim() };
    if (known) {
      const v = decodePid(r, known);
      if (v != null) entry.valor = `${Math.round(v * 100) / 100} ${known.unit}`;
    }
    rep.modo01[pid] = entry;
    if (pid === '01' && entry.bruto && /^[0-9A-F]{8}/.test(entry.bruto)) {
      rep.prontidao = decodeReadiness(entry.bruto.match(/../g).slice(0, 4).map((x) => parseInt(x, 16)));
    }
  }

  // Modo 09: informações do veículo
  progress('Lendo informações do veículo...');
  const sup09 = parseSupported(await ask('0900', 6000), '00', '49');
  for (const pid of [...sup09].sort()) {
    const r = await ask('09' + pid, 8000);
    const text = ['02', '04', '0A', '0D'].includes(pid) ? parseMode09(r, pid) : null;
    rep.modo09[pid] = { nome: MODE09_NAMES[pid] || `Info ${pid}`, valor: text, bruto: r.replace(/\s+/g, ' ').trim() };
  }

  // Modo 06: testes internos da central (só CAN)
  if (obd.isCan) {
    const mids = new Set();
    for (const base of ['00', '20', '40', '60', '80', 'A0', 'C0', 'E0']) {
      if (base !== '00' && !mids.has(base)) break;
      progress(`Procurando testes internos (${base})...`);
      parseSupported(await ask('06' + base, 6000), base, '46').forEach((x) => mids.add(x));
    }
    const list = [...mids].filter((m) => !['20', '40', '60', '80', 'A0', 'C0', 'E0'].includes(m)).sort();
    n = 0;
    for (const mid of list) {
      progress(`Lendo testes internos (${++n}/${list.length})...`);
      for (const t of parseMode06(await ask('06' + mid, 6000), mid)) rep.modo06.push({ ...t, nome: midName(mid) });
    }
  }

  // Freeze frame: condições quando um código foi gravado
  if (rep.prontidao?.mil || rep.prontidao?.dtcCount) {
    progress('Lendo freeze frame...');
    const dtcHex = hexBytes(await ask('020200'), '420200');
    if (dtcHex && dtcHex.slice(0, 4) !== '0000') {
      const ff = { codigo: dtcFromHex(dtcHex.slice(0, 4)) };
      for (const p of PIDS.filter((x) => ['0C', '0D', '05', '04', '0B'].includes(x.pid))) {
        const r = await ask('02' + p.pid + '00');
        const v = decodePid(r.replace(new RegExp('42' + p.pid + '00', 'g'), '41' + p.pid), p);
        if (v != null) ff[p.name] = `${Math.round(v)} ${p.unit}`;
      }
      rep.freezeFrame = ff;
    }
  }
  progress('Pronto.');
  return rep;
}
