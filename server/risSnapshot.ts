import { gzipSync } from 'node:zlib';
import type { RequestHandler } from 'express';

// Uma transferência por tabela e por período, compartilhada entre usuários.
// O navegador envia apenas a versão do protocolo, nunca a lista de endereços.
const snapshots = new Map<string, { until: number; bytes: Promise<Buffer> }>();

const HOUR = 3600000;
// O DB-IP Lite sai uma vez por mês; na virada, o arquivo novo pode ainda não existir.
export function countryUrls(now = new Date()) {
  return [0, 1].map(back => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
    return 'https://download.db-ip.com/free/dbip-country-lite-' + month + '.csv.gz';
  });
}
const tables = new Map<string, { ttl: number; urls: () => string[] }>([
  ['4', { ttl: HOUR, urls: () => ['https://ris.ripe.net/dumps/riswhoisdump.IPv4.gz'] }],
  ['6', { ttl: HOUR, urls: () => ['https://ris.ripe.net/dumps/riswhoisdump.IPv6.gz'] }],
  ['paises', { ttl: 24 * HOUR, urls: countryUrls }],
  ['provedores', { ttl: 24 * HOUR, urls: () => ['https://ftp.ripe.net/ripe/asnames/asn.txt'] }],
]);

async function download([url, fallback]: string[]): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (response.status === 404 && fallback) return download([fallback]);
  if (!response.ok || !response.body) throw new Error('RIS indisponível');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > 24 * 1024 * 1024) throw new Error('Arquivo inesperado');
    chunks.push(Buffer.from(part));
  }
  const raw = Buffer.concat(chunks);
  const data = url.endsWith('.txt') ? gzipSync(raw) : raw;
  if (size < 100000 || data[0] !== 31 || data[1] !== 139) throw new Error('Arquivo inválido');
  return data;
}

export const risSnapshot: RequestHandler = async (req, res) => {
  const family = String(req.params.family);
  const table = tables.get(family);
  if (!table) return res.sendStatus(400);
  let entry = snapshots.get(family);
  if (!entry || entry.until <= Date.now()) {
    entry = { until: Date.now() + table.ttl, bytes: download(table.urls()) };
    snapshots.set(family, entry);
  }
  try {
    const data = await entry.bytes;
    res.set('Cache-Control', 'private, max-age=' + Math.max(0, Math.floor((entry.until - Date.now()) / 1000)));
    res.set('Content-Encoding', 'gzip');
    return res.type('text/plain').send(data);
  } catch {
    if (snapshots.get(family) === entry) snapshots.delete(family);
    return res.status(503).json({ error: 'Tabela indisponível.' });
  }
};
