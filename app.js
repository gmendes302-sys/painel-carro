import { Elm327, PIDS, parseSupported, decodePid, parseDtcs } from './obd.js';
import { BatteryMonitor } from './bm2.js';
import { SimElm, SimBattery, SimTrack } from './sim.js';
import { PerfSession, SEGMENTS, loadRuns, saveRuns, drawCurveChart } from './perf.js';
import { runSurvey, HIGHLIGHTS, PID_NAMES } from './survey.js';
import { TripRecorder, loadTrips, saveTrips, TRENDS } from './trips.js';
import { loadPlan, savePlan, itemStatus, markDone, importPlan, buildPlanPrompt } from './maint.js';
import { buildMonthlyReport } from './report.js';
import { readVehicleInfo, decodeVin, MANUAL_FIELDS, loadManual, saveManual } from './vehicle.js';

const $ = (s) => document.querySelector(s);
const HIST = 150; // pontos guardados para os gráficos

const state = {
  values: {},
  history: {},
  session: [],
  obd: null,
  bat: null,
  batVoltage: null,
  polling: false,
  supported: null,
  wakeLock: null,
  vehicle: {},
  manual: loadManual(),
  dtcs: { stored: [], pending: [] },
  perf: null,
  runs: loadRuns(),
  cmp: [],
  trips: loadTrips(),
  surveying: false,
  survey: JSON.parse(localStorage.getItem('painel-carro:levantamento') || 'null'),
  plan: loadPlan(),
  dtcLog: JSON.parse(localStorage.getItem('painel-carro:falhas') || '[]'),
};

// ---------- utilidades ----------
function log(msg) {
  const el = $('#log');
  el.textContent = (`[${new Date().toLocaleTimeString('pt-BR')}] ${msg}\n` + el.textContent).slice(0, 10000);
  console.log(msg);
}
const fmt = (v, dec = 0) => (v == null || Number.isNaN(v) ? '--' : v.toFixed(dec).replace('.', ','));

function drawSpark(canvas, data, color = '#4da3ff', opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  if (!data || data.length < 2) return;
  let min = Math.min(...data), max = Math.max(...data);
  if (opts.min != null) min = Math.min(min, opts.min);
  if (opts.max != null) max = Math.max(max, opts.max);
  if (max - min < 1e-6) { max += 1; min -= 1; }
  const N = opts.fit ? Math.max(data.length, 2) : HIST;
  const x = (i) => (i / (N - 1)) * w;
  const y = (v) => h - 3 - ((v - min) / (max - min)) * (h - 6);
  const off = N - data.length;
  if (opts.bands) {
    for (const b of opts.bands) {
      ctx.fillStyle = b.color;
      const y1 = y(Math.min(b.to, max)), y2 = y(Math.max(b.from, min));
      ctx.fillRect(0, y1, w, y2 - y1);
    }
  }
  ctx.beginPath();
  data.forEach((v, i) => (i ? ctx.lineTo(x(i + off), y(v)) : ctx.moveTo(x(i + off), y(v))));
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

// ---------- abas ----------
document.querySelectorAll('button[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    const tab = b.dataset.tab;
    document.querySelectorAll('button[data-tab]').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + tab));
    window.scrollTo(0, 0);
    redrawAll();
  })
);

// ---------- painel ----------
function buildGauges() {
  const grid = $('#gauges');
  grid.innerHTML = '';
  const list = PIDS.filter((p) => p.gauge !== false && (!state.supported || state.supported.has(p.pid)));
  for (const p of list) {
    const card = document.createElement('div');
    card.className = 'card';
    card.id = 'g-' + p.key;
    card.innerHTML = `<div class="label">${p.name}</div>
      <div class="value"><span class="v">--</span><small> ${p.unit}</small></div>
      <canvas class="spark"></canvas>`;
    grid.appendChild(card);
  }
  $('#painel-hint').hidden = true;
}

function updateGauge(p) {
  const card = $('#g-' + p.key);
  if (!card) return;
  card.querySelector('.v').textContent = fmt(state.values[p.key], p.dec);
  if (card.offsetParent) drawSpark(card.querySelector('canvas'), state.history[p.key]);
}

function record(key, value) {
  state.values[key] = value;
  (state.history[key] ||= []).push(value);
  if (state.history[key].length > HIST) state.history[key].shift();
  const p = PIDS.find((x) => x.key === key);
  if (p) updateGauge(p);
  if (key === 'ecuVolt' && !state.bat) updateBattery(value, 'ECU do carro (PID 42)');
  if (state.perf) {
    if (key === 'speed') state.perf.addSpeed(performance.now() / 1000, value);
    else state.perf.setValue(key, value);
  }
  checkAlerts();
}

function redrawAll() {
  PIDS.forEach(updateGauge);
  drawBatChart();
  renderCompare();
  renderTrends();
  renderMaint();
}

// ---------- bateria ----------
function batteryStatus(v, running) {
  if (running) {
    if (v < 13.2) return ['Alternador pode não estar carregando', 'bad'];
    if (v > 14.9) return ['Tensão de carga alta demais', 'bad'];
    return ['Alternador carregando normalmente', 'ok'];
  }
  if (v >= 12.6) return ['Carga completa (~100%)', 'ok'];
  if (v >= 12.4) return ['Carga boa (~75%)', 'ok'];
  if (v >= 12.2) return ['Carga média (~50%)', 'warn'];
  if (v >= 12.0) return ['Carga baixa (~25%)', 'warn'];
  return ['Bateria descarregada', 'bad'];
}

function isRunning() {
  if (state.values.rpm != null) return state.values.rpm > 400;
  return state.batVoltage != null && state.batVoltage > 13.3;
}

function updateBattery(v, source) {
  state.batVoltage = v;
  (state.history.battery ||= []).push(v);
  if (state.history.battery.length > HIST) state.history.battery.shift();
  $('#bat-v').textContent = fmt(v, 2);
  const [msg, cls] = batteryStatus(v, isRunning());
  const badge = $('#bat-msg');
  badge.textContent = msg;
  badge.className = 'badge ' + cls;
  $('#bat-src').textContent = 'Fonte: ' + source;
  drawBatChart();
  checkAlerts();
}

function drawBatChart() {
  const c = $('#bat-chart');
  if (!c.offsetParent || !state.history.battery) return;
  drawSpark(c, state.history.battery, '#3ccf7a', {
    min: 11.5,
    max: 15,
    bands: [
      { from: 0, to: 12.0, color: 'rgba(255,93,93,.08)' },
      { from: 13.7, to: 14.7, color: 'rgba(60,207,122,.08)' },
    ],
  });
}

