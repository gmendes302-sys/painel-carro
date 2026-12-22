// Histórico de viagens: um resumo por viagem, para acompanhar tendências e antecipar falhas.

const KEY = 'painel-carro:viagens';
const MIN_SECONDS = 60; // viagens mais curtas não são salvas
const END_AFTER = 90; // segundos com o motor desligado (ou sem dados) para encerrar a viagem

export class TripRecorder {
  constructor(onsave) {
    this.onsave = onsave;
    this.trip = null;
    this.offSince = null;
  }

  // Chamado uma vez por segundo enquanto o OBD está conectado.
  // values: últimos valores lidos; ctx: { battery, dtcCount, demo }
  tick(values, ctx = {}, now = Date.now() / 1000) {
    const running = values.rpm != null && values.rpm > 400;
    if (!this.trip) {
      if (running) this._start(values, ctx, now);
      return;
    }
    const t = this.trip;
    if (!running) {
      this.offSince ??= now;
      if (now - this.offSince >= END_AFTER) this.end(this.offSince);
      return;
    }
    this.offSince = null;
    const dt = Math.min(5, now - t.last);
    t.last = now;
    t.seconds += dt;
    const v = values.speed ?? 0;
    t.km += (v * dt) / 3600;
    t.maxSpeed = Math.max(t.maxSpeed, v);
    if (v < 2) t.idleSeconds += dt;
    else t.movingSeconds += dt;
    if (values.rpm != null) t.maxRpm = Math.max(t.maxRpm, values.rpm);
    if (values.coolant != null) {
      t.maxCoolant = Math.max(t.maxCoolant ?? -99, values.coolant);
      if (t.startCoolant != null && t.startCoolant < 50 && t.warmupSeconds == null && values.coolant >= 80) {
        t.warmupSeconds = Math.round(t.seconds);
      }
    }
    if (values.iat != null) t.maxIat = Math.max(t.maxIat ?? -99, values.iat);
    const volt = ctx.battery ?? values.ecuVolt;
    if (volt != null) {
      t.minVolt = Math.min(t.minVolt ?? 99, volt);
      t.sumVolt = (t.sumVolt || 0) + volt * dt;
      t.voltSeconds = (t.voltSeconds || 0) + dt;
    }
    const full = (values.throttle ?? 0) > 85 || (values.torquePct ?? 0) > 85;
    if (full && values.map != null) {
      const boost = (values.map - (values.baro || 101)) / 100;
      t.maxBoostFull = Math.max(t.maxBoostFull ?? -9, boost);
      t.fullLoadSeconds += dt;
    }
    if (values.fuel != null) t.endFuel = values.fuel;
  }

  _start(values, ctx, now) {
    this.trip = {
      id: Math.round(now * 1000),
      start: new Date(now * 1000).toISOString(),
      last: now,
      seconds: 0,
      km: 0,
      maxSpeed: 0,
      idleSeconds: 0,
      movingSeconds: 0,
      maxRpm: 0,
      fullLoadSeconds: 0,
      startCoolant: values.coolant ?? null,
      startFuel: values.fuel ?? null,
      dtcAtStart: ctx.dtcCount ?? null,
      demo: !!ctx.demo,
    };
    this.offSince = null;
  }

  // Encerra a viagem atual (desconexão ou motor desligado).
  end(at) {
    const t = this.trip;
    this.trip = null;
    this.offSince = null;
    if (!t || t.seconds < MIN_SECONDS) return null;
    const summary = {
      id: t.id,
      start: t.start,
      end: new Date((at ?? t.last) * 1000).toISOString(),
      minutes: round(t.seconds / 60, 1),
      km: round(t.km, 1),
      avgSpeed: t.movingSeconds > 0 ? round((t.km / t.movingSeconds) * 3600, 0) : 0,
      maxSpeed: round(t.maxSpeed, 0),
      idlePct: round((t.idleSeconds / t.seconds) * 100, 0),
      maxRpm: round(t.maxRpm, 0),
      startCoolant: t.startCoolant != null ? round(t.startCoolant, 0) : null,
      maxCoolant: t.maxCoolant != null ? round(t.maxCoolant, 0) : null,
      warmupMin: t.warmupSeconds != null ? round(t.warmupSeconds / 60, 1) : null,
      maxIat: t.maxIat != null ? round(t.maxIat, 0) : null,
      minVolt: t.minVolt != null ? round(t.minVolt, 2) : null,
      avgVolt: t.voltSeconds ? round(t.sumVolt / t.voltSeconds, 2) : null,
      maxBoostFull: t.maxBoostFull != null ? round(t.maxBoostFull, 2) : null,
      fullLoadSeconds: round(t.fullLoadSeconds, 0),
      fuelUsedPct: t.startFuel != null && t.endFuel != null ? round(t.startFuel - t.endFuel, 1) : null,
      dtcAtStart: t.dtcAtStart,
      demo: t.demo,
    };
    this.onsave?.(summary);
    return summary;
  }
}

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

export function loadTrips() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}

export function saveTrips(trips) {
  localStorage.setItem(KEY, JSON.stringify(trips.slice(-300)));
}

// Indicadores acompanhados ao longo das viagens, com o que cada tendência pode indicar.
export const TRENDS = [
  { key: 'warmupMin', span: 4, name: 'Tempo para aquecer (até 80 °C)', unit: 'min', dec: 1,
    hint: 'Subindo com o tempo: válvula termostática pode estar travando aberta.' },
  { key: 'maxCoolant', span: 20, name: 'Temperatura máxima do motor', unit: '°C', dec: 0,
    hint: 'Subindo: verifique nível do líquido, ventoinha e radiador.' },
  { key: 'maxBoostFull', span: 0.6, name: 'Turbo em carga plena', unit: 'bar', dec: 2,
    hint: 'Caindo: mangueira solta ou furada, intercooler, sensor de pressão sujo ou turbo.' },
  { key: 'avgVolt', span: 1.5, name: 'Tensão média com motor ligado', unit: 'V', dec: 2,
    hint: 'Abaixo de 13,5 V ou caindo: alternador, correia ou conexões.' },
  { key: 'minVolt', span: 1.5, name: 'Tensão mínima na viagem', unit: 'V', dec: 2,
    hint: 'Caindo: bateria perdendo capacidade.' },
];
