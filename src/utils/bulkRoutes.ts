import { describeBlock, type RouteInfo } from './networkInfo.ts';
import { toRange } from './redundancy.ts';
import { checkReservedRange } from './validator.ts';

export const MAX_BULK = 50000;
type Point = { value: bigint; index: number; prefix: number };
type Table = (family: 4 | 6) => Promise<string>;

// Busca o anúncio mais específico para cada endereço. Nunca expande uma faixa
// em endereços individuais, mesmo se a entrada for um /0 ou um prefixo IPv6.
export async function bulkRoutes(items: string[], table: Table, progress = (_label: string) => {}) {
  if (!items.length || items.length > MAX_BULK) throw new Error('Quantidade inválida');
  const points: Record<4 | 6, Point[]> = { 4: [], 6: [] };
  const rows: RouteInfo[] = items.map((ip, index) => {
    const range = toRange(ip);
    if (!range) return { ip, message: 'Entrada inválida' };
    if (ip.includes('/')) return { ip, cidr: describeBlock(ip)!.cidr };
    if (checkReservedRange(ip).isReserved || (range.family === 6 && range.start >> 125n !== 1n))
      return { ip, message: 'Privado ou reservado' };
    points[range.family].push({ value: range.start, index, prefix: 0 });
    return { ip, message: 'Sem anúncio BGP confirmado' };
  });
  for (const family of [4, 6] as const) {
    const sorted = points[family];
    if (!sorted.length) continue;
    sorted.sort((a, b) => a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
    progress('Carregando rotas IPv' + family + '…');
    const text = await table(family);
    progress('Comparando prefixos IPv' + family + '…');
    let valid = 0;
    for (let pos = 0; pos < text.length;) {
      const nl = text.indexOf('\n', pos);
      const end = nl < 0 ? text.length : nl;
      const line = text.slice(pos, end);
      pos = end + 1;
      const tab = line.indexOf('\t');
      const next = line.indexOf('\t', tab + 1);
      if (tab < 1 || next < 0 || line.startsWith('%')) continue;
      const cidr = line.slice(tab + 1, next);
      const prefix = Number(cidr.split('/')[1]);
      if (!prefix) continue;
      const net = toRange(cidr);
      if (!net || net.family !== family) continue;
      valid++;
      if (net.end < sorted[0].value || net.start > sorted[sorted.length - 1].value) continue;
      let lo = 0, hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid].value < net.start) lo = mid + 1;
        else hi = mid;
      }
      const asn = line.slice(0, tab);
      for (let j = lo; j < sorted.length && sorted[j].value <= net.end; j++) {
        const point = sorted[j];
        if (point.prefix > prefix) continue;
        const row = rows[point.index];
        if (point.prefix < prefix) {
          point.prefix = prefix;
          row.cidr = cidr;
          delete row.message;
          row.origins = [];
        }
        if (/^\d+$/.test(asn) && !row.origins!.includes('AS' + asn)) row.origins!.push('AS' + asn);
      }
    }
    if (!valid) throw new Error('Sem rotas válidas');
  }
  return rows;
}