// ---------- alertas ----------
function checkAlerts() {
  const a = [];
  const v = state.values;
  if (v.coolant > 105) a.push(['bad', `Motor superaquecendo: ${fmt(v.coolant)} °C`]);
  else if (v.coolant > 100) a.push(['warn', `Temperatura do motor alta: ${fmt(v.coolant)} °C`]);
  if (state.batVoltage != null) {
    const [msg, cls] = batteryStatus(state.batVoltage, isRunning());
    // só alerta se durar 30 s (logo após a partida a tensão oscila)
    if (cls === 'bad') state.batBadSince ??= Date.now();
    else state.batBadSince = null;
    if (cls === 'bad' && Date.now() - state.batBadSince > 30000) a.push(['bad', `Bateria: ${msg} (${fmt(state.batVoltage, 2)} V)`]);
  }
  if (v.fuel != null && v.fuel < 10) a.push(['warn', `Combustível na reserva: ${fmt(v.fuel)}%`]);
  const due = maintDue();
  if (due.length) a.push(['warn', `Manutenção vencida: ${due.map((x) => x.name).join(', ')}`]);
  $('#alerts').innerHTML = a.map(([c, m]) => `<div class="alert ${c === 'warn' ? 'warn' : ''}">${m}</div>`).join('');
}

