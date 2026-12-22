// Informações do veículo: leitura pelo OBD2 (modos 01 e 09), decodificação do VIN
// e dados digitados pelo usuário (modelo, motor, placa), que o OBD2 não informa.
import { parseMode09 } from './obd.js';

// Primeiros caracteres do VIN (WMI) -> fabricante. Lista dos mais comuns no Brasil.
const WMI = {
  '9BW': 'Volkswagen (Brasil)', '9BG': 'Chevrolet (Brasil)', '9BD': 'Fiat (Brasil)', '9BF': 'Ford (Brasil)',
  '93H': 'Honda (Brasil)', '9BR': 'Toyota (Brasil)', '93Y': 'Renault (Brasil)', '93X': 'Mitsubishi (Brasil)',
  '9BH': 'Hyundai (Brasil)', '9BM': 'Mercedes-Benz (Brasil)', '936': 'Peugeot (Brasil)', '935': 'Citroën (Brasil)',
  '94D': 'Nissan (Brasil)', '93U': 'Audi (Brasil)', '988': 'Stellantis Goiana (Jeep, RAM, Fiat Toro)', '98M': 'BMW (Brasil)',
  '8AJ': 'Toyota (Argentina)', '8AP': 'Fiat (Argentina)', '8AF': 'Ford (Argentina)', '8AD': 'Peugeot (Argentina)',
  '8AW': 'Volkswagen (Argentina)', '8AG': 'Chevrolet (Argentina)', '8A1': 'Renault (Argentina)', '8AC': 'Mercedes-Benz (Argentina)',
  JMB: 'Mitsubishi (Japão)', JMY: 'Mitsubishi (Japão)', JA3: 'Mitsubishi (Japão)', JA4: 'Mitsubishi (Japão)',
  JTD: 'Toyota (Japão)', JTE: 'Toyota (Japão)', JTM: 'Toyota (Japão)', JHM: 'Honda (Japão)', JN1: 'Nissan (Japão)',
  KMH: 'Hyundai (Coreia)', KNA: 'Kia (Coreia)', KND: 'Kia (Coreia)', WVW: 'Volkswagen (Alemanha)', WV1: 'Volkswagen Comerciais (Alemanha)',
  WBA: 'BMW (Alemanha)', WDB: 'Mercedes-Benz (Alemanha)', WDD: 'Mercedes-Benz (Alemanha)', WAU: 'Audi (Alemanha)',
  VF1: 'Renault (França)', VF3: 'Peugeot (França)', VF7: 'Citroën (França)', ZFA: 'Fiat (Itália)', SAL: 'Land Rover (Reino Unido)',
};

const YEAR_CODES = 'ABCDEFGHJKLMNPRSTVWXY123456789';

export function decodeVin(vin) {
  if (!vin || vin.length !== 17) return null;
  const maker = WMI[vin.slice(0, 3)] || WMI[vin.slice(0, 2)] || null;
  const i = YEAR_CODES.indexOf(vin[9]);
  let year = null;
  if (i >= 0) {
    const recent = 2010 + i;
    year = recent <= new Date().getFullYear() + 1 ? recent : 1980 + i;
  }
  return { maker, year };
}

const FUEL = [
  null, 'Gasolina', 'Metanol', 'Etanol', 'Diesel', 'GLP', 'GNV', 'Propano', 'Elétrico',
  'Bicombustível (gasolina)', 'Bicombustível (metanol)', 'Bicombustível (etanol)', 'Bicombustível (GLP)',
  'Bicombustível (GNV)', 'Bicombustível (propano)', 'Bicombustível (elétrico)', 'Bicombustível (elétrico/combustão)',
  'Híbrido (gasolina)', 'Híbrido (etanol)', 'Híbrido (diesel)', 'Híbrido (elétrico)', 'Híbrido (misto)',
  'Híbrido (regenerativo)', 'Bicombustível (diesel)',
];

