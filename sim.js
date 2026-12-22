// Simuladores para testar o app sem o carro: respondem como um ELM327 real.
import { PIDS } from './obd.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const h2 = (n) => clamp(Math.round(n), 0, 255).toString(16).toUpperCase().padStart(2, '0');
const h4 = (n) => h2(Math.floor(n / 256)) + h2(n % 256);

// Valores simulados de um carro andando na cidade.
function carState(t) {
  const speed = clamp(45 + 40 * Math.sin(t / 18) + 8 * Math.sin(t / 3.1), 0, 120);
  const rpm = speed < 3 ? 820 + 20 * Math.sin(t) : 900 + speed * 32 + 300 * Math.sin(t / 2.3);
  const throttle = clamp(12 + 25 * Math.cos(t / 18) + 10 * Math.sin(t / 2.3), 0, 100);
  return {
    rpm,
    speed,
    throttle,
    load: clamp(20 + throttle * 0.7, 0, 100),
    coolant: Math.min(91, 35 + t * 1.2) + Math.sin(t / 7),
    iat: 31 + Math.sin(t / 30),
    ecuVolt: 14.15 + 0.08 * Math.sin(t / 5),
    fuel: 63 - t * 0.01,
    maf: 2.5 + rpm / 400 + throttle / 8,
    map: 30 + throttle * 0.6,
    stft: 2 * Math.sin(t / 1.7),
    ltft: 3.1,
    rail: 350 + throttle * 6,
    torquePct: clamp(10 + throttle * 0.6, 0, 100),
    demandPct: clamp(10 + throttle * 0.65, 0, 100),
    baro: 101,
    refTorque: 400,
  };
}

// Pista de testes: física simples de uma picape diesel 2.0 de 170 cv com câmbio de 9 marchas.
const GEARS = [4.7, 2.84, 1.91, 1.38, 1.0, 0.81, 0.7, 0.58, 0.48];
const FINAL = 3.73, WHEEL_R = 0.37, MASS = 2200, EFF = 0.85;

function engineTorque(rpm) {
  if (rpm < 1000) return 200;
  if (rpm < 1750) return 200 + (200 * (rpm - 1000)) / 750;
  if (rpm <= 2500) return 400;
  return Math.max(250, 400 - ((rpm - 2500) * 82) / 1250);
}

export class SimTrack {
  constructor(remap = false) {
    this.remap = remap;
    this.v = 0; // m/s
    this.gear = 0;
    this.phase = 'idle';
    this.shift = 0;
    this.torque = 0;
    this.last = performance.now();
  }
  // Fica 1,5 s parado (como na largada de verdade) e então acelera fundo.
  launch() {
    if (this.phase === 'idle') {
      this.phase = 'wait';
      this.startAt = performance.now() + 1500;
      this.gear = 0;
    }
  }
  rpmNow() {
    const fromWheel = (this.v / WHEEL_R) * GEARS[this.gear] * FINAL * (60 / (2 * Math.PI));
    if (this.phase === 'launch') return Math.max(this.gear === 0 ? 1500 : 1000, fromWheel);
    return Math.max(800, fromWheel);
  }
  tick() {
    const now = performance.now();
    let dt = Math.min(1, (now - this.last) / 1000);
    this.last = now;
    while (dt > 0) {
      const h = Math.min(0.01, dt);
      dt -= h;
      if (this.phase === 'wait' && now >= this.startAt) this.phase = 'launch';
      const rpm = this.rpmNow();
      if (this.phase === 'launch') {
        let T = engineTorque(rpm) * (this.remap ? 1.2 : 1);
        if (this.shift > 0) {
          this.shift -= h;
          T *= 0.4;
        }
        if (rpm > 3900 && this.gear < GEARS.length - 1) {
          this.gear++;
          this.shift = 0.3;
        }
        this.torque = T;
        const drive = (T * GEARS[this.gear] * FINAL * EFF) / WHEEL_R;
        const resist = 0.013 * MASS * 9.81 + 0.5 * 1.2 * 0.95 * this.v * this.v;
        this.v += Math.min(4.5, (drive - resist) / MASS) * h;
        if (this.v >= 132 / 3.6) this.phase = 'brake';
      } else if (this.phase === 'brake') {
        this.torque = 0;
        this.v = Math.max(0, this.v - 6 * h);
        while (this.gear > 0 && this.rpmNow() < 1200) this.gear--;
        if (this.v === 0) this.phase = 'idle';
      } else {
        this.torque = 30;
      }
    }
  }
  state() {
    this.tick();
    const rpm = this.rpmNow();
    const full = this.phase === 'launch';
    const tq = this.torque / 400;
    return {
      rpm,
      speed: this.v * 3.6,
      throttle: full ? 100 : 0,
      load: full ? 100 : 15,
      coolant: 90,
      iat: 34,
      ecuVolt: 14.1,
      fuel: 60,
      maf: full ? 20 + rpm * 0.035 : 8,
      map: full ? Math.min(250, 101 + 140 * tq) : 103,
      stft: 0,
      ltft: 2,
      rail: full ? 400 + 1400 * Math.min(tq, 1.1) : 350,
      torquePct: tq * 100,
      demandPct: full ? 100 * (this.remap ? 1.2 : 1) : 5,
      baro: 101,
      refTorque: 400,
    };
  }
}