// ---------- cabeçalho do veículo ----------
// Chassi: o lido do carro tem prioridade; o digitado só é usado se o carro não informar.
function currentVin() {
  if (state.vehicle.vin) return { vin: state.vehicle.vin, manual: false };
  const m = (state.manual.vin || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return m ? { vin: m, manual: true } : { vin: null, manual: false };
}

const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function vehicleSummary() {
  const v = state.vehicle, m = state.manual;
  const dec = decodeVin(currentVin().vin) || {};
  return {
    title: m.modelo || dec.maker || 'Seu carro',
    maker: dec.maker,
    year: m.ano || (dec.year ? `${dec.year} (pelo chassi)` : null),
    motor: m.motor,
    fuel: v.fuelType,
  };
}

function renderVehicle() {
  const v = state.vehicle, m = state.manual, sum = vehicleSummary();
  $('#vh-title').textContent = sum.title;
  const sub = [sum.maker && sum.maker !== sum.title ? sum.maker : null, sum.year, m.placa].filter(Boolean);
  $('#vh-sub').textContent = sub.length ? sub.join(' · ') : 'Toque em Editar para cadastrar modelo e motor';

  const chips = [];
  const chip = (label, value, cls = '') => chips.push(`<div class="chip ${cls}"><b>${label}</b>${esc(value)}</div>`);
  const cv = currentVin();
  if (cv.vin) chip(cv.manual ? 'Chassi (digitado)' : 'Chassi (lido do carro)', cv.vin, 'mono');
  if (m.motor) chip('Motor', m.motor);
  if (m.numMotor) chip('Nº do motor', m.numMotor, 'mono');
  if (v.fuelType) chip('Combustível', v.fuelType);
  const ck = currentKm();
  if (ck.km != null) chip(ck.src.startsWith('hodômetro') ? 'Km (hodômetro)' : 'Km', Math.round(ck.km).toLocaleString('pt-BR'));
  if (v.mil != null) chip('Luz de injeção', v.mil ? `Acesa · ${v.dtcCount} código(s)` : 'Apagada', v.mil ? 'bad' : 'ok');
  if (state.obd?.protocol) chip('Protocolo', state.obd.protocol);
  $('#vh-chips').innerHTML = chips.join('');

  const det = [
    ['Calibração', v.calibration],
    ['Central (ECU)', v.ecuName],
    ['Padrão OBD', v.obdStandard],
    ['Adaptador', state.obd?.elmId],
    ['Km desde que apagou os códigos', v.kmSinceClear != null ? `${v.kmSinceClear.toLocaleString('pt-BR')} km` : null],
    ['Km rodados com a luz acesa', v.kmWithMil != null ? `${v.kmWithMil.toLocaleString('pt-BR')} km` : null],
  ].filter(([, x]) => x != null && x !== '');
  $('#vh-details').innerHTML = det.map(([k, x]) => `<dt>${k}</dt><dd>${esc(x)}</dd>`).join('');
  $('#vh-more').hidden = det.length === 0;
}

$('#vh-fields').innerHTML = MANUAL_FIELDS.map(
  (f) => `<label class="field">${f.label}<input name="${f.key}" placeholder="${esc(f.placeholder)}" autocomplete="off"${
    f.key === 'vin' ? ' maxlength="17" autocapitalize="characters" spellcheck="false" style="font-family:ui-monospace,monospace"' : ''
  }></label>`
).join('');
$('#btn-vh-edit').addEventListener('click', () => {
  for (const f of MANUAL_FIELDS) $('#vh-form').elements[f.key].value = state.manual[f.key] || '';
  $('#vh-dialog').showModal();
});
$('#vh-dialog').addEventListener('close', () => {
  if ($('#vh-dialog').returnValue !== 'save') return;
  const data = {};
  for (const f of MANUAL_FIELDS) {
    let val = $('#vh-form').elements[f.key].value.trim();
    if (f.key === 'vin') val = val.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (val) data[f.key] = val;
  }
  if (data.vin && data.vin.length !== 17) {
    alert(`O chassi tem ${data.vin.length} caracteres; o normal são 17. Confira no documento do carro.`);
  }
  if (data.km !== state.manual.km) data.kmDate = new Date().toISOString();
  else if (state.manual.kmDate) data.kmDate = state.manual.kmDate;
  state.manual = data;
  saveManual(data);
  renderVehicle();
  renderMaint();
});

// ---------- OBD ----------
async function detectSupported(obd) {
  const sup = new Set();
  for (const base of ['00', '20', '40', '60']) {
    try {
      const r = await obd.send('01' + base, 8000);
      const s = parseSupported(r, base);
      s.forEach((x) => sup.add(x));
      const next = (parseInt(base, 16) + 0x20).toString(16).toUpperCase().padStart(2, '0');
      if (!s.has(next)) break;
    } catch (e) {
      log(`Falha ao ler PIDs suportados (${base}): ${e.message}`);
      break;
    }
  }
  return sup.size ? sup : null;
}

async function startObd(obd) {
  state.obd = obd;
  obd.ondisconnect = () => onObdDisconnected();
  const id = await obd.connect();
  $('#st-obd').classList.add('on');
  $('#obd-info').textContent = `${obd.name} · ${id}`;
  log(`OBD conectado: ${id}`);
  state.supported = await detectSupported(obd);
  log(`PIDs suportados: ${state.supported ? [...state.supported].join(' ') : 'não detectados (tentando todos)'}`);
  buildGauges();
  $('#dtc-hint').hidden = true;
  obd.elmId = id;
  state.vehicle = await readVehicleInfo(obd, state.supported);
  state.vehicleDemo = obd instanceof SimElm;
  log(`Veículo: ${JSON.stringify(state.vehicle)}`);
  if (state.vehicle.odometer && !(obd instanceof SimElm)) {
    localStorage.setItem('painel-carro:odometro', JSON.stringify({ km: state.vehicle.odometer, date: new Date().toISOString() }));
  }
  renderVehicle();
  renderMaint();
  keepAwake();
  pollLoop();
}

async function pollLoop() {
  if (state.polling) return;
  state.polling = true;
  const active = PIDS.filter((p) => !state.supported || state.supported.has(p.pid));
  const fast = active.filter((p) => p.fast);
  const slow = active.filter((p) => !p.fast);
  const byPid = (id) => active.find((p) => p.pid === id);
  // No modo desempenho: velocidade duas vezes por ciclo, rotação e um dado de motor por vez.
  // turbo e torque com frequência; o resto de vez em quando
  const perfMain = ['0B', '62'].map(byPid).filter(Boolean);
  const perfRare = ['23', '10', '33', '63'].map(byPid).filter(Boolean);
  const perfExtra = [...perfMain, ...perfMain, ...perfRare.slice(0, 1)];
  let rare = 0;
  const fails = {};
  let i = 0;
  while (state.polling && state.obd?.connected) {
    if (state.surveying) {
      await new Promise((r) => setTimeout(r, 300)); // levantamento em andamento usa o adaptador
      continue;
    }
    let batch;
    if (state.perf) {
      batch = [byPid('0D'), byPid('0C'), byPid('0D')].filter(Boolean);
      if (perfExtra.length) {
        const k = i++ % (perfMain.length * 2 + (perfRare.length ? 1 : 0));
        batch.push(k < perfMain.length * 2 ? perfMain[k % perfMain.length] : perfRare[rare++ % perfRare.length]);
      }
    } else {
      batch = [...fast];
      if (slow.length) batch.push(slow[i++ % slow.length]);
    }
    for (const p of batch) {
      if (!state.polling || !state.obd?.connected) break;
      if (fails[p.pid] >= 5) continue; // PID que o carro não responde
      try {
        const r = await state.obd.send('01' + p.pid);
        const v = decodePid(r, p);
        if (v == null) fails[p.pid] = (fails[p.pid] || 0) + 1;
        else { fails[p.pid] = 0; record(p.key, v); }
      } catch (e) {
        log(`Erro lendo ${p.name}: ${e.message}`);
      }
    }
  }
  state.polling = false;
}

function onObdDisconnected() {
  tripRec.end();
  $('#trip-now').textContent = '';
  state.polling = false;
  state.obd = null;
  $('#st-obd').classList.remove('on');
  $('#obd-info').textContent = 'Desconectado';
  log('OBD desconectado');
}

$('#btn-obd').addEventListener('click', async () => {
  if (state.obd) return;
  try {
    await startObd(new Elm327(log));
  } catch (e) {
    log(`Não foi possível conectar o OBD: ${e.message}`);
    state.obd?.disconnect();
    onObdDisconnected();
  }
});
$('#btn-obd-off').addEventListener('click', () => state.obd?.disconnect());

// ---------- códigos de falha ----------
$('#btn-dtc').addEventListener('click', async () => {
  if (!state.obd) return alert('Conecte o adaptador OBD2 primeiro.');
  const ul = $('#dtc-list');
  ul.innerHTML = '<li>Lendo...</li>';
  try {
    const r3 = await state.obd.send('03', 8000);
    log(`Resposta modo 03: ${r3.trim()}`);
    const stored = parseDtcs(r3, state.obd.isCan, '43');
    let pending = [];
    try {
      const r7 = await state.obd.send('07', 8000);
      log(`Resposta modo 07: ${r7.trim()}`);
      pending = parseDtcs(r7, state.obd.isCan, '47').filter((c) => !stored.includes(c));
    } catch (e) {
      log(`Códigos pendentes indisponíveis: ${e.message}`);
    }
    state.dtcs = { stored, pending };
    if (!(state.obd instanceof SimElm)) {
      state.dtcLog = [...state.dtcLog, { date: new Date().toISOString(), stored, pending }].slice(-100);
      localStorage.setItem('painel-carro:falhas', JSON.stringify(state.dtcLog));
    }
    const item = (c, p) => `<li><span><span class="code">${c}</span>${p ? '<span class="pend">pendente</span>' : ''}</span>
      <a href="https://www.google.com/search?q=${c}+c%C3%B3digo+de+falha" target="_blank" rel="noopener">pesquisar</a></li>`;
    ul.innerHTML =
      stored.length + pending.length
        ? stored.map((c) => item(c, false)).join('') + pending.map((c) => item(c, true)).join('')
        : '<li>Nenhum código de falha registrado ✔</li>';
  } catch (e) {
    ul.innerHTML = `<li>Erro: ${e.message}</li>`;
  }
});

$('#btn-clear').addEventListener('click', async () => {
  if (!state.obd) return alert('Conecte o adaptador OBD2 primeiro.');
  if (!confirm('Apagar os códigos de falha e apagar a luz de injeção?\nFaça isso com a ignição ligada e o motor DESLIGADO.')) return;
  try {
    const r = await state.obd.send('04', 8000);
    log(`Resposta modo 04: ${r.trim()}`);
    $('#dtc-list').innerHTML = r.includes('44') ? '<li>Códigos apagados.</li>' : `<li>O carro respondeu: ${r.trim()}</li>`;
  } catch (e) {
    $('#dtc-list').innerHTML = `<li>Erro: ${e.message}</li>`;
  }
});

// ---------- diagnóstico com o Claude ----------
function buildDiagnosisPrompt() {
  const v = state.vehicle, m = state.manual, sum = vehicleSummary();
  const car = [
    m.modelo ? `Modelo: ${m.modelo}` : sum.maker ? `Fabricante: ${sum.maker}` : null,
    sum.year ? `Ano: ${sum.year}` : null,
    m.motor ? `Motor: ${m.motor}` : null,
    v.fuelType ? `Combustível: ${v.fuelType}` : null,
    m.km ? `Quilometragem: ${m.km} km` : null,
    currentVin().vin ? `Chassi (VIN): ${currentVin().vin}` : null,
  ].filter(Boolean);
  const { stored, pending } = state.dtcs;
  const val = state.values;
  const live = [
    val.coolant != null && `temperatura do motor ${fmt(val.coolant)} °C`,
    val.rpm != null && `rotação ${fmt(val.rpm)} rpm`,
    state.batVoltage != null && `bateria ${fmt(state.batVoltage, 2)} V`,
    val.stft != null && `correção curta ${fmt(val.stft, 1)}%`,
    val.ltft != null && `correção longa ${fmt(val.ltft, 1)}%`,
    val.map != null && `pressão do coletor ${fmt(val.map)} kPa`,
    val.maf != null && `MAF ${fmt(val.maf, 1)} g/s`,
  ].filter(Boolean);
  const sintomas = $('#sintomas').value.trim();

  return [
    'Preciso de ajuda para diagnosticar um problema no meu carro.',
    '',
    car.length ? car.join('\n') : '(dados do carro não informados)',
    '',
    stored.length ? `Códigos de falha confirmados (OBD2): ${stored.join(', ')}` : 'Nenhum código de falha confirmado lido pelo OBD2 genérico.',
    pending.length ? `Códigos pendentes: ${pending.join(', ')}` : null,
    sintomas ? `Sintomas: ${sintomas}` : null,
    live.length ? `Leituras atuais: ${live.join(', ')}.` : null,
    v.kmWithMil != null ? `Km rodados com a luz de injeção acesa: ${v.kmWithMil}.` : null,
    '',
    'Por favor, pesquise na internet (fóruns de donos deste modelo e plataforma no Brasil e no exterior, grupos, oficinas especializadas, boletins técnicos e recalls) relatos de outros donos do mesmo modelo, ano e motor com esses códigos ou sintomas, e me diga:',
    '1. As causas mais comuns NESTE carro específico (não só a definição genérica do código), com a frequência com que aparecem nos relatos.',
    '2. O que resolveu na prática para outros donos, ordenado do mais simples e barato (mangueira solta, limpeza de sensor, conector) ao mais caro.',
    '3. Testes que eu mesmo posso fazer para confirmar cada hipótese antes de trocar peças.',
    '4. Se é seguro continuar rodando com o carro até o conserto.',
    'Cite as fontes que encontrar.',
  ].filter((x) => x !== null).join('\n');
}

$('#btn-claude').addEventListener('click', async () => {
  const { stored, pending } = state.dtcs;
  if (!stored.length && !pending.length && !$('#sintomas').value.trim()) {
    return alert('Leia os códigos de falha ou descreva os sintomas antes de pedir a análise.');
  }
  const prompt = buildDiagnosisPrompt();
  let copied = false;
  try {
    await navigator.clipboard.writeText(prompt);
    copied = true;
  } catch {}
  $('#claude-info').textContent = copied
    ? 'Pedido copiado. Se o texto não aparecer no Claude, é só colar.'
    : 'Abrindo o Claude...';
  window.open('https://claude.ai/new?q=' + encodeURIComponent(prompt), '_blank', 'noopener');
});

// ---------- monitor de bateria ----------
async function startBattery(bat) {
  state.bat = bat;
  bat.onreading = (r) => updateBattery(r.voltage, `${bat.name} (${r.model})`);
  bat.ondisconnect = () => {
    state.bat = null;
    $('#st-bat').classList.remove('on');
    $('#bat-info').textContent = 'Desconectado';
    log('Bateria desconectada');
  };
  await bat.connect();
  $('#st-bat').classList.add('on');
  $('#bat-info').textContent = bat.name;
  keepAwake();
}

$('#btn-bat').addEventListener('click', async () => {
  if (state.bat) return;
  try {
    await startBattery(new BatteryMonitor(log));
  } catch (e) {
    log(`Não foi possível conectar a bateria: ${e.message}`);
    state.bat = null;
  }
});
$('#btn-bat-off').addEventListener('click', () => state.bat?.disconnect());

// ---------- demonstração ----------
$('#btn-demo').addEventListener('click', async () => {
  state.obd?.disconnect();
  state.bat?.disconnect();
  await startObd(new SimElm());
  await startBattery(new SimBattery());
  document.querySelector('.tabs button[data-tab="painel"]').click();
});

// ---------- modo desempenho ----------
const pfMass = $('#pf-mass');
pfMass.value = localStorage.getItem('painel-carro:peso') || 2200;
pfMass.addEventListener('change', () => localStorage.setItem('painel-carro:peso', pfMass.value));
const segLabel = (id) => id.replace('-', '–') + ' km/h';
const fmtS = (x) => (x == null ? '--' : fmt(x, 2) + ' s');

function setPerfArmed(on) {
  if (on) {
    if (!state.obd) return alert('Conecte o adaptador OBD2 (ou inicie a demonstração) antes de armar.');
    state.perf = new PerfSession({
      mass: Number(pfMass.value) || 2200,
      refTorque: state.values.refTorque,
      baro: state.values.baro,
    });
    state.perf.onrun = onPerfRun;
    keepAwake();
    log('Modo desempenho armado');
  } else {
    state.perf?.stop();
    state.perf = null;
  }
  $('#btn-pf-arm').textContent = on ? 'Desarmar' : 'Armar medição';
  $('#btn-pf-arm').className = on ? 'danger' : '';
  document.querySelector('.perf-live').classList.toggle('armed', on);
}
$('#btn-pf-arm').addEventListener('click', () => setPerfArmed(!state.perf));

function onPerfRun(r) {
  const run = {
    id: Date.now(),
    date: new Date().toISOString(),
    name: `Medição ${state.runs.length + 1}`,
    mass: state.perf?.mass,
    demo: state.obd instanceof SimElm,
    ...r,
  };
  state.runs.push(run);
  saveRuns(state.runs);
  state.lastRun = run;
  const prev = state.cmp.filter((id) => id !== run.id).slice(-1);
  state.cmp = [...prev, run.id];
  navigator.vibrate?.(200);
  log(`Medição salva: ${JSON.stringify(run.results)}`);
  renderRuns();
  renderCompare();
}

// Painel ao vivo (atualiza 10x por segundo).
setInterval(() => {
  if (!$('#tab-desempenho').classList.contains('active')) return;
  const v = state.values;
  $('#pf-speed').textContent = fmt(v.speed);
  const extra = [
    v.rpm != null && `${fmt(v.rpm)} rpm`,
    v.map != null && `turbo ${fmt((v.map - (v.baro || 101)) / 100, 2)} bar`,
    v.torquePct != null && `torque ${fmt(v.torquePct)}%`,
  ].filter(Boolean);
  $('#pf-extra').textContent = extra.join(' · ') || '\u00a0';
  const st = state.perf?.status || { running: false };
  const badge = $('#pf-state');
  if (!state.perf) [badge.textContent, badge.className] = ['Desligado', 'badge'];
  else if (st.running) [badge.textContent, badge.className] = ['Medindo', 'badge bad'];
  else [badge.textContent, badge.className] = ['Armado · aguardando', 'badge ok'];
  if (st.running && st.elapsed != null) {
    const lag = performance.now() / 1000 - state.perf.prev.t;
    $('#pf-timer').textContent = fmtS(st.elapsed + Math.min(lag, 0.5));
  } else if (!st.running && state.lastRun) {
    $('#pf-timer').textContent = fmtS(state.lastRun.results['0-100'] ?? Object.values(state.lastRun.results)[0]);
  }
  const res = st.running ? st.results : state.lastRun?.results || {};
  $('#pf-segs').innerHTML = SEGMENTS.map((sg) => {
    const live = st.running && st.active.includes(sg.id);
    return `<div class="chip ${live ? 'live' : ''}"><b>${segLabel(sg.id)}</b>${live ? 'medindo…' : fmtS(res[sg.id])}</div>`;
  }).join('');
  $('#btn-pf-launch').hidden = !(state.obd instanceof SimElm);
}, 100);

$('#btn-pf-launch').addEventListener('click', () => {
  const sim = state.obd;
  if (!(sim instanceof SimElm)) return;
  if (!state.perf) setPerfArmed(true);
  const remap = $('#demo-remap').checked;
  if (!sim.track || sim.track.phase === 'idle') sim.track = new SimTrack(remap);
  sim.track.launch();
});

function renderRuns() {
  const box = $('#pf-runs');
  if (!state.runs.length) {
    box.innerHTML = '<p class="sub">Nenhuma medição ainda.</p>';
    return;
  }
  box.innerHTML = [...state.runs].reverse().map((r) => {
    const d = new Date(r.date);
    const p = r.peaks || {};
    const nums = [
      ...SEGMENTS.filter((sg) => r.results[sg.id] != null).map((sg) => `${sg.id}: <b>${fmtS(r.results[sg.id])}</b>`),
      p.cvEst && `~${fmt(p.cvEst.value)} cv nas rodas`,
      p.cvEcu && `${fmt(p.cvEcu.value)} cv (central)`,
      p.boost && `turbo ${fmt(p.boost.value, 2)} bar`,
    ].filter(Boolean).join(' · ');
    return `<div class="run" data-id="${r.id}">
      <input type="checkbox" ${state.cmp.includes(r.id) ? 'checked' : ''} aria-label="Comparar">
      <div><div class="name">${esc(r.name)}${r.demo ? ' <span class="meta">(demonstração)</span>' : ''}</div>
        <div class="meta">${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · ${r.mass || '?'} kg</div>
        <div class="nums">${nums}</div></div>
      <div class="acts"><button class="ghost" data-act="ren">Renomear</button><button class="danger" data-act="del">Apagar</button></div>
    </div>`;
  }).join('');
}

$('#pf-runs').addEventListener('click', (e) => {
  const el = e.target.closest('.run');
  if (!el) return;
  const id = Number(el.dataset.id);
  const run = state.runs.find((r) => r.id === id);
  const act = e.target.dataset.act;
  if (act === 'ren') {
    const n = prompt('Nome da medição (ex.: Original, Stage 1):', run.name);
    if (n?.trim()) run.name = n.trim();
  } else if (act === 'del') {
    if (!confirm(`Apagar "${run.name}"?`)) return;
    state.runs = state.runs.filter((r) => r.id !== id);
    state.cmp = state.cmp.filter((x) => x !== id);
  } else if (e.target.type === 'checkbox') {
    state.cmp = e.target.checked ? [...state.cmp.filter((x) => x !== id), id].slice(-2) : state.cmp.filter((x) => x !== id);
  } else return;
  saveRuns(state.runs);
  renderRuns();
  renderCompare();
});

const RUN_COLORS = ['#4da3ff', '#f5a142'];

function renderCompare() {
  const runs = state.cmp.map((id) => state.runs.find((r) => r.id === id)).filter(Boolean);
  $('#pf-cmp').hidden = runs.length === 0;
  $('#pf-cmp-hint').hidden = runs.length === 2;
  if (!runs.length || !$('#tab-desempenho').classList.contains('active')) return;
  $('#pf-legend').innerHTML = runs.map((r, i) => `<span><i style="background:${RUN_COLORS[i]}"></i>${esc(r.name)}</span>`).join('');
  const line = (r, key) => r.curve.filter((p) => p[key] != null).map((p) => ({ x: p.rpm, y: p[key] }));
  const cv = [], nm = [];
  runs.forEach((r, i) => {
    cv.push({ points: line(r, 'cvEst'), color: RUN_COLORS[i] });
    cv.push({ points: line(r, 'cvEcu'), color: RUN_COLORS[i], dash: [6, 5] });
    const tq = line(r, 'nmEcu');
    nm.push({ points: tq.length ? tq : line(r, 'nmEst'), color: RUN_COLORS[i] });
  });
  drawCurveChart($('#pf-chart-cv'), cv, { unit: 'cv' });
  drawCurveChart($('#pf-chart-nm'), nm, { unit: 'Nm' });

  // tabela: menor tempo é melhor; maior potência é melhor
  const rows = [
    ...SEGMENTS.map((sg) => [segLabel(sg.id), (r) => r.results[sg.id], (x) => fmtS(x), -1]),
    ['Potência estimada (rodas)', (r) => r.peaks?.cvEst?.value, (x) => (x == null ? '--' : fmt(x) + ' cv'), 1],
    ['Potência (central)', (r) => r.peaks?.cvEcu?.value, (x) => (x == null ? '--' : fmt(x) + ' cv'), 1],
    ['Torque (central)', (r) => r.peaks?.nmEcu?.value, (x) => (x == null ? '--' : fmt(x) + ' Nm'), 1],
    ['Turbo máximo', (r) => r.peaks?.boost?.value, (x) => (x == null ? '--' : fmt(x, 2) + ' bar'), 0],
    ['Pressão do rail máx.', (r) => r.peaks?.rail?.value, (x) => (x == null ? '--' : fmt(x) + ' bar'), 0],
  ];
  const head = `<tr><th></th>${runs.map((r) => `<th>${esc(r.name)}</th>`).join('')}${runs.length === 2 ? '<th>Diferença</th>' : ''}</tr>`;
  const body = rows.map(([label, get, show, better]) => {
    const vals = runs.map(get);
    if (vals.every((x) => x == null)) return '';
    let diff = '';
    if (runs.length === 2) {
      const [a, b] = vals;
      if (a != null && b != null && a !== 0) {
        const pct = ((b - a) / Math.abs(a)) * 100;
        const cls = better === 0 || Math.abs(pct) < 0.5 ? '' : pct * better > 0 ? 'up' : 'down';
        diff = `<td class="${cls}">${pct > 0 ? '+' : ''}${fmt(pct, 1)}%</td>`;
      } else diff = '<td>--</td>';
    }
    return `<tr><td>${label}</td>${vals.map((x) => `<td>${show(x)}</td>`).join('')}${diff}</tr>`;
  }).join('');
  $('#pf-table').innerHTML = head + body;
}

renderRuns();

// ---------- levantamento do carro ----------
function renderSurvey() {
  const r = state.survey;
  $('#btn-survey-dl').hidden = !r;
  if (!r) return;
  const m01 = Object.keys(r.modo01);
  const has = (pid) => m01.includes(pid);
  const tests = r.modo06 || [];
  const near = tests.filter((t) => !t.pass || (t.margin != null && t.margin < 15));
  const d = new Date(r.data);
  const parts = [];
  parts.push(`<p class="sub">Feito em ${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} · ${esc(r.protocolo || '')}${r.tensaoAdaptador ? ' · ' + esc(r.tensaoAdaptador) : ''}</p>`);
  parts.push(`<h3>Centrais que responderam (${r.centrais.length})</h3><ul>${r.centrais.map((c) => `<li>${esc(c.name)} <span class="no">(${c.id})</span></li>`).join('') || '<li class="no">Nenhuma identificada</li>'}</ul>`);
  parts.push(`<h3>Itens importantes para prever falhas</h3><ul>${HIGHLIGHTS.map(([pid, name]) =>
    `<li class="${has(pid) ? 'ok' : 'no'}">${has(pid) ? '✔' : '✖'} ${name}${has(pid) && r.modo01[pid].valor ? ` <span class="no">(${esc(r.modo01[pid].valor)})</span>` : ''}</li>`).join('')}</ul>`);
  if (r.prontidao) {
    const mons = r.prontidao.monitors;
    parts.push(`<h3>Monitores de emissão (${r.prontidao.diesel ? 'diesel' : 'gasolina'})</h3><ul>${mons.map((x) =>
      `<li class="${x.complete ? 'ok' : 'warnc'}">${x.complete ? '✔ pronto' : '… incompleto'} · ${esc(x.name)}</li>`).join('')}</ul>`);
  }
  parts.push(`<h3>Testes internos da central (${tests.length})</h3>`);
  if (tests.length) {
    parts.push(near.length
      ? `<ul>${near.map((t) => `<li class="warnc">${esc(t.nome)} (teste ${t.tid}): ${t.pass ? `${Math.round(t.margin)}% de folga até o limite` : 'REPROVADO'}</li>`).join('')}</ul>`
      : '<p class="sub ok">Todos aprovados com folga.</p>');
  } else parts.push('<p class="sub">Nenhum teste disponível.</p>');
  if (r.freezeFrame) {
    parts.push(`<h3>Freeze frame (${esc(r.freezeFrame.codigo)})</h3><ul>${Object.entries(r.freezeFrame).filter(([k]) => k !== 'codigo').map(([k, v]) => `<li>${esc(k)}: ${esc(v)}</li>`).join('')}</ul>`);
  }
  parts.push(`<h3>Todos os dados em tempo real (${m01.length})</h3><div class="pid-chips">${m01.map((p) => `<span title="${esc(r.modo01[p].bruto || '')}">${p} · ${esc(PID_NAMES[p] || r.modo01[p].nome)}</span>`).join('')}</div>`);
  const m09 = Object.entries(r.modo09 || {});
  if (m09.length) parts.push(`<h3>Informações do veículo</h3><ul>${m09.map(([, x]) => `<li>${esc(x.nome)}${x.valor ? ': ' + esc(x.valor) : ''}</li>`).join('')}</ul>`);
  if (r.erros?.length) parts.push(`<p class="sub">${r.erros.length} pergunta(s) sem resposta (normal: nem todo carro responde a tudo).</p>`);
  $('#survey-result').innerHTML = `<div class="survey">${parts.join('')}</div>`;
}

$('#btn-survey').addEventListener('click', async () => {
  if (!state.obd) return alert('Conecte o adaptador OBD2 primeiro (ou inicie a demonstração).');
  if (state.surveying) return;
  state.surveying = true;
  $('#btn-survey').disabled = true;
  await new Promise((r) => setTimeout(r, 400)); // deixa a leitura em andamento terminar
  try {
    state.survey = await runSurvey(state.obd, (msg) => ($('#survey-progress').textContent = msg));
    localStorage.setItem('painel-carro:levantamento', JSON.stringify(state.survey));
    log(`Levantamento: ${Object.keys(state.survey.modo01).length} PIDs, ${state.survey.modo06.length} testes`);
    $('#survey-progress').textContent = 'Pronto. Baixe o relatório e mande para o Claude para planejarmos os próximos recursos.';
    renderSurvey();
  } catch (e) {
    $('#survey-progress').textContent = `Erro no levantamento: ${e.message}`;
  } finally {
    state.surveying = false;
    $('#btn-survey').disabled = false;
  }
});

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}

