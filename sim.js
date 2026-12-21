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
  };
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
};

function supportMask(base) {
  const b = parseInt(base, 16);
  let mask = 0;
  for (const pid of [...PIDS.map((p) => p.pid), '01', '1C', '21', '31', '51']) {
    const n = parseInt(pid, 16);
    if (n > b && n <= b + 32) mask |= 1 << (31 - (n - b - 1));
  }
  if (b + 32 < 0x60) mask |= 1; // indica que existe a próxima faixa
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
    if (cmd === 'ATDPN') return 'A6';
    if (cmd.startsWith('AT')) return 'OK';
    if (cmd === '03') return this.dtcs.length ? '43' + h2(this.dtcs.length) + this.dtcs.join('') : '4300';
    if (cmd === '07') return this.pending.length ? '47' + h2(this.pending.length) + this.pending.join('') : '4700';
    if (cmd === '0902') return canMultiFrame([0x49, 0x02, 0x01, ...ascii('93XSMULADK0123456')]);
    if (cmd === '0904') return canMultiFrame([0x49, 0x04, 0x01, ...ascii('SIM1234567890ABC')]);
    if (cmd === '090A') return canMultiFrame([0x49, 0x0a, 0x01, ...ascii('ECM-EngineControl'), 0, 0, 0]);
    if (cmd === '0101') return '4101' + h2(this.dtcs.length ? 0x80 | this.dtcs.length : 0) + '076500';
    if (cmd === '011C') return '411C06';
    if (cmd === '0151') return '415104';
    if (cmd === '0121') return '41210' + '0F3';
    if (cmd === '0131') return '41310' + '4B2';
    if (cmd === '04') {
      this.dtcs = [];
      this.pending = [];
      return '44';
    }
    if (/^01(00|20|40)$/.test(cmd)) return '41' + cmd.slice(2) + supportMask(cmd.slice(2));
    const pid = cmd.slice(2);
    const p = PIDS.find((x) => x.pid === pid);
    if (cmd.startsWith('01') && p) {
      const t = (performance.now() - this.t0) / 1000;
      return '41' + pid + ENC[pid](carState(t)[p.key]);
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
