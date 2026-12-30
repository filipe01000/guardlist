import { CopyGroups } from './CopyGroups';
import React, { useEffect, useMemo, useState } from 'react';
import { describeBlock, type RouteInfo } from '../utils/networkInfo';
import { MAX_BULK } from '../utils/bulkRoutes';
import { countryName, tally } from '../utils/ipOrigin';
import { networkCsv } from '../utils/networkCsv';
import { triggerDownload } from '../utils/exporter';
import './NetworkBlocks.css';

export function BulkBlocks({ items }: { items: string[] }) {
  const [rows, setRows] = useState<RouteInfo[]>([]);
  const [status, setStatus] = useState('Preparando a lista…');
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const [missing, setMissing] = useState<string[]>([]);
  const [country, setCountry] = useState('');
  const [provider, setProvider] = useState('');
  const key = items.join('\n');
  useEffect(() => {
    const list = key.split('\n');
    setRows([]);
    setMissing([]);
    setCountry('');
    setProvider('');
    setPage(0);
    if (list.length > MAX_BULK) {
      setStatus('O limite é de 50.000 entradas por vez. Divida a lista para continuar.');
      return;
    }
    setStatus('Preparando a lista…');
    const worker = new Worker(new URL('../utils/bulkRoutes.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.progress) return setStatus(data.progress);
      worker.terminate();
      if (data.error) return setStatus(data.error);
      const all: RouteInfo[] = data.rows;
      setRows(all);
      setMissing(data.missing);
      const found = all.filter(r => r.cidr);
      setStatus(all.length.toLocaleString('pt-BR') + ' entradas · ' + new Set(found.map(r => r.cidr)).size.toLocaleString('pt-BR')
        + ' blocos · ' + (all.length - found.length).toLocaleString('pt-BR') + ' sem bloco');
    };
    worker.onerror = () => { worker.terminate(); setStatus('Não foi possível processar a tabela. Tente novamente.'); };
    worker.postMessage(list);
    return () => worker.terminate();
  }, [key, retry]);
  const original = useMemo(() => rows.filter(r => r.message !== 'Entrada inválida').map(r => r.ip), [rows]);
  const countries = useMemo(() => tally(rows, r => r.country ? [r.country] : []), [rows]);
  const providers = useMemo(() => tally(rows, r => r.origins ?? []), [rows]);
  const shown = useMemo(() => rows.filter(r => (!country || r.country === country) && (!provider || r.origins?.includes(provider))),
    [rows, country, provider]);
  const pages = Math.ceil(shown.length / 100);
  function download() {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' });
    triggerDownload('guardlist-barramentos-' + day + '.csv', networkCsv(shown), 'text/csv;charset=utf-8');
  }
  return <section className="net-results" aria-label="Barramentos em lote">
    <header><strong>Só barramento</strong><span role="status">{status}</span>
      {rows.length > 0 && <button type="button" className="btn" onClick={download}>Exportar CSV ({shown.length.toLocaleString('pt-BR')})</button>}
      {!rows.length && !status.endsWith('…') && items.length <= MAX_BULK &&
        <button type="button" onClick={() => setRetry(v => v + 1)}>Tentar novamente</button>}
    </header>
    <p>RIPE RIS · Consulta local do prefixo BGP mais específico e ASN. Sem consultas ao AbuseIPDB. Redes informadas são calculadas localmente, sem país nem provedor.
      País estimado: <a href="https://db-ip.com" target="_blank" rel="noreferrer noopener">IP Geolocation by DB-IP</a>.</p>
    {missing.length > 0 && <p role="alert">Não foi possível carregar: {missing.join(' e ')}. Os barramentos estão completos.{' '}
      <button type="button" onClick={() => setRetry(v => v + 1)}>Tentar novamente</button></p>}
    {(countries.length > 0 || providers.length > 0) && <div className="net-actions">
      <label>País <select value={country} onChange={e => { setCountry(e.target.value); setPage(0); }}>
        <option value="">Todos ({countries.length})</option>
        {countries.map(([code, n]) => <option key={code} value={code}>{countryName(code)} ({n.toLocaleString('pt-BR')})</option>)}
      </select></label>
      <label>Provedor <select className="net-provider" value={provider} onChange={e => { setProvider(e.target.value); setPage(0); }}>
        <option value="">Todos ({providers.length.toLocaleString('pt-BR')})</option>
        {providers.map(([origin, n]) => <option key={origin} value={origin}>{origin} ({n.toLocaleString('pt-BR')})</option>)}
      </select></label>
      {(country || provider) && <span role="status">{shown.length.toLocaleString('pt-BR')} de {rows.length.toLocaleString('pt-BR')} entradas</span>}
    </div>}
    {original.length > 0 && <details>
      <summary className="cursor-pointer">Copiar entradas originais por família e prefixo</summary>
      <CopyGroups values={original} />
    </details>}
    {pages > 1 && <div className="net-actions">
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
      <label>Página <select value={page} onChange={e => setPage(Number(e.target.value))}>
        {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>{i + 1}</option>)}
      </select> de {pages}</label>
      <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Próxima</button>
    </div>}
    {rows.length > 0 && <div className="net-scroll" key={page}><table><thead><tr>
      <th>IP ou rede</th><th>País</th><th>Provedor</th><th>CIDR</th><th>Máscara</th><th>Primeiro IP</th><th>Último IP</th><th>Total de IPs</th><th>ASN</th>
    </tr></thead><tbody>{shown.slice(page * 100, page * 100 + 100).map((row, i) => {
      const block = row.cidr && describeBlock(row.cidr);
      return <tr key={i}><td>{row.ip}</td><td>{row.country ? countryName(row.country) : '—'}</td>
        <td>{row.origins?.map(o => o.split(' · ').slice(1).join(' · ')).filter(Boolean).join(', ') || '—'}</td>{block ? <>
        <td>{row.cidr}</td><td>{block.mask}</td><td>{block.first}</td><td>{block.last}</td>
        <td>{block.count.toLocaleString('pt-BR')}</td><td>{row.origins?.map(o => o.split(' · ')[0]).join(', ') || '—'}</td>
      </> : <td colSpan={6}>{row.message}</td>}</tr>;
    })}</tbody></table></div>}
  </section>;
}
