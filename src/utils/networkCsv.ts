import { toCsv } from './csv.ts';
import { countryName } from './ipOrigin.ts';
import { describeBlock, type RouteInfo } from './networkInfo.ts';

export type BlockReports = Record<string, number | string>;

export function networkCsv(rows: RouteInfo[], reports: BlockReports = {}) {
  const withCountry = rows.some(row => row.country);
  return toCsv([
    ['IP ou rede informada', 'CIDR', 'Barramento', 'Máscara', 'Primeiro IP', 'Último IP',
      'Total de IPs', 'Hosts utilizáveis (IPv4)', 'ASN', 'Organização de origem',
      'IPs denunciados no bloco (30 dias)', 'Situação das denúncias', 'Resultado', ...(withCountry ? ['País'] : [])],
    ...rows.map(row => {
      const block = row.cidr ? describeBlock(row.cidr) : null;
      const origins = (row.origins ?? []).map(origin => origin.split(' · '));
      const report = block ? reports[block.cidr] : undefined;
      const status = typeof report === 'number' ? 'Consultado' : report ||
        (!block ? 'Sem bloco' : block.hosts === null ? 'Indisponível para IPv6' : 'Não consultado');
      return [
        row.ip, block?.cidr, block && '/' + block.prefix, block?.mask, block?.first, block?.last,
        block?.count.toString(), block?.hosts?.toString(),
        origins.map(parts => parts[0]).join(' | '),
        origins.map(parts => parts.slice(1).join(' · ').trim()).join(' | '),
        typeof report === 'number' ? report : null, status,
        row.message || (row.ip.includes('/') ? 'CIDR informado' : 'Prefixo BGP'),
        ...(withCountry ? [row.country && countryName(row.country)] : []),
      ];
    }),
  ]);
}