// Converte valor -> bytes (inverso das fórmulas em obd.js).
const ENC = {
  '0C': (v) => h4(Math.round(v * 4)),
  '0D': (v) => h2(v),
  '11': (v) => h2((v * 255) / 100),
  '04': (v) => h2((v * 255) / 100),
  '05': (v) => h2(v + 40),
  '0F': (v) => h2(v + 40),
  '42': (v) => h4(Math.round(v * 1000)),
  '2F': (v) => h2((v * 255) / 100),
  '10': (v) => h4(Math.round(v * 100)),
  '0B': (v) => h2(v),
  '06': (v) => h2((v * 128) / 100 + 128),
  '07': (v) => h2((v * 128) / 100 + 128),
  '23': (v) => h4(Math.round((v * 100) / 10)),
  '62': (v) => h2(v + 125),
  '61': (v) => h2(v + 125),
  '33': (v) => h2(v),
  '63': (v) => h4(Math.round(v)),
};

// Dados extras de diesel que o simulador informa só para o levantamento (bytes brutos).
const EXTRA = {
  '5C': '87', // óleo 95 °C
  '5E': '0190', // 20 L/h
  '7A': '070012003A', // pressão do DPF
  '7C': '0F0C80', // temperatura do DPF
  '78': '0F0C800BB8', // temperatura dos gases de escape
  '85': '1F0000000064', // ARLA 32
  A6: '001BC5A0', // hodômetro 182.000 km
};

