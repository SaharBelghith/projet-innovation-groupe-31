/** Calendar helpers working on local dates ("YYYY-MM-DD") in an IANA time zone. No dependencies. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function parts(ts: number, tz: string) {
  const o: Record<string, number> = {};
  for (const p of fmt(tz).formatToParts(new Date(ts))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

export function isValidTimeZone(tz: string) {
  try {
    fmt(tz);
    return true;
  } catch {
    return false;
  }
}

/** Local calendar date of an instant in `tz`. */
export function localDate(ts: number, tz: string): string {
  const p = parts(ts, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

const toUtcMidnight = (d: string) => Date.parse(`${d}T00:00:00Z`);

export function addDays(d: string, n: number): string {
  return new Date(toUtcMidnight(d) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whole calendar days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((toUtcMidnight(b) - toUtcMidnight(a)) / 86_400_000);
}

/** Monday of the ISO week containing d. */
export function weekStart(d: string): string {
  const dow = new Date(toUtcMidnight(d)).getUTCDay(); // 0 = Sunday
  return addDays(d, -((dow + 6) % 7));
}

export function weekday(d: string): string {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(toUtcMidnight(d)).getUTCDay()];
}

/** UTC instant of local midnight at the start of date d in tz (DST-safe). */
export function startOfLocalDay(d: string, tz: string): number {
  const guess = toUtcMidnight(d);
  let t = guess;
  for (let i = 0; i < 3; i++) {
    const p = parts(t, tz);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offset = wall - t;
    const next = guess - offset;
    if (next === t) break;
    t = next;
  }
  return t;
}