$('#btn-survey-dl').addEventListener('click', () => {
  const r = state.survey;
  if (!r) return;
  download(`levantamento-${r.data.slice(0, 10)}.json`, JSON.stringify(r, null, 2), 'application/json');
});

renderSurvey();

// ---------- histórico de viagens ----------
const tripRec = new TripRecorder((trip) => {
  state.trips.push(trip);
  saveTrips(state.trips);
  log(`Viagem salva: ${trip.km} km em ${trip.minutes} min`);
  renderTrips();
  renderTrends();
});

function renderTrips() {
  const box = $('#trip-list');
  if (!state.trips.length) {
    box.innerHTML = '<p class="sub">Nenhuma viagem ainda. Elas são gravadas sozinhas quando o OBD está conectado e o motor ligado.</p>';
    return;
  }
  box.innerHTML = [...state.trips].reverse().slice(0, 50).map((t) => {
    const d = new Date(t.start);
    const nums = [
      `${fmt(t.km, 1)} km`, `${fmt(t.minutes, 0)} min`, `média ${t.avgSpeed} km/h`, `${t.idlePct}% parado`,
      t.warmupMin != null && `aqueceu em ${fmt(t.warmupMin, 1)} min`,
      t.maxCoolant != null && `máx. ${t.maxCoolant} °C`,
      t.avgVolt != null && `${fmt(t.avgVolt, 2)} V`,
      t.maxBoostFull != null && `turbo ${fmt(t.maxBoostFull, 2)} bar`,
    ].filter(Boolean).join(' · ');
    return `<div class="run" style="grid-template-columns:1fr">
      <div><div class="name">${d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${t.demo ? ' <span class="meta">(demonstração)</span>' : ''}</div>
      <div class="nums">${nums}</div></div></div>`;
  }).join('');
}

