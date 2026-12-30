import { toRange } from './redundancy.ts';

export function indicatorGroups(values: string[], numeric = true) {
  const groups = new Map<number, { family: 4 | 6 | null; prefix: number | null; label: string; values: string[] }>();
  const order = new Map<string, bigint>();
  for (const value of values) {
    const range = toRange(value);
    const family = range?.family ?? null;
    const prefix = range && value.includes('/') ? Number(value.split('/')[1]) : null;
    const key = (family === 4 ? 0 : family === 6 ? 200 : 400) + (prefix ?? -1);
    if (!groups.has(key)) {
      const label = family === null ? 'Domínios' : 'IPv' + family + (prefix === null ? ' individuais' : ' /' + prefix);
      groups.set(key, { family, prefix, label, values: [] });
    }
    groups.get(key)!.values.push(value);
    if (numeric && range) order.set(value, range.start);
  }
  return Array.from(groups).sort(([a], [b]) => a - b).map(([, group]) => {
    if (numeric) group.values.sort((a, b) => {
      const x = order.get(a) ?? 0n, y = order.get(b) ?? 0n;
      return x < y ? -1 : x > y ? 1 : a.localeCompare(b, 'pt-BR', { numeric: true });
    });
    return group;
  });
}

export function groupedCopy(values: string[]) {
  return indicatorGroups(values).map(group => group.values.join('\n')).join('\n\n');
}
