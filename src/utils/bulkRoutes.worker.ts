import { bulkRoutes } from './bulkRoutes';
import { addCountries, addProviders } from './ipOrigin';

async function table(name: string | number) {
  const response = await fetch('/api/cti/ris/' + name, { signal: AbortSignal.timeout(90000) });
  if (response.status === 401) throw new Error('Sessão expirada. Entre novamente.');
  if (!response.ok) throw new Error('Não foi possível carregar as rotas. Tente novamente.');
  return response.text();
}

self.onmessage = async (event: MessageEvent<string[]>) => {
  try {
    const rows = await bulkRoutes(event.data, table, progress => self.postMessage({ progress }));
    // País e provedor são complementos: se uma tabela falhar, os barramentos continuam valendo.
    const missing: string[] = [];
    if (rows.some(row => !row.ip.includes('/'))) {
      self.postMessage({ progress: 'Identificando países…' });
      try { addCountries(rows, await table('paises')); } catch { missing.push('país'); }
    }
    if (rows.some(row => row.origins?.length)) {
      self.postMessage({ progress: 'Identificando provedores…' });
      try { addProviders(rows, await table('provedores')); } catch { missing.push('provedor'); }
    }
    self.postMessage({ rows, missing });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Falha na leitura das rotas.' });
  }
};