function renderTrends() {
  const box = $('#trend-cards');
  if (!box || !$('#tab-historico').classList.contains('active')) return;
  const real = state.trips.filter((t) => !t.demo);
  const trips = real.length ? real : state.trips;
  box.innerHTML = TRENDS.map((tr) => {
    const vals = trips.map((t) => t[tr.key]).filter((x) => x != null);
    const last = vals.at(-1);
    let delta = '';
    if (vals.length >= 6) {
      // compara as 3 últimas viagens com a média das anteriores
      const recent = vals.slice(-3).reduce((a, b) => a + b, 0) / 3;
      const base = vals.slice(0, -3).reduce((a, b) => a + b, 0) / (vals.length - 3);
      const pct = ((recent - base) / Math.abs(base || 1)) * 100;
      const worse = tr.key === 'maxBoostFull' || tr.key.endsWith('Volt') ? pct < -5 : pct > 10;
      const pctTxt = Math.abs(pct) < 0.5 ? 'estável' : `${pct > 0 ? '+' : ''}${fmt(pct, 0)}%`;
      delta = `<div class="delta ${worse ? 'bad' : ''}">${pctTxt} nas últimas 3 viagens${worse ? ' · ' + tr.hint : ''}</div>`;
    } else if (vals.length) {
      delta = `<div class="delta">${vals.length} de 6 viagens para calcular a tendência</div>`;
    }
    return `<div class="card trend">
      <div class="vh-top"><div class="label">${tr.name}</div><div class="value">${last != null ? fmt(last, tr.dec) : '--'}<small> ${tr.unit}</small></div></div>
      <canvas class="chart" data-key="${tr.key}"></canvas>${delta || `<div class="delta">Sem dados ainda.</div>`}</div>`;
  }).join('');
  box.querySelectorAll('canvas').forEach((c) => {
    const vals = trips.map((t) => t[c.dataset.key]).filter((x) => x != null).slice(-HIST);
    const tr = TRENDS.find((x) => x.key === c.dataset.key);
    const mid = vals.length ? (Math.min(...vals) + Math.max(...vals)) / 2 : 0;
    // escala mínima: variações pequenas não parecem quedas grandes
    drawSpark(c, vals, '#4da3ff', { fit: true, min: mid - tr.span / 2, max: mid + tr.span / 2 });
  });
}

