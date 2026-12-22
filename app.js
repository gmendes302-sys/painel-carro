import { Elm327, PIDS, parseSupported, decodePid, parseDtcs } from './obd.js';
import { BatteryMonitor } from './bm2.js';
import { SimElm, SimBattery, SimTrack } from './sim.js';
import { PerfSession, SEGMENTS, loadRuns, saveRuns, drawCurveChart } from './perf.js';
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
  const x = (i) => (i / (HIST - 1)) * w;
  const y = (v) => h - 3 - ((v - min) / (max - min)) * (h - 6);
  const off = HIST - data.length;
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
document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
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
    if (cls === 'bad') a.push(['bad', `Bateria: ${msg} (${fmt(state.batVoltage, 2)} V)`]);
  }
  if (v.fuel != null && v.fuel < 10) a.push(['warn', `Combustível na reserva: ${fmt(v.fuel)}%`]);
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
  if (m.km) chip('Km', Number(m.km).toLocaleString('pt-BR'));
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
  state.manual = data;
  saveManual(data);
  renderVehicle();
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
  log(`Veículo: ${JSON.stringify(state.vehicle)}`);
  renderVehicle();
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

// ---------- gravação ----------
setInterval(() => {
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
