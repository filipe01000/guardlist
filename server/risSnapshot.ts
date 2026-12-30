import type { RequestHandler } from 'express';

// Uma transferência por família e por hora, compartilhada entre usuários.
// O navegador envia apenas a versão do protocolo, nunca a lista de endereços.
const snapshots = new Map<string, { until: number; bytes: Promise<Buffer> }>();

async function download(family: string) {
  const url = 'https://ris.ripe.net/dumps/riswhoisdump.IPv' + family + '.gz';
  const response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('RIS indisponível');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > 24 * 1024 * 1024) throw new Error('Arquivo inesperado');
    chunks.push(Buffer.from(part));
  }
  const data = Buffer.concat(chunks);
  if (size < 100000 || data[0] !== 31 || data[1] !== 139) throw new Error('Arquivo inválido');
  return data;
}

export const risSnapshot: RequestHandler = async (req, res) => {
  const family = String(req.params.family);
  if (family !== '4' && family !== '6') return res.sendStatus(400);
  let entry = snapshots.get(family);
  if (!entry || entry.until <= Date.now()) {
    entry = { until: Date.now() + 3600000, bytes: download(family) };
    snapshots.set(family, entry);
  }
  try {
    const data = await entry.bytes;
    res.set('Cache-Control', 'private, max-age=' + Math.max(0, Math.floor((entry.until - Date.now()) / 1000)));
    res.set('Content-Encoding', 'gzip');
    return res.type('text/plain').send(data);
  } catch {
    if (snapshots.get(family) === entry) snapshots.delete(family);
    return res.status(503).json({ error: 'Tabela de rotas indisponível.' });
  }
};
