import type { RouteInfo } from './networkInfo.ts';
import { toRange } from './redundancy.ts';

// País de cada IP. Tabela DB-IP Lite: "início,fim,PAÍS" por linha, IPv4 e IPv6 juntos.
export function addCountries(rows: RouteInfo[], text: string) {
  const points: Record<4 | 6, Array<{ value: bigint; row: RouteInfo }>> = { 4: [], 6: [] };
  for (const row of rows) {
    const range = row.ip.includes('/') ? null : toRange(row.ip);
    if (range) points[range.family].push({ value: range.start, row });
  }
  for (const family of [4, 6] as const) points[family].sort((a, b) => a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
  let valid = 0;
  for (const raw of text.split('\n')) {
    const [first, last, code] = raw.trim().replaceAll('"', '').split(',');
    if (!/^[A-Z]{2}$/.test(code ?? '')) continue;
    valid++;
    const sorted = points[first.includes(':') ? 6 : 4];
    if (!sorted.length || code === 'ZZ') continue;
    const start = toRange(first)?.start;
    const end = toRange(last)?.start;
    if (start === undefined || end === undefined) continue;
    let lo = 0, hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sorted[mid].value < start) lo = mid + 1;
      else hi = mid;
    }
    // Privados e reservados já trazem mensagem própria e ficam sem país.
    for (; lo < sorted.length && sorted[lo].value <= end; lo++)
      if (sorted[lo].row.message !== 'Privado ou reservado') sorted[lo].row.country = code;
  }
  if (!valid) throw new Error('Tabela de países inválida');
}

// Nome do provedor de cada ASN. Tabela do RIPE NCC: "15169 GOOGLE, US" por linha.
export function addProviders(rows: RouteInfo[], text: string) {
  const names = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^(\d+) (.+), [A-Z]{2}\s*$/.exec(line);
    if (match) names.set('AS' + match[1], match[2].slice(0, 140));
  }
  if (!names.size) throw new Error('Tabela de provedores inválida');
  for (const row of rows)
    row.origins = row.origins?.map(asn => names.has(asn) ? asn + ' · ' + names.get(asn) : asn);
}

const labels = new Intl.DisplayNames('pt-BR', { type: 'region' });
export const countryName = (code: string) => labels.of(code) ?? code;

// Quantos IPs por valor, do mais frequente para o menos.
export function tally(rows: RouteInfo[], valuesOf: (row: RouteInfo) => string[]) {
  const counts = new Map<string, number>();
  for (const row of rows) for (const value of valuesOf(row)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}
