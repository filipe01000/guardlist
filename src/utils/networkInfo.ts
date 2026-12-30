import { toRange } from './redundancy.ts';

export interface RouteInfo {
  ip: string;
  cidr?: string;
  origins?: string[];
  country?: string;
  message?: string;
}

export function address(value: bigint, family: 4 | 6) {
  const width = family === 4 ? 8n : 16n;
  const parts = Array.from({ length: family === 4 ? 4 : 8 }, (_, i) =>
    ((value >> (BigInt(i) * width)) & ((1n << width) - 1n)).toString(family === 4 ? 10 : 16)).reverse();
  if (family === 4) return parts.join('.');
  let start = -1, size = 1;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== '0') continue;
    let j = i;
    while (parts[j] === '0') j++;
    if (j - i > size) { start = i; size = j - i; }
    i = j - 1;
  }
  return start < 0 ? parts.join(':') : parts.slice(0, start).join(':') + '::' + parts.slice(start + size).join(':');
}

export function describeBlock(value: string) {
  const r = toRange(value);
  if (!r || !value.includes('/')) return null;
  const prefix = Number(value.split('/')[1]);
  const first = address(r.start, r.family);
  const count = r.end - r.start + 1n;
  return {
    cidr: first + '/' + prefix, first, last: address(r.end, r.family), prefix, count,
    mask: r.family === 4 ? address((1n << 32n) - count, 4) : '/' + prefix,
    hosts: r.family === 4 ? (count > 2n ? count - 2n : count) : null,
  };
}

export function splitList(input: string) {
  return Array.from(new Set(input.trim().toLowerCase().split(/[\s,;]+/).filter(Boolean)));
}