const OBD_STD = {
  1: 'OBD-II (EUA/CARB)', 2: 'OBD (EPA)', 3: 'OBD + OBD-II', 4: 'OBD-I', 5: 'Sem OBD', 6: 'EOBD (Europa)',
  7: 'EOBD + OBD-II', 8: 'EOBD + OBD', 9: 'EOBD + OBD + OBD-II', 10: 'JOBD (Japão)', 11: 'JOBD + OBD-II',
  12: 'JOBD + EOBD', 13: 'JOBD + EOBD + OBD-II',
};

// Lê um PID do modo 01 e devolve os bytes de dados (ou null).
async function mode01Bytes(obd, pid, n) {
  try {
    const r = await obd.send('01' + pid, 4000);
    for (const l of r.toUpperCase().split(/[\r\n]+/).map((x) => x.replace(/\s/g, ''))) {
      if (!l.startsWith('41' + pid)) continue;
      const d = l.slice(4);
      if (d.length < n * 2) continue;
      return Array.from({ length: n }, (_, k) => parseInt(d.substr(k * 2, 2), 16));
    }
  } catch {}
  return null;
}

async function mode09(obd, pid) {
  try {
    return parseMode09(await obd.send('09' + pid, 6000), pid);
  } catch {
    return null;
  }
}

// Lê tudo o que o carro informa sobre si mesmo. Cada item pode faltar: nem todo carro responde a tudo.
export async function readVehicleInfo(obd, supported) {
  const has = (pid) => !supported || supported.has(pid);
  const info = {};

  let vin = await mode09(obd, '02');
  if (vin) {
    vin = vin.replace(/[^A-HJ-NPR-Z0-9]/gi, '').toUpperCase();
    if (vin.length > 17) vin = vin.slice(-17);
    if (vin.length === 17) info.vin = vin;
  }
  info.calibration = await mode09(obd, '04');
  info.ecuName = await mode09(obd, '0A');

  const st = await mode01Bytes(obd, '01', 1);
  if (st) {
    info.mil = !!(st[0] & 0x80);
    info.dtcCount = st[0] & 0x7f;
  }
  if (has('1C')) {
    const b = await mode01Bytes(obd, '1C', 1);
    if (b) info.obdStandard = OBD_STD[b[0]] || `código ${b[0]}`;
  }
  if (has('51')) {
    const b = await mode01Bytes(obd, '51', 1);
    if (b && FUEL[b[0]]) info.fuelType = FUEL[b[0]];
  }
  if (has('21')) {
    const b = await mode01Bytes(obd, '21', 2);
    if (b) info.kmWithMil = b[0] * 256 + b[1];
  }
  if (has('31')) {
    const b = await mode01Bytes(obd, '31', 2);
    if (b) info.kmSinceClear = b[0] * 256 + b[1];
  }
  // Hodômetro (PID A6, carros recentes). Fica fora da faixa de PIDs detectada no início, então pergunta direto.
  const odo = await mode01Bytes(obd, 'A6', 4);
  if (odo) {
    const km = (((odo[0] << 24) >>> 0) + (odo[1] << 16) + (odo[2] << 8) + odo[3]) / 10;
    if (km > 0 && km < 2e6) info.odometer = Math.round(km);
  }
  for (const k of Object.keys(info)) if (info[k] == null) delete info[k];
  return info;
}

// Dados que o dono digita (o OBD2 não informa modelo, motor nem placa).
const KEY = 'painel-carro:veiculo';
export const MANUAL_FIELDS = [
  { key: 'modelo', label: 'Modelo', placeholder: 'Ex.: Pajero Full 3.2 DI-D' },
  { key: 'ano', label: 'Ano/modelo', placeholder: 'Ex.: 2015/2016' },
  { key: 'motor', label: 'Motor', placeholder: 'Ex.: 4M41 3.2 diesel' },
  { key: 'vin', label: 'Chassi (VIN) — só se o carro não informar', placeholder: '17 caracteres, como no documento' },
  { key: 'numMotor', label: 'Nº do motor', placeholder: 'Gravado no bloco / documento' },
  { key: 'placa', label: 'Placa', placeholder: 'Ex.: ABC1D23' },
  { key: 'km', label: 'Quilometragem', placeholder: 'Ex.: 182000' },
];

export function loadManual() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    return {};
  }
}

export function saveManual(data) {
  localStorage.setItem(KEY, JSON.stringify(data));
}
