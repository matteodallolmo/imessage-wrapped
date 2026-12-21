import type { Data } from "../types";
import { dayToDate } from "../compute";
import { timesOf } from "../context";

/** The year the story is about. The viewer can widen it to all time. */
export const YEAR = 2026;

/** A calendar year, or every message ever. */
export type Scope = number | "all";

export type Row = { pid: number; value: number; extra?: string };

export type Run = { pid: number; n: number; start: number; end: number };

export type Pair = { from: number; to: number; gave: number; got: number };

export type Signature = {
  pid: number;
  glyph: string;
  share: number; // 0..1 of that person's reactions
  total: number;
};

export type Ghost = { pid: number; days: number; missed: number; from: number };

export type StoryStats = {
  scope: Scope;
  /** "2026" or "all time", for copy. */
  label: string;
  firstTime: number; // unix seconds of the first message in scope
  days: number; // days covered, for per-day rates
  years: [number, number][]; // [year, messages] in scope, oldest first
  messages: number;
  messagesPrev: number;
  reactions: number;
  reactionsPrev: number;
  busiestDay: { date: number; count: number } | null; // unix seconds of that day
  received: Row[]; // reactions received in scope, desc
  rate: Row[]; // received per 100 messages, desc (people with >= minMsgs)
  minMsgs: number; // the cutoff the rate card used
  msgsBy: Map<number, number>;
  sent: Row[]; // messages sent, desc
  given: Row[]; // reactions given, desc
  pairMap: Map<string, number>; // "reactor>author" -> count
  anyoneThere: Run[]; // top 5
  pairs: Pair[]; // most one-sided first
  ratios: Row[]; // given / received, desc
  signatures: Signature[];
  ghosts: Ghost[]; // longest first
  replied: Row[]; // swipe-replies received, desc
  topThread: { index: number | null; pos: number; replies: number } | null;
  thumbsDown: Row[]; // 👎 received, desc
  thumbsDownGiven: Row[];
  cold: (Run & { total: number })[]; // per person, longest first
  /** ties: how many other messages matched its count (the earliest wins). */
  moty: {
    index: number;
    count: number;
    ties: number;
    glyphs: [string, number][];
    /** Every message sharing the top count, earliest first, winner included. */
    tied: { index: number; glyphs: [string, number][] }[];
  } | null;
};

/** A ghosting only counts if the rest of the chat averaged this many messages a day meanwhile. */
const GHOST_MIN_PER_DAY = 5;

/**
 * A rate needs enough messages behind it to mean anything: 50, or for a small
 * chat a quarter of the average person's count, so most of the board still
 * qualifies.
 */
const MIN_MSGS = 50;
/** A one-sided pair needs this many reactions between them (fewer in a small chat). */
const MIN_PAIR = 10;

/** True when the chat began in the story's year, so "all time" would be the same thing. */
export function startsInYear(data: Data) {
  return Number(data.day_zero.slice(0, 4)) >= YEAR;
}

const cache = new WeakMap<Data, Map<Scope, StoryStats>>();

export function storyStats(data: Data, scope: Scope): StoryStats {
  let m = cache.get(data);
  if (!m) cache.set(data, (m = new Map()));
  let s = m.get(scope);
  if (!s) m.set(scope, (s = compute(data, scope)));
  return s;
}

const desc = (a: Row, b: Row) => b.value - a.value;

