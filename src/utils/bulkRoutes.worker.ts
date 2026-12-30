import { bulkRoutes } from './bulkRoutes';

self.onmessage = async (event: MessageEvent<string[]>) => {
  try {
    const rows = await bulkRoutes(event.data, async family => {
      const response = await fetch('/api/cti/ris/' + family, { signal: AbortSignal.timeout(90000) });
      if (response.status === 401) throw new Error('Sessão expirada. Entre novamente.');
      if (!response.ok) throw new Error('Não foi possível carregar as rotas. Tente novamente.');
      return response.text();
    }, progress => self.postMessage({ progress }));
    self.postMessage({ rows });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Falha na leitura das rotas.' });
  }
};
