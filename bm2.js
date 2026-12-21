// Leitura do monitor de bateria Ancel BM200 (família "BM2"/"BM6") via BLE.
// O protocolo foi documentado pela comunidade: o aparelho envia pacotes
// criptografados com AES-128-CBC (IV zerado) e uma chave fixa.

const KEY_BM2 = new Uint8Array([108, 101, 97, 103, 101, 110, 100, 255, 254, 49, 56, 56, 50, 52, 54, 54]);
const KEY_BM6 = new Uint8Array([108, 101, 97, 103, 101, 110, 100, 255, 254, 48, 49, 48, 48, 48, 48, 57]);
const SERVICE = 0xfff0;
const CHAR_NOTIFY = 0xfff4;
const CHAR_WRITE = 0xfff3;
const BM6_REQUEST = 'd1550700000000000000000000000000';

const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));

async function importKey(raw) {
  return crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['encrypt', 'decrypt']);
}

// AES-CBC sem padding usando a Web Crypto (que só aceita PKCS#7):
// acrescenta um bloco extra que decifra para um padding válido.
export async function aesDecryptNoPad(rawKey, data) {
  const key = await importKey(rawKey);
  const last = data.slice(data.length - 16);
  const pad = new Uint8Array(16).fill(16);
  const extra = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: last }, key, pad)).slice(0, 16);
  const full = new Uint8Array(data.length + 16);
  full.set(data);
  full.set(extra, data.length);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, full));
}

export async function aesEncryptNoPad(rawKey, data) {
  const key = await importKey(rawKey);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, data));
  return out.slice(0, data.length);
}

// Tenta interpretar um pacote. Devolve { voltage, ... } ou null.
export async function decodePacket(raw) {
  const len = raw.length - (raw.length % 16);
  if (len < 16) return null;
  const data = raw.slice(0, len);

  const p2 = hex(await aesDecryptNoPad(KEY_BM2, data));
  if (p2.startsWith('f5')) {
    return { model: 'BM2', voltage: parseInt(p2.substr(2, 3), 16) / 100, raw: p2 };
  }
  const p6 = hex(await aesDecryptNoPad(KEY_BM6, data));
  if (p6.startsWith('d15507')) {
    const neg = p6.substr(6, 2) === '01';
    const temp = parseInt(p6.substr(8, 2), 16) * (neg ? -1 : 1);
    return {
      model: 'BM6',
      voltage: parseInt(p6.substr(15, 3), 16) / 100,
      soc: parseInt(p6.substr(12, 2), 16),
      temp,
      raw: p6,
    };
  }
  return { model: null, raw: hex(data), bm2: p2, bm6: p6 };
}

export class BatteryMonitor {
  constructor(log = () => {}) {
    this.log = log;
    this.connected = false;
    this.onreading = null;
    this.ondisconnect = null;
    this.timer = null;
  }

  get name() {
    return this.device?.name || 'Monitor de bateria';
  }

  async connect() {
    this.device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [SERVICE],
    });
    this.device.addEventListener('gattserverdisconnected', () => {
      this.connected = false;
      clearInterval(this.timer);
      this.ondisconnect?.();
    });
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    const notify = await service.getCharacteristic(CHAR_NOTIFY);
    this.write = await service.getCharacteristic(CHAR_WRITE).catch(() => null);
    let decoded = false;
    let unknownLogged = 0;
    notify.addEventListener('characteristicvaluechanged', async (e) => {
      const v = e.target.value;
      const r = await decodePacket(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      if (r?.model) {
        decoded = true;
        this.onreading?.(r);
      } else if (r && unknownLogged++ < 3) {
        this.log(`Pacote da bateria não reconhecido: ${r.raw}`);
      }
    });
    await notify.startNotifications();
    this.connected = true;
    this.log(`Bateria conectada: ${this.name}`);

    // Modelos tipo BM6 só respondem quando recebem um pedido.
    setTimeout(() => {
      if (decoded || !this.write || !this.connected) return;
      this.log('Sem dados automáticos; tentando protocolo BM6.');
      const ask = async () => {
        try {
          await this.write.writeValue(await aesEncryptNoPad(KEY_BM6, fromHex(BM6_REQUEST)));
        } catch (e) {
          this.log(`Erro ao pedir leitura: ${e.message}`);
        }
      };
      ask();
      this.timer = setInterval(ask, 2000);
    }, 4000);
  }

  disconnect() {
    clearInterval(this.timer);
    this.connected = false;
    this.device?.gatt?.disconnect();
  }
}
