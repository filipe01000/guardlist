import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkRoutes } from '../src/utils/bulkRoutes.ts';
import { networkCsv } from '../src/utils/networkCsv.ts';

test('50 mil IPs usam só uma tabela por família, inclusive na exportação', async () => {
  const inputs = Array.from({length:50000}, (_, i) => '8.8.' + (i >> 8) + '.' + (i & 255));
  inputs[0] = '2001:4860:4860::8888';
  const requests: number[] = [];
  const rows = await bulkRoutes(inputs, async family => {
    requests.push(family);
    return family === 4 ? '15169\t8.8.8.0/24\t350\n3356\t8.0.0.0/12\t15\n15170\t8.8.8.0/24\t1' : '15169\t2001:4860::/32\t100';
  });
  assert.deepEqual(requests, [4,6]);
  assert.equal(rows[0].cidr,'2001:4860::/32');
  assert.equal(rows[1].cidr,'8.0.0.0/12');
  assert.deepEqual(rows[inputs.indexOf('8.8.8.8')].origins, ['AS15169','AS15170']);
  assert.equal(rows.at(-1)?.ip,inputs.at(-1));
  assert.equal(networkCsv(rows).trim().split('\r\n').length,50001);
});

test('Privados, CIDRs informados e erros não precisam baixar rotas', async () => {
  const rows = await bulkRoutes(['10.0.0.1','teste','192.168.1.5/24'],async () => assert.fail());
  assert.ok(rows[0].message);
  assert.equal(rows[1].message,'Entrada inválida');
  assert.equal(rows[2].cidr,'192.168.1.0/24');
});

test('Rota padrão nunca é sugerida, nem há fallback para reputação', async () => {
  const rows = await bulkRoutes(['1.1.1.1'], async () => '17\t0.0.0.0/0\t8\n18\t8.8.8.0/24\t1');
  assert.ok(rows[0].message);
  await assert.rejects(bulkRoutes(['8.8.8.8'], async () => { throw Error('offline'); }), /offline/);
});