$('#btn-trips-csv').addEventListener('click', () => {
  if (!state.trips.length) return alert('Nenhuma viagem gravada ainda.');
  const cols = Object.keys(state.trips.at(-1));
  const lines = [cols.join(';'), ...state.trips.map((t) => cols.map((c) => (typeof t[c] === 'number' ? String(t[c]).replace('.', ',') : t[c] ?? '')).join(';'))];
  download('viagens.csv', lines.join('\n'), 'text/csv');
});
$('#btn-trips-clear').addEventListener('click', () => {
  if (!confirm('Apagar todas as viagens gravadas?')) return;
  state.trips = [];
  saveTrips([]);
  renderTrips();
  renderTrends();
});

renderTrips();

// ---------- manutenção ----------
// Km atual: hodômetro do carro (PID A6) ou km digitado, somando as viagens gravadas depois.
function currentKm() {
  const tripsSince = (iso) => state.trips.filter((t) => !t.demo && t.start > iso).reduce((a, t) => a + t.km, 0);
  // hodômetro da demonstração só vale enquanto ela está conectada
  if (state.vehicle.odometer && (state.obd || !state.vehicleDemo)) return { km: state.vehicle.odometer, src: 'hodômetro do carro' };
  const odo = JSON.parse(localStorage.getItem('painel-carro:odometro') || 'null');
  if (odo) {
    const extra = tripsSince(odo.date);
    return { km: odo.km + extra, src: extra > 0.5 ? 'hodômetro do carro + viagens gravadas' : 'hodômetro do carro' };
  }
  const base = Number(String(state.manual.km || '').replace(/\D/g, ''));
  if (base) {
    const extra = tripsSince(state.manual.kmDate || '0');
    return { km: base + extra, src: extra > 0.5 ? 'digitado + viagens gravadas' : 'digitado' };
  }
  return { km: null, src: null };
}

