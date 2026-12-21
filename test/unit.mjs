import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { PIDS, decodePid, parseSupported, parseDtcs, dtcFromHex, parseMode09 } from '../obd.js';
import { decodeVin } from '../vehicle.js';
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
console.log('Todos os testes passaram');
