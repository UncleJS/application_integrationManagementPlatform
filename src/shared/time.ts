// All datetimes are UTC. Display formatting (yyyy-MM-dd HH:mm:ss in viewer-local)
// happens in the UI; server code only deals in UTC Dates and ISO strings.

export function nowUTC(): Date {
  return new Date();
}

export function toISO(d: Date | null | undefined): string | null {
  return d == null ? null : d.toISOString();
}

export function fromISO(s: string | null | undefined): Date | null {
  if (s == null) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid ISO datetime: ${s}`);
  return d;
}
