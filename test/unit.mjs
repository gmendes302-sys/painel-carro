import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PIDS, decodePid, parseSupported, parseDtcs, dtcFromHex, parseMode09 } from '../obd.js';
import { decodeVin } from '../vehicle.js';
import { PerfSession } from '../perf.js';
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
console.log('Todos os testes passaram');
