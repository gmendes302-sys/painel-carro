import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PIDS, decodePid, parseSupported, parseDtcs, dtcFromHex, parseMode09 } from '../obd.js';
import { decodeVin } from '../vehicle.js';
import { PerfSession } from '../perf.js';
import { parseEcus, decodeReadiness, parseMode06 } from '../survey.js';
import { TripRecorder } from '../trips.js';
import { itemStatus, markDone, importPlan } from '../maint.js';
import { buildMonthlyReport } from '../report.js';
import { decodePacket, aesEncryptNoPad } from '../bm2.js';

const P = (k) => PIDS.find((p) => p.key === k);
assert.equal(decodePid('410C1AF8\r\r', P('rpm')), 1726);
assert.equal(decodePid('41 0D 3C', P('speed')), 60);
assert.equal(decodePid('SEARCHING...\r41057B', P('coolant')), 83);
assert.equal(decodePid('NO DATA', P('rpm')), null);
assert.equal(decodePid('41422E7C', P('ecuVolt')), 11.9);
assert.deepEqual([...parseSupported('4100BE1FA813', '00')].slice(0, 5), ['01', '03', '04', '05', '06']);
assert.equal(dtcFromHex('0133'), 'P0133');
assert.equal(dtcFromHex('C123'), 'U0123');
assert.deepEqual(parseDtcs('43020133 0302', true), ['P0133', 'P0302']);
assert.deepEqual(parseDtcs('4301330302 0000', false), ['P0133', 'P0302']);
assert.deepEqual(parseDtcs('00E\r0:430401330302\r1:01040105000000', true), ['P0133', 'P0302', 'P0104', 'P0105']);
assert.deepEqual(parseDtcs('4300', true), []);

// BM2: cifra um pacote conhecido com Node e decifra com a implementação do app
const key = Buffer.from([108, 101, 97, 103, 101, 110, 100, 255, 254, 49, 56, 56, 50, 52, 54, 54]);
const plain = Buffer.from('f54e2000000000000000000000000000', 'hex'); // 0x4e2 = 1250 -> 12,50 V
const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16)).setAutoPadding(false);
const enc = Buffer.concat([c.update(plain), c.final()]);
const r = await decodePacket(new Uint8Array(enc));
assert.equal(r.model, 'BM2');
assert.equal(r.voltage, 12.5);
// também confere a função de cifra do app
const enc2 = await aesEncryptNoPad(new Uint8Array(key), new Uint8Array(plain));
assert.equal(Buffer.from(enc2).toString('hex'), enc.toString('hex'));

// Modo 07 (pendentes) e modo 09 (VIN)
assert.deepEqual(parseDtcs('47010401', true, '47'), ['P0401']);
const vinCan = '014\r0:4902013933 58\r1:534D554C41444B\r2:30313233343536';
assert.equal(parseMode09(vinCan, '02'), '93XSMULADK0123456');
const vinOld = '490201000000 39\r4902023358534D\r490203554C4144\r4902044B303132\r49020533343536';
assert.equal(parseMode09(vinOld, '02').replace(/\s/g, ''), '93XSMULADK0123456');
assert.equal(parseMode09('NO DATA', '02'), null);
assert.deepEqual(decodeVin('93XSMULADK0123456'), { maker: 'Mitsubishi (Brasil)', year: 2019 });
assert.deepEqual(decodeVin('9BWZZZ377ST004251'), { maker: 'Volkswagen (Brasil)', year: 2025 });

