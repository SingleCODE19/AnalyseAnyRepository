export const NA = 'Not available';

export function num(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return NA;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function compact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return NA;
  if (Math.abs(n) < 10000) return n.toLocaleString('en-US');
  return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
}

export function pct(n: number | null | undefined, digits = 0): string {
  if (n == null || !Number.isFinite(n)) return NA;
  return `${n.toFixed(digits)}%`;
}

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return NA;
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : v < 10 ? 1 : 0)} ${u[i]}`;
}

export function date(iso: string | null | undefined): string {
  if (!iso) return NA;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NA;
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function dateTime(iso: string | number | null | undefined): string {
  if (iso == null) return NA;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NA;
  return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function relative(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return NA;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return NA;
  const s = Math.round((now - t) / 1000);
  const abs = Math.abs(s);
  const fmt = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60) return fmt.format(-s, 'second');
  if (abs < 3600) return fmt.format(-Math.round(s / 60), 'minute');
  if (abs < 86400) return fmt.format(-Math.round(s / 3600), 'hour');
  if (abs < 86400 * 30) return fmt.format(-Math.round(s / 86400), 'day');
  if (abs < 86400 * 365) return fmt.format(-Math.round(s / (86400 * 30)), 'month');
  return fmt.format(-Math.round(s / (86400 * 365)), 'year');
}

export function plural(n: number, one: string, many = one + 's') {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

export function basename(p: string) {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

export function dirname(p: string) {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(0, i) : '';
}

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
