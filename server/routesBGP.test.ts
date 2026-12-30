import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeFor } from './routesBGP.ts';
import { describeBlock, splitList } from '../src/utils/networkInfo.ts';

test('IPv4: faixa canônica, máscara e extremos', () => {
  assert.deepEqual(describeBlock('192.0.2.50/24'), { cidr:'192.0.2.0/24', first:'192.0.2.0', last:'192.0.2.255', mask:'255.255.255.0', prefix:24, hosts:254n, count:256n });
  assert.equal(describeBlock('1.1.1.1/31')?.hosts, 2n);
  assert.equal(describeBlock('1.1.1.1/32')?.hosts, 1n);
  assert.equal(describeBlock('0.0.0.0/0')?.count, 4294967296n);
  assert.equal(describeBlock('1.1.1.1/33'), null);
});
test('IPv6 exato e lista sem repetições', () => {
  const net = describeBlock('2001:db8::1/64')!;
  assert.equal(net.count, 2n ** 64n);
  assert.equal(net.last, '2001:db8::ffff:ffff:ffff:ffff');
  assert.equal(net.cidr, '2001:db8::/64');
  assert.deepEqual(splitList('8.8.8.8, 1.1.1.1;\n8.8.8.8'), ['8.8.8.8','1.1.1.1']);
});
test('Não consulta endereços internos nem inválidos', async () => {
  let calls = 0;
  for (const ip of ['10.2.3.4','192.168.0.1','fd00::1','::ffff:10.0.0.1','::1','fe80::2','192.0.2.2','abc','8.8.8.8/24']) {
    assert.ok((await routeFor(ip, async () => { calls++; return {}; })).message);
  }
  assert.equal(calls,0);
});
test('Consulta origem, rejeita prefixo divergente e mantém falhas isoladas', async () => {
  const found = await routeFor('8.8.8.8',async api => api === 'network-info' ? {prefix:'8.8.8.0/24',asns:['15169']} : {holder:'Google'});
  assert.deepEqual(found.origins,['AS15169 · Google']);
  assert.equal(found.cidr,'8.8.8.0/24');
  assert.equal((await routeFor('8.8.8.8',async()=>({prefix:'1.1.1.0/24'}))).cidr,undefined);
  assert.ok((await routeFor('8.8.8.8',async()=>{throw Error()})).message);
});