function maintDue() {
  const { km } = currentKm();
  return state.plan.items.filter((it) => itemStatus(it, km).level === 'due');
}

function persistPlan() {
  savePlan(state.plan);
  renderMaint();
  checkAlerts();
}

const LEVEL = { due: ['Vencido', 'due'], soon: ['Próximo', 'soon'], ok: ['Em dia', 'ok'], unknown: ['Sem registro', ''] };
const kmTxt = (x) => Math.round(x).toLocaleString('pt-BR');

function renderMaint() {
  if (!$('#mt-items')) return;
  const { km, src } = currentKm();
  $('#mt-km').textContent = km != null ? kmTxt(km) : '--';
  $('#mt-km-src').textContent = km != null ? `Fonte: ${src}` : 'Toque em Atualizar e digite o km do painel.';
  const plan = state.plan;
  $('#mt-source').textContent = plan.source === 'Claude' ? 'Plano pesquisado pelo Claude' : 'Sugestão genérica';
  $('#mt-source').className = 'badge ' + (plan.source === 'Claude' ? 'ok' : 'soon');
  $('#mt-source-hint').textContent = plan.source === 'Claude'
    ? `Importado em ${new Date(plan.importedAt).toLocaleDateString('pt-BR')}. Confira com o manual na próxima revisão.`
    : 'Estes intervalos são só um ponto de partida. Toque em "Pedir plano oficial ao Claude" para trocar pelo plano da montadora.';
  const rank = { due: 0, soon: 1, unknown: 2, ok: 3 };
  const items = plan.items.map((it) => ({ it, st: itemStatus(it, km) })).sort((a, b) => rank[a.st.level] - rank[b.st.level] || (b.st.pct ?? 0) - (a.st.pct ?? 0));
  $('#mt-items').innerHTML = items.map(({ it, st }) => {
    const every = [it.km && `${kmTxt(it.km)} km`, it.months && `${it.months} meses`].filter(Boolean).join(' ou ');
    const last = it.lastDate ? `Última: ${new Date(it.lastDate + 'T12:00').toLocaleDateString('pt-BR')}${it.lastKm != null ? ` aos ${kmTxt(it.lastKm)} km` : ''}` : 'Nunca registrado: toque em Feito ou Editar';
    const left = [
      st.kmLeft != null && (st.kmLeft >= 0 ? `faltam ${kmTxt(st.kmLeft)} km` : `passou ${kmTxt(-st.kmLeft)} km`),
      st.daysLeft != null && (st.daysLeft >= 0 ? `${st.daysLeft} dias` : `atrasado ${-st.daysLeft} dias`),
    ].filter(Boolean).join(' · ');
    const [lbl, cls] = LEVEL[st.level];
    return `<div class="mt ${cls}" data-id="${it.id}">
      <div class="top"><div><div class="name">${esc(it.name)}</div><div class="meta">A cada ${every || '?'}${it.notes ? ' · ' + esc(it.notes) : ''}</div></div>
        <div class="acts"><button data-act="done">Feito</button><button class="ghost" data-act="edit">Editar</button></div></div>
      ${st.pct != null ? `<div class="bar"><i style="width:${Math.min(100, Math.round(st.pct * 100))}%"></i></div>` : ''}
      <div class="meta"><span class="badge ${cls}">${lbl}</span> ${left ? left + ' · ' : ''}${last}</div>
    </div>`;
  }).join('');
  const lg = [...(plan.log || [])].reverse().slice(0, 30);
  $('#mt-log').innerHTML = lg.length
    ? lg.map((x) => `<div class="run" style="grid-template-columns:1fr"><div><div class="name">${esc(x.name)}</div><div class="meta">${new Date(x.date + 'T12:00').toLocaleDateString('pt-BR')}${x.km != null ? ` · ${kmTxt(x.km)} km` : ''}</div></div></div>`).join('')
    : '<p class="sub">Nenhum serviço registrado ainda.</p>';
  renderReportInfo();
}

$('#btn-mt-km').addEventListener('click', () => {
  const cur = currentKm().km;
  const v = prompt('Km atual do painel do carro:', cur != null ? Math.round(cur) : '');
  const num = Number(String(v || '').replace(/\D/g, ''));
  if (!num) return;
  state.manual = { ...state.manual, km: String(num), kmDate: new Date().toISOString() };
  saveManual(state.manual);
  localStorage.removeItem('painel-carro:odometro'); // o km digitado passa a valer
  renderVehicle();
  persistPlan();
});