function supportMask(base) {
  const b = parseInt(base, 16);
  let mask = 0;
  for (const pid of [...PIDS.map((p) => p.pid), '01', '1C', '21', '31', '51', ...Object.keys(EXTRA)]) {
    const n = parseInt(pid, 16);
    if (n > b && n <= b + 32) mask |= 1 << (31 - (n - b - 1));
  }
  if (b + 32 < 0xc0) mask |= 1; // indica que existe a próxima faixa
  return (mask >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

// Monta uma resposta CAN em vários quadros, como o ELM327 devolve com ATS0/ATH0.
function canMultiFrame(bytes) {
  const hex = bytes.map(h2);
  const lines = [bytes.length.toString(16).toUpperCase().padStart(3, '0'), '0:' + hex.slice(0, 6).join('')];
  for (let i = 6, n = 1; i < hex.length; i += 7, n++) lines.push(((n % 16).toString(16).toUpperCase()) + ':' + hex.slice(i, i + 7).join('').padEnd(14, '0'));
  return lines.join('\r');
}
const ascii = (t) => [...t].map((c) => c.charCodeAt(0));

// Máscara de suportados para uma faixa (base) a partir de uma lista, com bit de continuação.
function maskFrom(base, list, lastBase) {
  const b = parseInt(base, 16);
  let mask = 0;
  for (const id of list) {
    const n = parseInt(id, 16);
    if (n > b && n <= b + 32) mask |= 1 << (31 - (n - b - 1));
  }
  if (b < parseInt(lastBase, 16)) mask |= 1;
  return (mask >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
// Testes internos simulados: MID, TID, unidade, valor, mínimo, máximo.
const SIM_TESTS = {
  '31': [['80', '0A', 0x0200, 0x0100, 0x0400]],
  '85': [['91', '0A', 0x0e10, 0x0c80, 0x1000]],
  A2: [['0B', '24', 0x0002, 0, 0x0040]],
  A3: [['0B', '24', 0x0000, 0, 0x0040]],
  A4: [['0B', '24', 0x0001, 0, 0x0040]],
  A5: [['0B', '24', 0x0000, 0, 0x0040]],
  B0: [['82', '0B', 0x0300, 0, 0x0350]],
};
const w = (n) => [n >> 8, n & 0xff];

export class SimElm {
  constructor() {
    this.t0 = performance.now();
    this.connected = true;
    this.isCan = true;
    this.name = 'Simulador ELM327';
    this.dtcs = ['0133', '0302'];
    this.pending = ['0401'];
    this.protocol = 'CAN 11 bits 500k';
  }
  async connect() {
    await sleep(300);
    return 'ELM327 v1.5 (simulado)';
  }
  async send(cmd) {
    await sleep(30);
    if (!this.connected) throw new Error('Adaptador desconectado');
    cmd = cmd.toUpperCase().replace(/\s/g, '');
    if (cmd === 'ATI') return 'ELM327 v1.5';
    if (cmd === 'ATH1' || cmd === 'ATH0') {
      this.headers = cmd === 'ATH1';
      return 'OK';
    }
    if (cmd === 'ATRV') return this.track?.phase === 'idle' ? '12.6V' : '14.1V';
    if (cmd === '0100' && this.headers) return '7E8064100' + supportMask('00') + '\r7E90641009818A001';
    if (/^06(00|20|40|60|80|A0)$/.test(cmd)) return '46' + cmd.slice(2) + maskFrom(cmd.slice(2), Object.keys(SIM_TESTS), 'A0');
    if (cmd.startsWith('06') && SIM_TESTS[cmd.slice(2)]) {
      const mid = parseInt(cmd.slice(2), 16);
      return canMultiFrame([0x46, ...SIM_TESTS[cmd.slice(2)].flatMap(([tid, uas, v, mn, mx]) => [mid, parseInt(tid, 16), parseInt(uas, 16), ...w(v), ...w(mn), ...w(mx)])]);
    }
    if (cmd === '0900') return '4900' + maskFrom('00', ['02', '04', '06', '0A'], '00');
    if (cmd === '0906') return canMultiFrame([0x49, 0x06, 0x01, 0x12, 0x34, 0xab, 0xcd]);
    if (cmd === '020200') return this.dtcs.length ? '420200' + this.dtcs[0] : '4202000000';
    const ff = { '020C00': '420C00' + h4(2150 * 4), '020D00': '420D00' + h2(62), '020500': '420500' + h2(88 + 40), '020400': '420400' + h2(180), '020B00': '420B00' + h2(160) };
    if (ff[cmd]) return ff[cmd];
    if (cmd === 'ATDPN') return 'A6';
    if (cmd.startsWith('AT')) return 'OK';
    if (cmd === '03') return this.dtcs.length ? '43' + h2(this.dtcs.length) + this.dtcs.join('') : '4300';
    if (cmd === '07') return this.pending.length ? '47' + h2(this.pending.length) + this.pending.join('') : '4700';
    if (cmd === '0902') return canMultiFrame([0x49, 0x02, 0x01, ...ascii('93XSMULADK0123456')]);
    if (cmd === '0904') return canMultiFrame([0x49, 0x04, 0x01, ...ascii('SIM1234567890ABC')]);
    if (cmd === '090A') return canMultiFrame([0x49, 0x0a, 0x01, ...ascii('ECM-EngineControl'), 0, 0, 0]);
    if (cmd === '0101') return '4101' + h2(this.dtcs.length ? 0x80 | this.dtcs.length : 0) + '0FEB40';
    if (cmd === '011C') return '411C06';
    if (cmd === '0151') return '415104';
    if (cmd === '0121') return '41210' + '0F3';
    if (cmd === '0131') return '41310' + '4B2';
    if (cmd === '04') {
      this.dtcs = [];
      this.pending = [];
      return '44';
    }
    if (/^01(00|20|40|60|80|A0)$/.test(cmd)) return '41' + cmd.slice(2) + supportMask(cmd.slice(2));
    if (cmd.startsWith('01') && EXTRA[cmd.slice(2)]) return '41' + cmd.slice(2) + EXTRA[cmd.slice(2)];
    const pid = cmd.slice(2);
    const p = PIDS.find((x) => x.pid === pid);
    if (cmd.startsWith('01') && p) {
      const t = (performance.now() - this.t0) / 1000;
      const st = this.track ? this.track.state() : carState(t);
      return '41' + pid + ENC[pid](st[p.key]);
    }
    return 'NO DATA';
  }
  disconnect() {
    this.connected = false;
    this.ondisconnect?.();
  }
}

export class SimBattery {
  constructor() {
    this.connected = false;
    this.name = 'Simulador BM200';
  }
  async connect() {
    this.connected = true;
    const t0 = performance.now();
    this.timer = setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      // Primeiros 8 s parado; depois motor ligado carregando.
      const v = t < 8 ? 12.55 - t * 0.01 : 14.12 + 0.06 * Math.sin(t / 4);
      this.onreading?.({ model: 'BM2 (simulado)', voltage: Math.round(v * 100) / 100 });
    }, 1000);
  }
  disconnect() {
    clearInterval(this.timer);
    this.connected = false;
    this.ondisconnect?.();
  }
}
