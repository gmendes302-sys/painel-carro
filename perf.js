// Modo desempenho: cronometra arrancadas e retomadas pela velocidade do OBD2,
// estima a potência pela aceleração e monta a curva de potência e torque por rotação.

export const SEGMENTS = [
  { id: '0-100', from: 0, to: 100 },
  { id: '60-100', from: 60, to: 100 },
  { id: '80-120', from: 80, to: 120 },
];

const G = 9.81;
const RHO = 1.2; // densidade do ar (kg/m³)
const CV = 735.5; // watts por cv
const BIN = 250; // largura da faixa de rotação na curva (rpm)

// Momento (interpolado) em que a velocidade cruzou o valor x entre duas amostras.
function cross(a, b, x) {
  if (b.v === a.v) return b.t;
  return a.t + ((b.t - a.t) * (x - a.v)) / (b.v - a.v);
}

export class PerfSession {
  constructor(opts = {}) {
    this.mass = opts.mass || 2200; // kg, com ocupantes
    this.cda = opts.cda ?? 0.95; // área frontal × coeficiente aerodinâmico (m²)
    this.crr = opts.crr ?? 0.013; // resistência à rolagem
    this.refTorque = opts.refTorque ?? null;
    this.baro = opts.baro ?? 101;
    this.last = {};
    this.pre = []; // amostras dos últimos segundos antes de uma medição começar
    this.run = null;
    this.prev = null;
    this.onrun = null;
  }

  // Outros valores (rpm, map, torquePct, rail, maf...) chegam por aqui.
  setValue(key, v) {
    if (v == null || Number.isNaN(v)) return;
    this.last[key] = v;
    // guarda a rotação do momento em que cada dado de motor foi lido
    if (key !== 'rpm') this.last[key + '@rpm'] = this.last.rpm;
    if (key === 'refTorque' && v > 0) this.refTorque = v;
    if (key === 'baro' && v > 50) this.baro = v;
  }

  // Cada leitura de velocidade (km/h) com o horário em segundos.
  addSpeed(t, v) {
    const prev = this.prev;
    this.prev = { t, v };
    const sample = { t, v, ...this.last };
    if (this.run) this.run.samples.push(sample);
    else {
      this.pre.push(sample);
      while (this.pre.length && t - this.pre[0].t > 3) this.pre.shift();
    }
    if (!prev || t <= prev.t) return;

    for (const seg of SEGMENTS) {
      const x = seg.from === 0 ? 0.5 : seg.from;
      if (prev.v < x && v >= x) {
        if (!this.run) this._start(t);
        const r = this.run;
        if (!(seg.id in r.results) && r.active[seg.id] == null) r.active[seg.id] = cross(prev, { t, v }, x);
      }
    }
    const r = this.run;
    if (!r) return;
    r.maxV = Math.max(r.maxV, v);
    if (v > prev.v) r.lastRise = t;
    for (const seg of SEGMENTS) {
      const t0 = r.active[seg.id];
      if (t0 == null) continue;
      if (prev.v < seg.to && v >= seg.to) {
        r.results[seg.id] = cross(prev, { t, v }, seg.to) - t0;
        delete r.active[seg.id];
      } else if (v < r.maxV - 5) {
        delete r.active[seg.id]; // tirou o pé: medição desse trecho cancelada
      }
    }
    if (t - r.lastRise > 2.5 || v < r.maxV - 8) this._finish();
  }

  get status() {
    const r = this.run;
    if (!r) return { running: false };
    const starts = Object.values(r.active);
    return {
      running: true,
      active: Object.keys(r.active),
      elapsed: starts.length ? this.prev.t - Math.min(...starts) : null,
      results: { ...r.results },
    };
  }

  _start(t) {
    this.run = { t0: t, samples: [...this.pre], results: {}, active: {}, maxV: 0, lastRise: t };
  }

  _finish() {
    const r = this.run;
    this.run = null;
    this.pre = [];
    if (!Object.keys(r.results).length) return;
    const a = analyzeRun(r.samples, this);
    this.onrun?.({ ...a, results: r.results, maxSpeed: r.maxV });
  }

  // Encerra uma medição em andamento (ex.: ao desligar o modo).
  stop() {
    if (this.run) this._finish();
  }
}