// Cronômetro: aceleração constante de 10 km/h por segundo, amostras a cada 0,2 s
{
  const ps = new PerfSession({ mass: 2000 });
  let out;
  ps.onrun = (r) => (out = r);
  for (let t = 0; t <= 1; t += 0.2) ps.addSpeed(t, 0);
  for (let t = 1.2; t < 20 && !out; t += 0.2) {
    ps.setValue('rpm', 2000);
    ps.addSpeed(t, Math.min(130, Math.floor((t - 1) * 10 * 1e6) / 1e6));
  }
  assert.ok(out, 'medição deveria terminar');
  assert.ok(Math.abs(out.results['0-100'] - 9.95) < 0.15, `0-100 = ${out.results['0-100']}`);
  assert.ok(Math.abs(out.results['60-100'] - 4) < 0.15);
  assert.ok(Math.abs(out.results['80-120'] - 4) < 0.15);
  // potência: 2000 kg a 2,78 m/s² perto de 130 km/h ≈ 320 cv (aceleração + rolagem + ar)
  assert.ok(out.peaks.cvEst.value > 260 && out.peaks.cvEst.value < 335, `cv = ${out.peaks.cvEst.value}`);
}
// Tirar o pé no meio cancela o trecho
{
  const ps = new PerfSession();
  let out = null;
  ps.onrun = (r) => (out = r);
  const seq = [0, 0, 10, 20, 30, 40, 50, 55, 48, 40, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
  seq.forEach((v, i) => ps.addSpeed(i * 0.5, v));
  assert.equal(out, null);
}

// Levantamento: centrais, monitores e testes internos
assert.deepEqual(parseEcus('7E8064100BE3FA813\r7E90641009818A001').map((e) => e.name), ['Motor', 'Câmbio']);
assert.deepEqual(parseEcus('18DAF1100641008000000').map((e) => e.id), ['18DAF110']);
const rd = decodeReadiness([0x82, 0x0f, 0xeb, 0x40]);
assert.equal(rd.diesel, true);
assert.equal(rd.dtcCount, 2);
assert.equal(rd.monitors.find((m) => m.name.includes('DPF')).complete, false);
assert.equal(rd.monitors.find((m) => m.name === 'EGR/VVT').complete, true);
const m06 = parseMode06('013\r0:46B0820B0300\r1:00000350000000', 'B0');
assert.equal(m06.length, 1);
assert.equal(m06[0].pass, true);
assert.ok(m06[0].margin > 9 && m06[0].margin < 10, `margem ${m06[0].margin}`);
const mis = parseMode06('00A\r0:46A20B240002\r1:00000040000000', 'A2');
assert.ok(mis[0].margin > 95, 'falha de combustão baixa é boa (só limite máximo)');

// Viagens: 10 min a 60 km/h, aquecendo de 30 para 90 °C, depois motor desligado
{
  let saved = null;
  const tr = new TripRecorder((t) => (saved = t));
  let now = 1000;
  for (let i = 0; i < 600; i++, now++) {
    tr.tick({ rpm: 1800, speed: 60, coolant: Math.min(90, 30 + i / 5), ecuVolt: 14.1, throttle: i === 300 ? 95 : 20, map: 230, baro: 100 }, {}, now);
  }
  for (let i = 0; i < 100; i++, now++) tr.tick({ rpm: 0, speed: 0 }, {}, now);
  assert.ok(saved, 'viagem deveria ser salva');
  assert.equal(saved.km, 10);
  assert.equal(saved.warmupMin, 4.2); // 30 -> 80 °C em 250 s
  assert.equal(saved.maxBoostFull, 1.3);
  assert.equal(saved.avgVolt, 14.1);
}
{
  let saved = null;
  const tr = new TripRecorder((t) => (saved = t));
  for (let i = 0; i < 30; i++) tr.tick({ rpm: 900, speed: 0 }, {}, i);
  tr.end();
  assert.equal(saved, null, 'viagem curta não é salva');
}

// Manutenção: situação por km e por tempo
{
  const now = new Date('2026-12-22T12:00:00Z').getTime();
  const oil = { id: 'a', name: 'Óleo', km: 10000, months: 12, lastKm: 150000, lastDate: '2026-06-01' };
  assert.equal(itemStatus(oil, 155000, now).level, 'ok');
  assert.equal(itemStatus(oil, 159200, now).level, 'soon');
  assert.equal(itemStatus(oil, 160100, now).level, 'due');
  assert.equal(itemStatus({ ...oil, lastDate: '2025-12-01' }, 151000, now).level, 'due'); // venceu pelo tempo
  assert.equal(itemStatus({ ...oil, lastKm: null, lastDate: null }, 151000, now).level, 'unknown');
  const plan = { source: 'sugestão', items: [oil], log: [] };
  markDone(plan, 'a', 161000, new Date('2026-12-22'));
  assert.equal(oil.lastKm, 161000);
  assert.equal(plan.log.length, 1);
  // importação: pega o JSON do fim da resposta e mantém o histórico do item com o mesmo nome
  const resp = 'Segundo o manual...\n```json\n[{"nome":"óleo","km":12000,"meses":12,"obs":"5W30"},{"nome":"Fluido de freio","km":null,"meses":24}]\n```';
  const np = importPlan(plan, resp);
  assert.equal(np.source, 'Claude');
  assert.equal(np.items.length, 2);
  assert.equal(np.items[0].km, 12000);
  assert.equal(np.items[0].lastKm, 161000);
  assert.throws(() => importPlan(plan, 'sem lista aqui'));
  // relatório
  const rep = buildMonthlyReport({ car: 'Picape teste', km: 161500, kmSource: 'digitado', trips: [
    { start: new Date(now - 2 * 86400000).toISOString(), km: 3, minutes: 10, idlePct: 30, avgSpeed: 25, maxBoostFull: 1.2 },
    { start: new Date(now - 5 * 86400000).toISOString(), km: 40, minutes: 45, idlePct: 10, avgSpeed: 60, maxBoostFull: 1.3 },
  ], runs: [], survey: null, dtcLog: [{ date: new Date(now - 86400000).toISOString(), stored: ['P0401'], pending: [] }], plan: np, now });
  assert.ok(rep.includes('2 viagens, 43 km'));
  assert.ok(rep.includes('Viagens curtas (menos de 5 km): 1 de 2'));
  assert.ok(rep.includes('P0401'));
  assert.ok(rep.includes('Fluido de freio'));
}
console.log('Todos os testes passaram');
