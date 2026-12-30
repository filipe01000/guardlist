import { CopyGroups } from './CopyGroups';
import { BulkBlocks } from './BulkBlocks';
import { networkCsv, type BlockReports } from '../utils/networkCsv';
import { triggerDownload } from '../utils/exporter';
import React, { useEffect, useState } from 'react';
import { analyzeCidr, fetchRoutes } from '../db/store';
import { describeBlock, type RouteInfo } from '../utils/networkInfo';
import { toRange } from '../utils/redundancy';
import { openIpAnalysisTab } from './contextActions';
import './NetworkBlocks.css';

const fmt = (n: bigint) => n.toLocaleString('pt-BR');

function Block({ cidr, rows, report, onReport }: {
  cidr: string;
  rows: RouteInfo[];
  report?: number | string;
  onReport: (result: number | string) => void;
}) {
  const [feedback, setFeedback] = useState('');
  const reports = typeof report === 'number' ? report + ' IP(s) com denúncias nos últimos 30 dias' : report;
  const b = describeBlock(cidr)!;
  const origins = [...new Set(rows.flatMap(r => r.origins ?? []))];
  async function copy() {
    try { await navigator.clipboard.writeText(cidr); setFeedback('Copiado'); }
    catch { setFeedback('Selecione o CIDR para copiar'); }
  }
  async function check() {
    onReport('Consultando…');
    try {
      const result = await analyzeCidr(cidr);
      onReport(result.detail ? result.detail.reported.length
        : result.error || (result.configured ? 'Consulta indisponível' : 'AbuseIPDB não configurado'));
    } catch (err) { onReport(err instanceof Error ? err.message : 'Falha na consulta'); }
  }
  return <article className="netblock">
    <header><strong>{cidr}</strong><span>{fmt(b.count)} endereços</span>
      <button type="button" onClick={copy}>{feedback || 'Copiar CIDR'}</button></header>
    {origins.length > 0 && <p>{origins.join(' • ')}</p>}
    <dl>
      <div><dt>Primeiro IP</dt><dd>{b.first}</dd></div>
      <div><dt>Último IP</dt><dd>{b.last}</dd></div>
      <div><dt>Máscara</dt><dd>{b.mask}</dd></div>
      {b.hosts !== null && <div><dt>Hosts utilizáveis¹</dt><dd>{fmt(b.hosts)}</dd></div>}
    </dl>
    <p className="net-impact">Bloquear /{b.prefix} afetaria {fmt(b.count)} endereço(s), inclusive os que não foram denunciados.</p>
    <div className="net-actions">
      {b.hosts !== null ? <>
        <button type="button" disabled={reports === 'Consultando…'} onClick={check}>Consultar denúncias</button>
        <button type="button" onClick={() => openIpAnalysisTab(cidr)}>Analisar bloco ↗</button>
      </> : <span>Denúncias por bloco disponíveis apenas para IPv4.</span>}
      <span role="status">{reports}</span>
    </div>
  </article>;
}

export function NetworkBlocks({ items, only = false }: { items: string[]; only?: boolean }) {
  return only || items.length > 100 ? <BulkBlocks items={items} /> : <StandardBlocks items={items} />;
}

function StandardBlocks({ items }: { items: string[] }) {
  const [rows, setRows] = useState<RouteInfo[]>([]);
  const [reports, setReports] = useState<BlockReports>({});
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(0);
  const key = items.join('\n');
  useEffect(() => {
    let stop = false;
    const list = key.split('\n');
    setRows([]);
    setPage(0);
    setReports({});
    async function load() {
      for (let i = 0; i < list.length && !stop; i += 4) {
        const chunk = list.slice(i, i + 4);
        const ips = chunk.filter(x => !x.includes('/') && toRange(x));
        let found: RouteInfo[] = [];
        try { if (ips.length) found = await fetchRoutes(ips); }
        catch (err) { found = ips.map(ip => ({ ip, message: err instanceof Error ? err.message : 'Consulta indisponível' })); }
        if (stop) return;
        const next = chunk.map(ip => {
          const block = describeBlock(ip);
          return block ? { ip, cidr: block.cidr } : found.find(x => x.ip === ip) ?? { ip, message: 'Entrada inválida' };
        });
        setRows(prev => [...prev, ...next]);
      }
    }
    const timer = window.setTimeout(() => void load(), 100);
    return () => { stop = true; window.clearTimeout(timer); };
  }, [key, retry]);
  const groups = new Map<string, RouteInfo[]>();
  for (const row of rows) if (row.cidr) {
    if (!groups.has(row.cidr)) groups.set(row.cidr, []);
    groups.get(row.cidr)!.push(row);
  }
  const pending = rows.length < items.length;
  const checking = Object.values(reports).includes('Consultando…');
  function exportCsv() {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' });
    triggerDownload('guardlist-ips-' + day + '.csv', networkCsv(rows, reports), 'text/csv;charset=utf-8');
  }
  return <section className="net-results" aria-label="Blocos de rede">
    <header><strong>Blocos de rede</strong><span role="status">{rows.length}/{items.length} processados · {groups.size} bloco(s)</span>
      <button type="button" disabled={pending || checking || !rows.length} onClick={exportCsv}
        title="Baixar todas as linhas, incluindo IPs sem bloco identificado">Exportar CSV</button>
      {!pending && !checking && rows.some(r => r.message) && <button type="button" onClick={() => setRetry(n => n + 1)}>Tentar novamente</button>}
    </header>
    <p>RIPEstat · Prefixo BGP e organização de origem. A sub-rede interna pode ser diferente. CIDRs informados são calculados localmente.</p>
    {!pending && rows.length > 1 && <details>
      <summary className="cursor-pointer">Copiar entradas originais por família e prefixo</summary>
      <CopyGroups values={rows.filter(r => r.message !== 'Entrada inválida' && r.message !== 'IP inválido').map(r => r.ip)} />
    </details>}
    {pending && <progress aria-label="IPs processados" max={items.length} value={rows.length} />}
    {rows.length > 0 && <div className="net-scroll"><table><thead><tr><th>IP ou rede</th><th>CIDR</th><th>Total de IPs</th><th>Primeiro e último IP</th><th>ASN / organização</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.ip}><td>{!row.message && !row.ip.includes('/') ? <button type="button" onClick={() => openIpAnalysisTab(row.ip)}>{row.ip} ↗</button> : row.ip}</td>
        {row.cidr ? <><td>{row.cidr}</td><td>{fmt(describeBlock(row.cidr)!.count)}</td><td>{describeBlock(row.cidr)!.first} – {describeBlock(row.cidr)!.last}</td><td>{row.origins?.join(', ') || '—'}</td></> : <td colSpan={4}>{row.message}</td>}
      </tr>)}</tbody></table></div>}
    {Array.from(groups).slice(page * 8, page * 8 + 8).map(([cidr, group]) => <Block key={cidr} cidr={cidr} rows={group} report={reports[cidr]}
      onReport={value => setReports(current => ({ ...current, [cidr]: value }))} />)}
    {groups.size > 8 && <div className="net-actions"><button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Anterior</button>
      {page + 1} / {Math.ceil(groups.size / 8)}
      <button type="button" disabled={(page + 1) * 8 >= groups.size} onClick={() => setPage(page + 1)}>Próxima</button></div>}
    {groups.size > 0 && <p>¹ IPv4 convencional, descontando rede e broadcast. /31 considera dois pontos e /32 um endereço. A consulta não altera listas.</p>}
  </section>;
}