// Calcula aceleração, potência e torque de cada amostra e agrupa por rotação.
export function analyzeRun(samples, { mass, cda, crr, refTorque, baro }) {
  const pts = samples.filter((s) => s.v > 3);
  const rows = [];
  for (let i = 0; i < pts.length; i++) {
    const c = pts[i];
    // regressão linear da velocidade numa janela de ±0,6 s (reduz o ruído da velocidade inteira do OBD)
    const win = pts.filter((s) => Math.abs(s.t - c.t) <= 0.6);
    if (win.length < 3) continue;
    const mt = win.reduce((x, s) => x + s.t, 0) / win.length;
    const mv = win.reduce((x, s) => x + s.v / 3.6, 0) / win.length;
    let num = 0, den = 0;
    for (const s of win) {
      num += (s.t - mt) * (s.v / 3.6 - mv);
      den += (s.t - mt) ** 2;
    }
    if (!den) continue;
    const acc = num / den; // m/s²
    const v = mv;
    const force = mass * acc + crr * mass * G + 0.5 * RHO * cda * v * v;
    const watts = force * v;
    const row = { rpm: c.rpm, v: c.v };
    if (acc > 0.1) row.cvEst = watts / CV;
    if (c.rpm > 600 && row.cvEst != null) row.nmEst = watts / ((c.rpm * 2 * Math.PI) / 60);
    // dados da central: usa a rotação lida junto com cada um, não a da amostra de velocidade
    const tRpm = c['torquePct@rpm'];
    if (c.torquePct != null && c.torquePct >= 10 && refTorque && tRpm) {
      row.nmEcu = [(c.torquePct * refTorque) / 100, tRpm];
      row.cvEcu = [(row.nmEcu[0] * tRpm * 2 * Math.PI) / 60 / CV, tRpm];
    }
    if (c.map != null && c['map@rpm']) row.boost = [(c.map - (baro || 101)) / 100, c['map@rpm']];
    if (c.rail != null && c['rail@rpm']) row.rail = [c.rail, c['rail@rpm']];
    rows.push(row);
  }

  // média móvel de 3 pontos na potência estimada
  for (let i = 0; i < rows.length; i++) {
    const near = rows.slice(Math.max(0, i - 1), i + 2).filter((r) => r.cvEst != null);
    if (rows[i].cvEst != null && near.length) {
      const k = near.reduce((x, r) => x + r.cvEst, 0) / near.length / rows[i].cvEst;
      rows[i].cvEst *= k;
      if (rows[i].nmEst != null) rows[i].nmEst *= k;
    }
  }

  const keys = ['cvEst', 'nmEst', 'cvEcu', 'nmEcu', 'boost', 'rail'];
  const bins = new Map();
  for (const r of rows) {
    for (const k of keys) {
      if (r[k] == null) continue;
      const [val, rpm] = Array.isArray(r[k]) ? r[k] : [r[k], r.rpm];
      if (!rpm) continue;
      const b = Math.round(rpm / BIN) * BIN;
      const cur = bins.get(b) || { rpm: b };
      cur[k] = Math.max(cur[k] ?? -Infinity, val);
      bins.set(b, cur);
    }
  }
  const curve = [...bins.values()].sort((a, b) => a.rpm - b.rpm);

  const peaks = {};
  for (const k of keys) {
    let best = null;
    for (const p of curve) if (p[k] != null && (!best || p[k] > best[k])) best = p;
    if (best) peaks[k] = { value: best[k], rpm: best.rpm };
  }
  return { curve, peaks, samples: pts.length };
}

// ---------- medições salvas ----------
const KEY = 'painel-carro:medicoes';

export function loadRuns() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}

export function saveRuns(runs) {
  localStorage.setItem(KEY, JSON.stringify(runs.slice(-40)));
}

// ---------- gráfico de curvas ----------
export function drawCurveChart(canvas, series, { unit = '', xLabel = 'rpm' } = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const all = series.flatMap((s) => s.points);
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = '#8b93a5';
  if (all.length < 2) {
    ctx.fillText('Sem dados suficientes', 10, h / 2);
    return;
  }
  const xMin = Math.floor(Math.min(...all.map((p) => p.x)) / 500) * 500;
  const xMax = Math.ceil(Math.max(...all.map((p) => p.x)) / 500) * 500;
  const yMaxRaw = Math.max(...all.map((p) => p.y));
  const yMin = Math.min(0, ...all.map((p) => p.y));
  const step = niceStep((yMaxRaw - yMin) / 4);
  const yMax = Math.ceil(yMaxRaw / step) * step;
  const L = 40, R = 8, T = 8, B = 22;
  const X = (x) => L + ((x - xMin) / (xMax - xMin || 1)) * (w - L - R);
  const Y = (y) => T + (1 - (y - yMin) / (yMax - yMin || 1)) * (h - T - B);

  ctx.strokeStyle = '#2a2f3a';
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  for (let y = Math.ceil(yMin / step) * step; y <= yMax + 1e-9; y += step) {
    ctx.beginPath();
    ctx.moveTo(L, Y(y));
    ctx.lineTo(w - R, Y(y));
    ctx.stroke();
    ctx.fillText(String(Math.round(y * 10) / 10).replace('.', ','), L - 5, Y(y) + 4);
  }
  ctx.textAlign = 'center';
  for (let x = xMin; x <= xMax; x += 500) {
    const end = x === xMax; // o último rótulo encosta na borda: alinha à direita
    ctx.textAlign = end ? 'right' : 'center';
    ctx.fillText(String(x), end ? w - 2 : X(x), h - 6);
  }
  ctx.textAlign = 'left';
  ctx.fillText(unit, L + 4, T + 10);
  ctx.textAlign = 'right';
  ctx.fillText(xLabel, w - R, T + 10);

  for (const s of series) {
    if (s.points.length < 2) continue;
    ctx.beginPath();
    s.points.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.2;
    ctx.setLineDash(s.dash || []);
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}
