import assert from 'node:assert/strict';
import test from 'node:test';
import { indicatorGroups, groupedCopy } from '../src/utils/indicatorGroups.ts';
import { generateNanoFormattedTxt } from '../src/utils/exporter.ts';
import { organizeIndicators, extractValidIndicatorsFromText } from '../src/utils/importer.ts';
import { classifyIndicator } from '../src/utils/validator.ts';

const sorted = ['9.9.9.9', '2.0.0.0/24', '10.0.0.0/24', '1.0.0.0/25', '1.1.1.2/32', '1.1.1.10/32',
  '2001:db8:3::2', '2001:db8:3::10', '2001:db8:2::/64', '2001:db8:1::2/128', '2001:db8:1::10/128', 'example.org'];
const input = [...sorted].reverse();

test('Agrupa primeiro por família e prefixo, depois por valor numérico', () => {
  const groups = indicatorGroups(input);
  assert.deepEqual(groups.flatMap(g => g.values),sorted);
  assert.deepEqual(groups.map(g => g.prefix), [null,24,25,32,null,64,128,null]);
  assert.equal(groupedCopy(input).split('\n\n').length, groups.length);
  assert.deepEqual(indicatorGroups(['::/0','0.0.0.0/0','1.1.1.1','::1']).map(g=>g.label),
    ['IPv4 individuais','IPv4 /0','IPv6 individuais','IPv6 /0']);
});

test('NANO preserva a notação, exclui inativos e mantém o agrupamento ao reimportar', () => {
  const entries = [...input,'10.0.0.9/32','8.8.8.8'].map((indicator, i) => ({
    id:String(i), clientId:'c', indicator, addedDate:'2026-12-30', type:classifyIndicator(indicator).type,
    status: indicator === '8.8.8.8' ? 'removed' as const : 'active' as const,
  }));
  const text = generateNanoFormattedTxt(entries, false);
  assert.deepEqual(extractValidIndicatorsFromText(text), sorted);
  assert.match(text,/=== IPv4 \/32 ===/);
  assert.match(text,/=== IPv6 individuais ===/);
  assert.match(text,/=== IPv6 \/128 ===/);
});

test('Por número e por faixa produzem os mesmos grupos sem misturar IPv6', () => {
  for (const mode of ['number','range'] as const) {
    const result = organizeIndicators(input.join('\n'), mode);
    assert.deepEqual(extractValidIndicatorsFromText(result.text), sorted);
    assert.ok(result.text.includes('# IPv4 /24 (2)'));
    assert.ok(result.text.includes('# IPv6 /128 (2)'));
  }
});
