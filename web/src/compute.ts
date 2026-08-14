import type { Data, Event, Range } from "./types";

/** Day index -> Date. Day indices are offsets from data.day_zero. */
export function dayToDate(dayZero: string, day: number): Date {
  const [y, m, d] = dayZero.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + day));
}

export function dateToDay(dayZero: string, date: Date): number {
  const [y, m, d] = dayZero.split("-").map(Number);
  const zero = Date.UTC(y, m - 1, d);
  const t = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((t - zero) / 86400000);
}

export function formatDay(dayZero: string, day: number): string {
  return dayToDate(dayZero, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDayShort(dayZero: string, day: number): string {
  return dayToDate(dayZero, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export type Totals = {
  events: Event[];
  received: number[];
  given: number[];
  messages: number[];
  rate: number[];
  /**
   * Two different breakdowns — the leaderboard row has to pick the one that
   * matches the metric its bar is showing, or it contradicts itself.
   */
  /** receivedByKind[author][kindId] */
  receivedByKind: number[][];
  /** givenByKind[reactor][kindId] */
  givenByKind: number[][];
  /** matrix[reactor][author] */
  matrix: number[][];
  total: number;
};

/**
 * The whole app is one pass over ~2.5k events, so every filter change just
 * recomputes from scratch — cheap enough to feel instant on a phone.
 */
export function computeTotals(
  data: Data,
  range: Range,
  enabled: Set<number>,
): Totals {
  const n = data.people.length;
  const received = new Array(n).fill(0);
  const given = new Array(n).fill(0);
  const messages = new Array(n).fill(0);
  const receivedByKind = Array.from({ length: n }, () =>
    new Array(data.kinds.length).fill(0),
  );
  const givenByKind = Array.from({ length: n }, () =>
    new Array(data.kinds.length).fill(0),
  );
  const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
  const events: Event[] = [];

  for (const e of data.events) {
    const [day, reactor, author, kind] = e;
    if (day < range.from || day > range.to) continue;
    if (!enabled.has(kind)) continue;
    events.push(e);
    received[author]++;
    given[reactor]++;
    receivedByKind[author][kind]++;
    givenByKind[reactor][kind]++;
    matrix[reactor][author]++;
  }

  for (const p of data.people) {
    const days = data.counts[String(p.id)] || [];
    let sum = 0;
    for (const [day, c] of days) {
      if (day >= range.from && day <= range.to) sum += c;
    }
    messages[p.id] = sum;
  }

  const rate = received.map((r, i) =>
    messages[i] > 0 ? (r / messages[i]) * 100 : 0,
  );

  return {
    events,
    received,
    given,
    messages,
    rate,
    receivedByKind,
    givenByKind,
    matrix,
    total: events.length,
  };
}

export type TopMessage = {
  index: number;
  count: number;
  kinds: { kind: number; count: number }[];
};

/**
 * Top N most-reacted messages inside the window, honoring the reaction filter.
 * `eligible` filters *before* the slice, so skipping a message that has nothing
 * to show promotes the next one rather than leaving a gap in the top 10.
 * Ineligible messages still count toward every total elsewhere.
 *
 * `favor` breaks *exact ties* only — reaction count always wins first, so
 * nothing ever outranks a message that genuinely beat it. Used to settle ties
 * toward photos: the cutoff sits at 2-3 reactions in most windows, and the
 * arbitrary index tiebreak was quietly handing every one of those to text.
 */
export function topMessages(
  events: Event[],
  limit: number,
  eligible?: (messageIndex: number) => boolean,
  favor?: (messageIndex: number) => boolean,
): TopMessage[] {
  const perMessage = new Map<number, Map<number, number>>();
  for (const [, , , kind, msg] of events) {
    let m = perMessage.get(msg);
    if (!m) {
      m = new Map();
      perMessage.set(msg, m);
    }
    m.set(kind, (m.get(kind) || 0) + 1);
  }
  const out: TopMessage[] = [];
  for (const [index, kindMap] of perMessage) {
    if (eligible && !eligible(index)) continue;
    let count = 0;
    for (const c of kindMap.values()) count += c;
    const kinds = [...kindMap.entries()]
      .map(([kind, c]) => ({ kind, count: c }))
      .sort((a, b) => b.count - a.count);
    out.push({ index, count, kinds });
  }
  const rank = favor ? (i: number) => (favor(i) ? 1 : 0) : () => 0;
  out.sort(
    (a, b) =>
      b.count - a.count || rank(b.index) - rank(a.index) || a.index - b.index,
  );
  return out.slice(0, limit);
}

/**
 * Monthly reaction totals across all time (kind filter applied, range ignored).
 * The trailing month is dropped while it's still in progress — a month that's
 * 14 days old always plots as a cliff, which reads as a collapse in activity.
 */
export function monthlySeries(
  data: Data,
  enabled: Set<number>,
  today: number,
): { day: number; label: string; count: number }[] {
  const buckets = new Map<string, { day: number; count: number }>();
  for (const [day, , , kind] of data.events) {
    if (!enabled.has(kind)) continue;
    const d = dayToDate(data.day_zero, day);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    let b = buckets.get(key);
    if (!b) {
      const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      const [y, m, dd] = data.day_zero.split("-").map(Number);
      const zero = Date.UTC(y, m - 1, dd);
      b = { day: Math.round((first - zero) / 86400000), count: 0 };
      buckets.set(key, b);
    }
    b.count++;
  }
  const out = [...buckets.entries()]
    .map(([key, b]) => ({
      day: b.day,
      count: b.count,
      label: key,
    }))
    .sort((a, b) => a.day - b.day);

  const last = out[out.length - 1];
  if (last) {
    const start = dayToDate(data.day_zero, last.day);
    const nextMonth = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1);
    const [y, m, d] = data.day_zero.split("-").map(Number);
    const lastDayOfMonth =
      Math.round((nextMonth - Date.UTC(y, m - 1, d)) / 86400000) - 1;
    if (lastDayOfMonth > today) out.pop();
  }
  return out;
}

export const PRESETS = [
  { id: "week", label: "Week", days: 7 },
  { id: "month", label: "Month", days: 30 },
  { id: "year", label: "Year", days: 365 },
  { id: "all", label: "All", days: Infinity },
] as const;

export type PresetId = (typeof PRESETS)[number]["id"] | "custom";

export function presetRange(data: Data, preset: PresetId, today: number): Range {
  if (preset === "all" || preset === "custom") {
    return { from: 0, to: Math.max(today, data.last_day) };
  }
  const def = PRESETS.find((p) => p.id === preset)!;
  const to = Math.max(today, data.last_day);
  return { from: Math.max(0, to - def.days + 1), to };
}
