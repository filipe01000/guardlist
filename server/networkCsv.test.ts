import test from 'node:test';
import assert from 'node:assert/strict';
import { networkCsv } from '../src/utils/networkCsv.ts';
import { parseCsv } from '../src/utils/csv.ts';

test('CSV de blocos mantém uma linha por IP e todas as páginas', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    ip: '8.8.' + i + '.1', cidr: '8.8.' + i + '.0/24', origins: ['AS15169 · Empresa; "A"'],
  }));
  const csv = networkCsv(rows, { '8.8.0.0/24': 0 });
  assert.ok(csv.startsWith('\uFEFF'));
  const data = parseCsv(csv.slice(1));
  assert.equal(data.length, 101);
  assert.ok(data.every(row => row.length === 13));
  assert.deepEqual(data[1], ['8.8.0.1','8.8.0.0/24','/24','255.255.255.0','8.8.0.0','8.8.0.255',
    '256','254','AS15169','Empresa; "A"','0','Consultado','Prefixo BGP']);
  assert.equal(data[100][0], '8.8.99.1');
  assert.equal(data[100][10], '');
  assert.equal(data[100][11], 'Não consultado');
});

test('CSV distingue falhas, IPv6 e dois IPs do mesmo anúncio', () => {
  const data = parseCsv(networkCsv([
    { ip:'8.8.8.8', cidr:'8.8.8.0/24' }, { ip:'8.8.8.9', cidr:'8.8.8.0/24' },
    { ip:'=2+2', message:'Entrada inválida' }, { ip:'2001:db8::/64', cidr:'2001:db8::/64' },
    { ip:'10.0.0.1', message:'Privado' },
  ], { '8.8.8.0/24': 7 }).slice(1));
  assert.equal(data[1][10], '7');
  assert.equal(data[2][10], '7');
  assert.equal(data[3][0], "'=2+2");
  assert.equal(data[3][12], 'Entrada inválida');
  assert.equal(data[4][6], '18446744073709551616');
  assert.equal(data[4][7], '');
  assert.equal(data[5][12], 'Privado');
});