let editingId = null;
function openItem(it) {
  editingId = it?.id || null;
  const f = $('#mt-form').elements;
  f.name.value = it?.name || '';
  f.km.value = it?.km ?? '';
  f.months.value = it?.months ?? '';
  f.lastKm.value = it?.lastKm ?? '';
  f.lastDate.value = it?.lastDate ?? '';
  f.notes.value = it?.notes || '';
  $('#mt-del').hidden = !it;
  $('#mt-dialog-title').textContent = it ? 'Editar item' : 'Novo item de manutenção';
  $('#mt-dialog').showModal();
}
$('#mt-dialog').addEventListener('close', () => {
  const rv = $('#mt-dialog').returnValue;
  if (rv === 'delete' && editingId) {
    if (!confirm('Apagar este item do plano?')) return;
    state.plan.items = state.plan.items.filter((x) => x.id !== editingId);
  } else if (rv === 'save') {
    const f = $('#mt-form').elements;
    const num = (x) => (x.value === '' ? null : Number(x.value));
    const data = { name: f.name.value.trim(), km: num(f.km), months: num(f.months), lastKm: num(f.lastKm), lastDate: f.lastDate.value || null, notes: f.notes.value.trim() };
    if (!data.name) return;
    const it = state.plan.items.find((x) => x.id === editingId);
    if (it) Object.assign(it, data);
    else state.plan.items.push({ id: 'm' + Date.now().toString(36), ...data });
  } else return;
  persistPlan();
});

$('#mt-items').addEventListener('click', (e) => {
  const el = e.target.closest('.mt');
  const act = e.target.dataset.act;
  if (!el || !act) return;
  const it = state.plan.items.find((x) => x.id === el.dataset.id);
  if (act === 'edit') return openItem(it);
  const cur = currentKm().km;
  const v = prompt(`Registrar "${it.name}" feito hoje.\nKm em que foi feito:`, cur != null ? Math.round(cur) : '');
  if (v === null) return;
  const num = Number(String(v).replace(/\D/g, ''));
  markDone(state.plan, it.id, num || null);
  persistPlan();
});
$('#btn-mt-add').addEventListener('click', () => openItem(null));

function carDescription() {
  const m = state.manual, sum = vehicleSummary();
  return [m.modelo || sum.maker || 'carro', m.motor, m.ano || sum.year, state.vehicle.fuelType].filter(Boolean).join(', ');
}

async function openClaude(prompt, infoEl) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(prompt);
    copied = true;
  } catch {}
  // textos longos não cabem no endereço: abre o Claude vazio para colar
  const url = prompt.length < 6000 ? 'https://claude.ai/new?q=' + encodeURIComponent(prompt) : 'https://claude.ai/new';
  if (infoEl) {
    infoEl.textContent = prompt.length < 6000
      ? copied ? 'Pedido copiado. Se o texto não aparecer no Claude, é só colar.' : 'Abrindo o Claude...'
      : copied ? 'Pedido copiado. Cole na conversa que abriu no Claude.' : 'Não consegui copiar: use "Baixar texto" e cole no Claude.';
  }
  window.open(url, '_blank', 'noopener');
}

$('#btn-mt-claude').addEventListener('click', () => {
  if (!state.manual.modelo) alert('Dica: cadastre o modelo e o motor no cartão do carro (Painel → Editar) para o Claude achar o plano certo.');
  openClaude(buildPlanPrompt(carDescription()), $('#mt-source-hint'));
});
$('#btn-mt-paste').addEventListener('click', () => {
  $('#mt-paste-text').value = '';
  $('#mt-paste-dialog').showModal();
});
$('#mt-paste-dialog').addEventListener('close', () => {
  if ($('#mt-paste-dialog').returnValue !== 'import') return;
  try {
    state.plan = importPlan(state.plan, $('#mt-paste-text').value);
    persistPlan();
    alert(`Plano importado: ${state.plan.items.length} itens.`);
  } catch (e) {
    alert(e.message);
  }
});

// ---------- relatório mensal ----------
function monthlyReport() {
  const { km, src } = currentKm();
  return buildMonthlyReport({
    car: carDescription() + (state.vehicle.vin ? ` · chassi ${state.vehicle.vin}` : ''),
    km, kmSource: src, trips: state.trips, runs: state.runs, survey: state.survey, dtcLog: state.dtcLog, plan: state.plan,
  });
}

function renderReportInfo() {
  const last = localStorage.getItem('painel-carro:ultimo-relatorio');
  const days = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;
  const realTrips = state.trips.filter((t) => !t.demo).length;
  const due = realTrips >= 5 && (days == null || days >= 30);
  $('#mt-report-card').classList.toggle('reminder', due);
  $('#mt-report-status').textContent = due
    ? `Está na hora do relatório mensal${days != null ? ` (último há ${days} dias)` : ''}.`
    : last ? `Último relatório: ${new Date(last).toLocaleDateString('pt-BR')}.` : '';
}

$('#btn-report').addEventListener('click', () => {
  localStorage.setItem('painel-carro:ultimo-relatorio', new Date().toISOString());
  openClaude(monthlyReport(), $('#mt-report-status'));
  setTimeout(renderReportInfo, 4000);
});
$('#btn-report-dl').addEventListener('click', () => {
  download(`relatorio-${new Date().toISOString().slice(0, 10)}.txt`, monthlyReport(), 'text/plain');
});

renderMaint();

// ---------- gravação ----------
setInterval(() => {
  if (state.obd && !state.surveying) {
    tripRec.tick(state.values, { battery: state.batVoltage, dtcCount: state.vehicle.dtcCount, demo: state.obd instanceof SimElm });
    const t = tripRec.trip;
    $('#trip-now').textContent = t ? `gravando viagem · ${fmt(t.km, 1)} km · ${fmt(t.seconds / 60, 0)} min` : '';
  }
  if (!state.obd && !state.bat) return;
  state.session.push({ hora: new Date().toISOString(), ...state.values, bateria: state.batVoltage });
  if (state.session.length > 36000) state.session.shift(); // ~10 h
  $('#rec-info').textContent = `${state.session.length} amostras nesta sessão (1 por segundo).`;
}, 1000);

$('#btn-csv').addEventListener('click', () => {
  if (!state.session.length) return alert('Nada gravado ainda.');
  const cols = ['hora', ...PIDS.map((p) => p.key), 'bateria'];
  const lines = [cols.join(';')].concat(
    state.session.map((s) => cols.map((c) => (typeof s[c] === 'number' ? s[c].toFixed(2).replace('.', ',') : s[c] ?? '')).join(';'))
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `carro-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  a.click();
});

// ---------- tela sempre ligada ----------
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request('screen');
      state.wakeLock.addEventListener('release', () => (state.wakeLock = null));
    }
  } catch (e) {
    log(`Tela sempre ligada indisponível: ${e.message}`);
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (state.obd || state.bat)) keepAwake();
});
window.addEventListener('resize', redrawAll);

// ---------- inicialização ----------
renderVehicle();
if (!navigator.bluetooth) {
  $('#bt-missing').hidden = false;
  $('#btn-obd').disabled = true;
  $('#btn-bat').disabled = true;
}
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
