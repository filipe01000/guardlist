import test from 'node:test';
import assert from 'node:assert/strict';
import { addCountries, addProviders, tally } from '../src/utils/ipOrigin.ts';
import { networkCsv } from '../src/utils/networkCsv.ts';
import { parseCsv } from '../src/utils/csv.ts';
import type { RouteInfo } from '../src/utils/networkInfo.ts';
import { countryUrls } from './risSnapshot.ts';

const sample = (): RouteInfo[] => [
  { ip: '8.8.8.8', cidr: '8.8.8.0/24', origins: ['AS15169'] },
  { ip: '2001:4860:4860::8888', cidr: '2001:4860::/32', origins: ['AS15169', 'AS999999'] },
  { ip: '200.160.2.3', message: 'Sem anúncio BGP confirmado' },
  { ip: '10.0.0.1', message: 'Privado ou reservado' },
  { ip: '8.8.8.0/24', cidr: '8.8.8.0/24' },
  { ip: 'teste', message: 'Entrada inválida' },
];
const countries = '8.8.8.0,8.8.8.255,US\n10.0.0.0,10.255.255.255,US\n200.160.0.0,200.160.15.255,BR\r\n2001:4860::,2001:4860:ffff:ffff:ffff:ffff:ffff:ffff,US\n';

test('país por IP em IPv4 e IPv6, sem inventar para privado, rede ou inválido', () => {
  const rows = sample();
  addCountries(rows, countries);
  assert.deepEqual(rows.map(r => r.country), ['US', 'US', 'BR', undefined, undefined, undefined]);
  assert.deepEqual(tally(rows, r => r.country ? [r.country] : []), [['US', 2], ['BR', 1]]);
  assert.throws(() => addCountries(rows, '<html>'));
});

test('provedor pelo ASN, com vírgula no nome, e país no CSV', () => {
  const rows = sample();
  addCountries(rows, countries);
  addProviders(rows, '15169 GOOGLE - Google, Inc., US\n1 LVLT-1, US\n');
  assert.deepEqual(rows[1].origins, ['AS15169 · GOOGLE - Google, Inc.', 'AS999999']);
  assert.throws(() => addProviders(rows, '<html>'));
  const csv = parseCsv(networkCsv(rows).slice(1));
  assert.equal(csv[0][13], 'País');
  assert.deepEqual([csv[1][8], csv[1][9], csv[1][13]], ['AS15169', 'GOOGLE - Google, Inc.', 'Estados Unidos']);
  assert.equal(csv[3][13], 'Brasil');
});

test('arquivo de países: mês atual e, na falta, o anterior', () => {
  assert.deepEqual(countryUrls(new Date('2027-01-01T00:00:00Z')).map(u => u.slice(-14)), ['2027-01.csv.gz', '2026-12.csv.gz']);
});
