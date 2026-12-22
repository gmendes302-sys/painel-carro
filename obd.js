// Comunicação com adaptadores OBD2 ELM327 via Bluetooth BLE (Web Bluetooth).

// Serviços BLE usados pelos adaptadores ELM327 mais comuns
// (Vgate iCar Pro BLE, Veepeak BLE, OBDLink CX, clones HM-10 etc.).
export const OBD_SERVICES = [
  0xfff0,
  0xffe0,
  0x18f0,
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
];

// PIDs do modo 01 (dados em tempo real). "fast" = lido a cada ciclo.
export const PIDS = [
  { pid: '0C', key: 'rpm', name: 'Rotação', unit: 'rpm', bytes: 2, fast: true, dec: 0, f: (a, b) => (a * 256 + b) / 4 },
  { pid: '0D', key: 'speed', name: 'Velocidade', unit: 'km/h', bytes: 1, fast: true, dec: 0, f: (a) => a },
  { pid: '11', key: 'throttle', name: 'Acelerador', unit: '%', bytes: 1, fast: true, dec: 0, f: (a) => (a * 100) / 255 },
  { pid: '04', key: 'load', name: 'Carga do motor', unit: '%', bytes: 1, fast: true, dec: 0, f: (a) => (a * 100) / 255 },
  { pid: '05', key: 'coolant', name: 'Temp. do motor', unit: '°C', bytes: 1, dec: 0, f: (a) => a - 40 },
  { pid: '0F', key: 'iat', name: 'Temp. admissão', unit: '°C', bytes: 1, dec: 0, f: (a) => a - 40 },
  { pid: '42', key: 'ecuVolt', name: 'Tensão (ECU)', unit: 'V', bytes: 2, dec: 2, f: (a, b) => (a * 256 + b) / 1000 },
  { pid: '2F', key: 'fuel', name: 'Combustível', unit: '%', bytes: 1, dec: 0, f: (a) => (a * 100) / 255 },
  { pid: '10', key: 'maf', name: 'Fluxo de ar (MAF)', unit: 'g/s', bytes: 2, dec: 1, f: (a, b) => (a * 256 + b) / 100 },
  { pid: '0B', key: 'map', name: 'Pressão coletor', unit: 'kPa', bytes: 1, dec: 0, f: (a) => a },
  { pid: '06', key: 'stft', name: 'Correção curta (B1)', unit: '%', bytes: 1, dec: 1, f: (a) => ((a - 128) * 100) / 128 },
  { pid: '07', key: 'ltft', name: 'Correção longa (B1)', unit: '%', bytes: 1, dec: 1, f: (a) => ((a - 128) * 100) / 128 },
  { pid: '23', key: 'rail', name: 'Pressão do rail', unit: 'bar', bytes: 2, dec: 0, f: (a, b) => ((a * 256 + b) * 10) / 100 },
  { pid: '62', key: 'torquePct', name: 'Torque real', unit: '%', bytes: 1, dec: 0, f: (a) => a - 125 },
  { pid: '61', key: 'demandPct', name: 'Torque pedido', unit: '%', bytes: 1, dec: 0, f: (a) => a - 125 },
  { pid: '33', key: 'baro', name: 'Pressão atmosférica', unit: 'kPa', bytes: 1, dec: 0, gauge: false, f: (a) => a },
  { pid: '63', key: 'refTorque', name: 'Torque de referência', unit: 'Nm', bytes: 2, dec: 0, gauge: false, f: (a, b) => a * 256 + b },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Separa a resposta do ELM em linhas só com hexadecimais (sem espaços).
export function hexLines(resp) {
  return resp
    .toUpperCase()
    .split(/[\r\n]+/)
    .map((l) => l.replace(/\s/g, ''))
    .filter((l) => l.length > 0);
}

// Decodifica uma resposta do modo 01 (ex.: "410C1AF8") para o valor do PID.
export function decodePid(resp, p) {
  for (const line of hexLines(resp)) {
    const prefix = '41' + p.pid;
    if (!line.startsWith(prefix)) continue;
    const data = line.slice(prefix.length);
    if (!/^[0-9A-F]+$/.test(data) || data.length < p.bytes * 2) continue;
    const bytes = [];
    for (let i = 0; i < p.bytes; i++) bytes.push(parseInt(data.substr(i * 2, 2), 16));
    return p.f(...bytes);
  }
  return null;
}

// Lê a máscara de PIDs suportados (resposta a 0100, 0120, 0140...).
export function parseSupported(resp, base, mode = '41') {
  const out = new Set();
  const prefix = mode + base;
  for (const line of hexLines(resp)) {
    if (!line.startsWith(prefix)) continue;
    const data = line.slice(prefix.length, prefix.length + 8);
    if (!/^[0-9A-F]{8}$/.test(data)) continue;
    const mask = parseInt(data, 16) >>> 0;
    const b = parseInt(base, 16);
    for (let i = 0; i < 32; i++) {
      if (mask & (1 << (31 - i))) out.add((b + i + 1).toString(16).toUpperCase().padStart(2, '0'));
    }
  }
  return out;
}

// Converte 2 bytes no formato SAE (ex.: "0133") para "P0133".
export function dtcFromHex(h) {
  const n = parseInt(h, 16);
  const letter = 'PCBU'[(n >> 14) & 3];
  return letter + ((n >> 12) & 3) + (n & 0xfff).toString(16).toUpperCase().padStart(3, '0');
}

// Decodifica a resposta do modo 03 (códigos confirmados) ou 07 (pendentes).
export function parseDtcs(resp, isCan, mode = '43') {
  const lines = hexLines(resp).filter((l) => /^[0-9A-F:]+$/.test(l));
  let data = '';
  const multi = lines.some((l) => /^[0-9A-F]:/.test(l));
  if (multi) {
    // Resposta CAN em vários quadros: "0:430401330302" "1:..."
    data = lines.filter((l) => l.includes(':')).map((l) => l.split(':')[1]).join('');
    const i = data.indexOf(mode);
    data = i >= 0 ? data.slice(i + 4) : '';
  } else {
    for (const l of lines) {
      if (!l.startsWith(mode)) continue;
      data += l.slice(isCan ? 4 : 2); // no CAN vem um byte com a quantidade
    }
  }
  const codes = [];
  for (let i = 0; i + 4 <= data.length; i += 4) {
    const h = data.substr(i, 4);
    if (h !== '0000') codes.push(dtcFromHex(h));
  }
  return [...new Set(codes)];
}

// Lê respostas em texto do modo 09 (VIN = 02, calibração = 04, nome da ECU = 0A).
export function parseMode09(resp, pid) {
  const lines = hexLines(resp);
  const prefix = '49' + pid;
  let data = '';
  if (lines.some((l) => /^[0-9A-F]:/.test(l))) {
    // CAN com vários quadros: "014" "0:490201..." "1:..." "2:..."
    data = lines.filter((l) => /^[0-9A-F]:/.test(l)).map((l) => l.slice(2)).join('');
    const i = data.indexOf(prefix);
    if (i < 0) return null;
    data = data.slice(i + prefix.length + 2); // pula a quantidade de itens
  } else {
    const ls = lines.filter((l) => l.startsWith(prefix));
    if (!ls.length) return null;
    // CAN quadro único (byte de quantidade) ou protocolos antigos (byte de sequência por linha)
    data = ls.map((l) => l.slice(prefix.length + 2)).join('');
  }
  let text = '';
  for (let i = 0; i + 2 <= data.length; i += 2) {
    const c = parseInt(data.substr(i, 2), 16);
    text += c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : ' ';
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text || null;
}

const PROTOCOLS = {
  1: 'SAE J1850 PWM', 2: 'SAE J1850 VPW', 3: 'ISO 9141-2', 4: 'ISO 14230 KWP (lento)', 5: 'ISO 14230 KWP (rápido)',
  6: 'CAN 11 bits 500k', 7: 'CAN 29 bits 500k', 8: 'CAN 11 bits 250k', 9: 'CAN 29 bits 250k', A: 'SAE J1939', B: 'CAN (usuário 1)', C: 'CAN (usuário 2)',
};

export class Elm327 {
  constructor(log = () => {}) {
    this.log = log;
    this.buffer = '';
    this.pending = null;
    this.queue = Promise.resolve();
    this.connected = false;
    this.isCan = true;
    this.ondisconnect = null;
  }

  get name() {
    return this.device?.name || 'Adaptador OBD2';
  }

  async connect() {
    this.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: OBD_SERVICES,
    });
    this.device.addEventListener('gattserverdisconnected', () => {
      this.connected = false;
      this.ondisconnect?.();
    });
    this.log(`Conectando a ${this.name}...`);
    const server = await this.device.gatt.connect();
    const services = await server.getPrimaryServices();
    for (const s of services) {
      const chars = await s.getCharacteristics();
      const tx = chars.find((c) => c.properties.write || c.properties.writeWithoutResponse);
      const rx = chars.find((c) => c.properties.notify || c.properties.indicate);
      if (tx && rx) {
        this.tx = tx;
        this.rx = rx;
        this.log(`Serviço ${s.uuid} (TX ${tx.uuid}, RX ${rx.uuid})`);
        break;
      }
    }
    if (!this.tx) {
      this.device.gatt.disconnect();
      throw new Error('Este dispositivo não parece ser um adaptador OBD2 ELM327 BLE.');
    }
    await this.rx.startNotifications();
    this.rx.addEventListener('characteristicvaluechanged', (e) => this._onData(e.target.value));
    this.connected = true;
    return this.init();
  }

  async init() {
    await this.send('ATZ', 5000).catch(() => {});
    await sleep(500);
    this.buffer = '';
    const id = (await this.send('ATI')).trim();
    for (const c of ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATAT1', 'ATSP0']) await this.send(c);
    // Força a detecção do protocolo do carro
    await this.send('0100', 15000);
    const dp = await this.send('ATDPN');
    const proto = dp.replace(/[^0-9A-F]/gi, '').slice(-1).toUpperCase();
    this.isCan = '6789ABC'.includes(proto);
    this.protocol = PROTOCOLS[proto] || `Protocolo ${proto}`;
    this.log(`ELM: ${id} | protocolo ${proto}${this.isCan ? ' (CAN)' : ''}`);
    return id;
  }

  _onData(dv) {
    this.buffer += new TextDecoder().decode(dv);
    const i = this.buffer.indexOf('>');
    if (i >= 0) {
      const resp = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(i + 1);
      const p = this.pending;
      this.pending = null;
      p?.(resp);
    }
  }

  // Envia um comando e espera o prompt ">" do ELM327. Os comandos ficam em fila.
  send(cmd, timeout = 3000) {
    const run = () =>
      new Promise((resolve, reject) => {
        if (!this.connected) return reject(new Error('Adaptador desconectado'));
        const t = setTimeout(() => {
          this.pending = null;
          reject(new Error(`Sem resposta para ${cmd}`));
        }, timeout);
        this.pending = (r) => {
          clearTimeout(t);
          resolve(r);
        };
        const data = new TextEncoder().encode(cmd + '\r');
        const w = this.tx.properties.writeWithoutResponse
          ? this.tx.writeValueWithoutResponse(data)
          : this.tx.writeValueWithResponse(data);
        w.catch((e) => {
          clearTimeout(t);
          this.pending = null;
          reject(e);
        });
      });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  disconnect() {
    this.connected = false;
    this.device?.gatt?.disconnect();
  }
}
