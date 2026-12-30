import { isIP } from 'node:net';
import { toRange } from '../src/utils/redundancy.ts';
import { describeBlock, type RouteInfo } from '../src/utils/networkInfo.ts';

const excluded = ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3',
  '2001:db8::/32','2001::/23','2002::/16','3fff::/20'].map(x => toRange(x)!);

const cache = new Map<string, { until: number; result: Promise<Record<string, unknown>> }>();
let active = 0;
async function ripe(api: 'network-info' | 'as-overview', resource: string) {
  const key = api + ':' + resource;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.result;
  if (active >= 8) throw new Error('busy');
  active++;
  const result = (async () => {
    const response = await fetch('https://stat.ripe.net/data/' + api + '/data.json?resource=' + encodeURIComponent(resource) + '&sourceapp=guardlist',
      { signal: AbortSignal.timeout(6000), redirect: 'error' });
    if (!response.ok) throw new Error('RIPEstat');
    const body = await response.json();
    if (body?.status !== 'ok' || !body.data) throw new Error('RIPEstat');
    return body.data as Record<string, unknown>;
  })();
  if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + 900000, result });
  try { return await result; }
  catch (err) { cache.delete(key); throw err; }
  finally { active--; }
}

export async function routeFor(ip: string, lookup = ripe): Promise<RouteInfo> {
  const r = toRange(ip);
  if (!isIP(ip) || !r) return { ip, message: 'IP inválido' };
  if ((r.family === 6 && r.start >> 125n !== 1n) ||
      excluded.some(x => x.family === r.family && r.start >= x.start && r.start <= x.end))
    return { ip, message: 'Privado ou reservado. Informe o CIDR para calcular a faixa.' };
  try {
    const data = await lookup('network-info', ip);
    const cidr = typeof data.prefix === 'string' ? data.prefix : '';
    const net = toRange(cidr);
    const block = describeBlock(cidr);
    if (!net || !block || block.prefix === 0 || net.family !== r.family || r.start < net.start || r.start > net.end)
      return { ip, message: 'Sem anúncio BGP confirmado' };
    const asns = Array.isArray(data.asns) ? [...new Set(data.asns.map(String).filter(a => /^\d{1,10}$/.test(a)))] : [];
    const origins = await Promise.all(asns.slice(0, 4).map(async n => {
      const asn = 'AS' + n;
      try {
        const { holder } = await lookup('as-overview', asn);
        if (typeof holder === 'string' && holder) return asn + ' · ' + holder.slice(0, 140);
      } catch { /* O prefixo continua válido mesmo sem o nome do AS. */ }
      return asn;
    }));
    return { ip, cidr: block.cidr, origins: [...origins, ...asns.slice(4).map(n => 'AS' + n)] };
  } catch { return { ip, message: 'RIPEstat indisponível. Tente novamente.' }; }
}
