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
  for (const p of PIDS) {
    const n = parseInt(p.pid, 16);
    if (n > b && n <= b + 32) mask |= 1 << (31 - (n - b - 1));
  }
  if (b + 32 < 0x60) mask |= 1; // indica que existe a próxima faixa
  return (mask >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export class SimElm {
  constructor() {
    this.t0 = performance.now();
    this.connected = true;
    this.isCan = true;
    this.name = 'Simulador ELM327';
    this.dtcs = ['0133', '0302'];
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
    if (cmd === '04') {
      this.dtcs = [];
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
