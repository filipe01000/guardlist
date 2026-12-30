import { CopyGroups } from './CopyGroups';
import React, { useEffect, useMemo, useState } from 'react';
import { describeBlock, type RouteInfo } from '../utils/networkInfo';
import { MAX_BULK } from '../utils/bulkRoutes';
import { networkCsv } from '../utils/networkCsv';
import { triggerDownload } from '../utils/exporter';
import './NetworkBlocks.css';

export function BulkBlocks({ items }: { items: string[] }) {
  const [rows, setRows] = useState<RouteInfo[]>([]);
  const [status, setStatus] = useState('Preparando a lista…');
  const [page, setPage] = useState(0);
  const [retry, setRetry] = useState(0);
  const key = items.join('\n');
  useEffect(() => {
    const list = key.split('\n');
    setRows([]);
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
      const found = all.filter(r => r.cidr);
      setStatus(all.length.toLocaleString('pt-BR') + ' entradas · ' + new Set(found.map(r => r.cidr)).size.toLocaleString('pt-BR')
        + ' blocos · ' + (all.length - found.length).toLocaleString('pt-BR') + ' sem bloco');
    };
    worker.onerror = () => { worker.terminate(); setStatus('Não foi possível processar a tabela. Tente novamente.'); };
    worker.postMessage(list);
    return () => worker.terminate();
  }, [key, retry]);
  const original = useMemo(() => rows.filter(r => r.message !== 'Entrada inválida').map(r => r.ip), [rows]);
  const pages = Math.ceil(rows.length / 100);
  function download() {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' });
    triggerDownload('guardlist-barramentos-' + day + '.csv', networkCsv(rows), 'text/csv;charset=utf-8');
  }
  return <section className="net-results" aria-label="Barramentos em lote">
    <header><strong>Só barramento</strong><span role="status">{status}</span>
      {rows.length > 0 && <button type="button" className="btn" onClick={download}>Exportar CSV ({rows.length.toLocaleString('pt-BR')})</button>}
      {!rows.length && !status.endsWith('…') && items.length <= MAX_BULK &&
        <button type="button" onClick={() => setRetry(v => v + 1)}>Tentar novamente</button>}
    </header>
    <p>RIPE RIS · Consulta local do prefixo BGP mais específico e ASN. Sem consultas ao AbuseIPDB. Redes informadas são calculadas localmente.</p>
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
      <th>IP ou rede</th><th>CIDR</th><th>Máscara</th><th>Primeiro IP</th><th>Último IP</th><th>Total de IPs</th><th>ASN</th>
    </tr></thead><tbody>{rows.slice(page * 100, page * 100 + 100).map((row, i) => {
      const block = row.cidr && describeBlock(row.cidr);
      return <tr key={i}><td>{row.ip}</td>{block ? <>
        <td>{row.cidr}</td><td>{block.mask}</td><td>{block.first}</td><td>{block.last}</td>
        <td>{block.count.toLocaleString('pt-BR')}</td><td>{row.origins?.join(', ') || '—'}</td>
      </> : <td colSpan={6}>{row.message}</td>}</tr>;
    })}</tbody></table></div>}
  </section>;
}