function compute(data: Data, scope: Scope): StoryStats {
  const Y = scope === "all" ? NaN : scope; // NaN: "previous year" never matches
  const want = (y: number) => scope === "all" || y === scope;
  const times = timesOf(data);
  const { a } = data.timeline;
  const n = a.length;
  const yearOf = (t: number) => new Date(t * 1000).getFullYear();
  const inYear = new Uint8Array(n);
  let messages = 0;
  let messagesPrev = 0;
  const msgsBy = new Map<number, number>();
  const perDay = new Map<string, { date: number; count: number }>();
  const perYear = new Map<number, number>();
  let firstTime = 0;
  let lastTime = 0;
  for (let i = 0; i < n; i++) {
    const y = yearOf(times[i]);
    if (y === Y - 1) messagesPrev++;
    if (!want(y)) continue;
    inYear[i] = 1;
    if (!firstTime) firstTime = times[i];
    lastTime = times[i];
    perYear.set(y, (perYear.get(y) || 0) + 1);
    messages++;
    if (a[i] >= 0) msgsBy.set(a[i], (msgsBy.get(a[i]) || 0) + 1);
    const d = new Date(times[i] * 1000);
    const key = d.toDateString();
    const cur = perDay.get(key);
    if (cur) cur.count++;
    else
      perDay.set(key, {
        date: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000,
        count: 1,
      });
  }
  let busiestDay: StoryStats["busiestDay"] = null;
  for (const v of perDay.values()) if (!busiestDay || v.count > busiestDay.count) busiestDay = v;

  // Reactions: an event counts toward the year it was *sent* (its day), the
  // same rule as the main leaderboard.
  const eventYear = (day: number) => dayToDate(data.day_zero, day).getUTCFullYear();
  const reactedAt = new Int32Array(n); // all-time reactions per timeline position
  let reactions = 0;
  let reactionsPrev = 0;
  const received = new Map<number, number>();
  const given = new Map<number, number>();
  const pair = new Map<string, number>();
  const byGlyph = new Map<number, Map<string, number>>();
  const downGot = new Map<number, number>();
  const downGave = new Map<number, number>();
  const perMsg = new Map<number, Map<string, number>>();
  for (const [day, reactor, author, kind, mi] of data.events) {
    reactedAt[data.messages[mi].i]++;
    const y = eventYear(day);
    if (y === Y - 1) reactionsPrev++;
    if (!want(y)) continue;
    reactions++;
    received.set(author, (received.get(author) || 0) + 1);
    given.set(reactor, (given.get(reactor) || 0) + 1);
    const k = `${reactor}>${author}`;
    pair.set(k, (pair.get(k) || 0) + 1);
    const glyph = data.kinds[kind].glyph;
    let g = byGlyph.get(reactor);
    if (!g) byGlyph.set(reactor, (g = new Map()));
    g.set(glyph, (g.get(glyph) || 0) + 1);
    if (glyph === "👎") {
      downGot.set(author, (downGot.get(author) || 0) + 1);
      downGave.set(reactor, (downGave.get(reactor) || 0) + 1);
    }
    // Message of the year: the message itself must be in scope too.
    if (inYear[data.messages[mi].i]) {
      let m = perMsg.get(mi);
      if (!m) perMsg.set(mi, (m = new Map()));
      m.set(glyph, (m.get(glyph) || 0) + 1);
    }
  }

  const people = data.people.map((p) => p.id);
  const rows = (m: Map<number, number>) =>
    people.map((pid) => ({ pid, value: m.get(pid) || 0 })).sort(desc);

  const avgMsgs = messages / Math.max(1, people.length);
  const minMsgs = Math.max(10, Math.min(MIN_MSGS, Math.round(avgMsgs / 4 / 5) * 5));
  const rate = people
    .filter((pid) => (msgsBy.get(pid) || 0) >= minMsgs)
    .map((pid) => ({
      pid,
      value: ((received.get(pid) || 0) / (msgsBy.get(pid) || 1)) * 100,
    }))
    .sort(desc);

  // Is anyone there: consecutive messages by one person with nobody else
  // speaking and nobody reacting. A reacted message ends the run (and isn't
  // part of one) — somebody engaged.
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let i = 0; i < n; i++) {
    const ok = inYear[i] && a[i] >= 0 && reactedAt[i] === 0;
    if (ok && cur && cur.pid === a[i]) {
      cur.n++;
      cur.end = times[i];
    } else {
      if (cur) runs.push(cur);
      cur = ok ? { pid: a[i], n: 1, start: times[i], end: times[i] } : null;
    }
  }
  if (cur) runs.push(cur);
  runs.sort((x, y) => y.n - x.n || x.start - y.start);

  // Scales with how many reactions each pair could share on average.
  const minPair = Math.max(4, Math.min(MIN_PAIR, Math.round(reactions / (people.length * (people.length - 1) / 2) / 2)));
  // One-sided pairs: each unordered pair once, from the bigger giver's side.
  const pairs: Pair[] = [];
  for (const x of people)
    for (const y of people) {
      if (x >= y) continue;
      const xy = pair.get(`${x}>${y}`) || 0;
      const yx = pair.get(`${y}>${x}`) || 0;
      if (xy + yx < minPair) continue;
      pairs.push(xy >= yx ? { from: x, to: y, gave: xy, got: yx } : { from: y, to: x, gave: yx, got: xy });
    }
  pairs.sort((p, q) => q.gave - q.got - (p.gave - p.got) || q.gave / Math.max(1, q.got) - p.gave / Math.max(1, p.got));

  const ratios = people
    .filter((pid) => (received.get(pid) || 0) > 0)
    .map((pid) => ({
      pid,
      value: (given.get(pid) || 0) / (received.get(pid) || 1),
      extra: `${given.get(pid) || 0} given · ${received.get(pid) || 0} received`,
    }))
    .sort(desc);

  const signatures: Signature[] = [];
  for (const pid of people) {
    const g = byGlyph.get(pid);
    if (!g) continue;
    let total = 0;
    let best: [string, number] = ["", 0];
    for (const [glyph, c] of g) {
      total += c;
      if (c > best[1]) best = [glyph, c];
    }
    signatures.push({ pid, glyph: best[0], share: best[1] / total, total });
  }
  signatures.sort((p, q) => q.share - p.share);

  // Ghost: each person's longest silence between two of their own messages in
  // scope, and how many messages the rest of the chat sent meanwhile.
  const ghosts: Ghost[] = [];
  {
    const last = new Map<number, { t: number; k: number }>();
    const best = new Map<number, Ghost>();
    let k = 0; // count of in-scope messages from people on the board so far
    for (let i = 0; i < n; i++) {
      if (!inYear[i] || a[i] < 0) continue;
      const p = a[i];
      const prev = last.get(p);
      if (prev) {
        const gap = times[i] - prev.t;
        const missed = k - prev.k - 1;
        const b = best.get(p);
        // Only silences while the chat kept talking count: a month when
        // nobody said anything isn't one person ghosting.
        if (missed >= (gap / 86400) * GHOST_MIN_PER_DAY && (!b || gap > b.days * 86400))
          best.set(p, { pid: p, days: gap / 86400, missed, from: prev.t });
      }
      last.set(p, { t: times[i], k });
      k++;
    }
    ghosts.push(...best.values());
    ghosts.sort((p, q) => q.days - p.days);
  }

  // Swipe-replies received in scope, and the single most-replied message.
  const repGot = new Map<number, number>();
  const perOrig = new Map<number, number>();
  for (const [rp, op] of data.timeline.rep) {
    if (!inYear[rp]) continue;
    const who = a[op];
    if (who >= 0 && a[rp] !== who) repGot.set(who, (repGot.get(who) || 0) + 1);
    perOrig.set(op, (perOrig.get(op) || 0) + 1);
  }
  let topThread: StoryStats["topThread"] = null;
  for (const [pos, c] of perOrig) if (!topThread || c > topThread.replies) topThread = { pos, replies: c, index: null };
  if (topThread) {
    const idx = data.messages.findIndex((m) => m.i === topThread!.pos);
    topThread.index = idx >= 0 ? idx : null;
  }

  // Cold streak: most consecutive own messages with zero reactions, per person.
  const cold: StoryStats["cold"] = [];
  {
    const st = new Map<number, Run & { total: number }>();
    const running = new Map<number, Run>();
    for (let i = 0; i < n; i++) {
      if (!inYear[i] || a[i] < 0) continue;
      const p = a[i];
      let b = st.get(p);
      if (!b) st.set(p, (b = { pid: p, n: 0, start: 0, end: 0, total: 0 }));
      b.total++;
      if (reactedAt[i]) {
        running.delete(p);
        continue;
      }
      let r = running.get(p);
      if (!r) running.set(p, (r = { pid: p, n: 0, start: times[i], end: times[i] }));
      r.n++;
      r.end = times[i];
      if (r.n > b.n) Object.assign(b, { n: r.n, start: r.start, end: r.end });
    }
    cold.push(...st.values());
    cold.sort((p, q) => q.n - p.n);
  }

  let moty: StoryStats["moty"] = null;
  for (const [mi, g] of [...perMsg].sort((p, q) => p[0] - q[0])) {
    const msg = data.messages[mi];
    if (!msg.t && !msg.m) continue;
    const count = [...g.values()].reduce((x, y) => x + y, 0);
    const glyphs = [...g.entries()].sort((p, q) => q[1] - p[1]);
    if (!moty || count > moty.count)
      moty = { index: mi, count, ties: 0, glyphs, tied: [{ index: mi, glyphs }] };
    else if (count === moty.count) {
      moty.ties++;
      moty.tied.push({ index: mi, glyphs });
    }
  }

  return {
    scope,
    label: scope === "all" ? "all time" : String(scope),
    firstTime,
    days: Math.max(1, (lastTime - firstTime) / 86400),
    years: [...perYear.entries()].sort((p, q) => p[0] - q[0]),
    sent: rows(msgsBy),
    given: rows(given),
    pairMap: pair,
    messages,
    messagesPrev,
    reactions,
    reactionsPrev,
    busiestDay,
    received: rows(received),
    rate,
    minMsgs,
    msgsBy,
    anyoneThere: runs.slice(0, 5),
    pairs,
    ratios,
    signatures,
    ghosts,
    replied: rows(repGot),
    topThread,
    thumbsDown: rows(downGot),
    thumbsDownGiven: rows(downGave),
    cold,
    moty,
  };
}
