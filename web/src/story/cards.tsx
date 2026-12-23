import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadTranscript } from "../context";
import type { Data, ExtrasScope } from "../types";
import { colorOf } from "../sections";
import { hasIgnored, obitCard, quizCard, silenceCard, weekendCard } from "./extras";
import { startsInYear, storyStats, YEAR, type Row, type Scope, type StoryStats } from "./stats";

/** Everything a card needs to draw itself. */
export type CardCtx = {
  data: Data;
  me: number | null;
  scope: Scope;
  name: (pid: number) => string;
  setMe: (pid: number) => void;
  setScope: (scope: Scope) => void;
  next: () => void;
  replay: () => void;
  close: () => void;
  openMessage: (index: number) => void;
  openThread: (pos: number) => void;
  /** Opens the chat at a timeline position. */
  openAt: (pos: number) => void;
};

export type Card = {
  id: string;
  /** Series slot that tints the background. */
  hue: number;
  /** Waits for a tap instead of auto-advancing (choices, the last card). */
  hold?: boolean;
  /** Time on screen, when it needs longer than the usual. */
  ms?: number;
  /** Only shown once the viewer has said who they are. */
  needsMe?: boolean;
  render: (c: CardCtx) => ReactNode;
};

// ------------------------------------------------------------------ helpers

const fmtN = (v: number) => v.toLocaleString("en-US");
const fmtDate = (t: number) =>
  new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fmtDateY = (t: number) =>
  new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function fmtSpan(seconds: number) {
  const m = Math.round(seconds / 60);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  const h = seconds / 3600;
  return h < 24 ? `${h.toFixed(h < 10 ? 1 : 0)} hours` : `${(h / 24).toFixed(1)} days`;
}

function pctChange(now: number, prev: number) {
  return prev ? Math.round(((now - prev) / prev) * 100) : null;
}

function Who({ pid, c }: { pid: number; c: CardCtx }) {
  return (
    <span className="st-who">
      <i className="dot" style={{ background: colorOf(pid) }} />
      {c.name(pid)}
      {c.me === pid && <span className="st-you">you</span>}
    </span>
  );
}

/**
 * A list that shows everyone and scrolls on its own when it's taller than its
 * share of the card. A fade at the bottom edge says there's more below.
 */
function ScrollList({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLOListElement>(null);
  const [more, setMore] = useState(false);
  const check = useCallback(() => {
    const el = ref.current;
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  }, []);
  useLayoutEffect(check, [check, children]);
  return (
    <>
      <ol ref={ref} className={`${className} st-scroll${more ? " more" : ""}`} onScroll={check}>
        {children}
      </ol>
      {/* Kept in the layout when hidden so the card doesn't jump at the end. */}
      <button
        className={`st-more${more ? "" : " gone"}`}
        aria-hidden={!more}
        tabIndex={more ? 0 : -1}
        onClick={() => ref.current?.scrollBy({ top: ref.current.clientHeight * 0.7, behavior: "smooth" })}
      >
        ↓ more
      </button>
    </>
  );
}

/** A ranked list of everyone, with bars scaled to the leader. */
function Bars({ rows, c, fmt = fmtN }: { rows: Row[]; c: CardCtx; fmt?: (v: number) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => r.value));
  return (
    <ScrollList className="st-bars">
      {rows.map((r, k) => (
        <li key={r.pid} className={c.me === r.pid ? "me" : undefined}>
          <span className="st-who-rank">
            <span className="st-rank">#{k + 1}</span>
            <Who pid={r.pid} c={c} />
          </span>
          <span className="st-val">{fmt(r.value)}</span>
          <span className="st-bar">
            <span style={{ width: `${(r.value / max) * 100}%`, background: colorOf(r.pid) }} />
          </span>
        </li>
      ))}
    </ScrollList>
  );
}

/** "You: #4 of 7, with 352" under a ranked card, when the viewer said who they are. */
function YouLine({ rows, c, fmt = fmtN }: { rows: Row[]; c: CardCtx; fmt?: (v: number) => string }) {
  if (c.me === null) return null;
  const i = rows.findIndex((r) => r.pid === c.me);
  if (i < 0) return null;
  return (
    <p className="st-youline">
      You: #{i + 1} of {rows.length}, with {fmt(rows[i].value)}
    </p>
  );
}

/** A year this far down on the last one is "dead"; this far up, "go outside". */
const DEAD_PCT = 20;

/**
 * Signature moves is hidden for now — it didn't land for this chat. Kept, not
 * deleted: it may come back for the bigger group chat.
 */
const SHOW_SIGNATURES = false;

/** "Is anyone there" needs its top run to span at least this long. */
const ANYONE_MIN_SPAN_S = 5 * 60;

const rankOf = (rows: Row[], pid: number) => rows.findIndex((r) => r.pid === pid) + 1;
const lastOf = <T,>(xs: T[]) => xs[xs.length - 1];

// ------------------------------------------------------------------ cards

export function buildCards(data: Data, scope: Scope): Card[] {
  const s = storyStats(data, scope);
  const x = data.extras;
  const all = scope === "all";
  // A chat that began this year has no "all time" to offer.
  const oneYear = startsInYear(data);
  const cards: Card[] = [
    oneYear
      ? {
          id: "intro",
          hue: 1,
          render: (c: CardCtx) => (
            <div className="st-center">
              <div className="st-emoji" aria-hidden="true">{c.data.emoji || "😼"}</div>
              <p className="st-kicker">Wrapped {YEAR}</p>
              <h2 className="st-title">{c.data.title}</h2>
            </div>
          ),
        }
      : {
      id: "intro",
      hue: 1,
      hold: true,
      render: (c: CardCtx) => (
        <div className="st-center">
          <div className="st-emoji" aria-hidden="true">{c.data.emoji || "😼"}</div>
          <p className="st-kicker">Wrapped {YEAR}</p>
          <h2 className="st-title">{c.data.title}</h2>
          <p className="st-sub">How far back do you want to go?</p>
          <div className="st-scope">
            {([YEAR, "all"] as Scope[]).map((v) => (
              <button
                key={String(v)}
                aria-pressed={c.scope === v}
                onClick={() => {
                  c.setScope(v);
                  c.next();
                }}
              >
                {v === "all" ? "All time" : v}
              </button>
            ))}
          </div>
        </div>
      ),
    },
    {
      id: "picker",
      hue: 7,
      hold: true,
      render: (c) => (
        <div>
          <p className="st-kicker">Before we start</p>
          <h2 className="st-title">Who are you?</h2>
          <div className="st-pick">
            {c.data.people.map((p) => (
              <button
                key={p.id}
                aria-pressed={c.me === p.id}
                onClick={() => {
                  c.setMe(p.id);
                  c.next();
                }}
              >
                <i className="dot" style={{ background: colorOf(p.id) }} />
                {p.name}
              </button>
            ))}
          </div>
        </div>
      ),
    },
    {
      id: "volume",
      hue: 3,
      render: () => (all ? <VolumeAll s={s} /> : <VolumeYear s={s} />),
    },
    {
      id: "received",
      hue: 4,
      render: (c) => {
        const top = s.received[0];
        const low = lastOf(s.received);
        return (
          <div>
            <p className="st-kicker">Most reactions received</p>
            <h2 className="st-title">
              {c.name(top.pid)} got {fmtN(top.value)}
            </h2>
            {(s.msgsBy.get(top.pid) ?? 0) > 0 && (
              <p className="st-sub">
                About one for every{" "}
                {((s.msgsBy.get(top.pid) ?? 0) / top.value).toFixed(1)} messages sent.
              </p>
            )}
            <Bars rows={s.received} c={c} />
            <p className="st-foot">
              {c.name(low.pid)} brings up the rear with {fmtN(low.value)}. Tough crowd.
            </p>
            <YouLine rows={s.received} c={c} />
          </div>
        );
      },
    },
    {
      id: "rate",
      hue: 2,
      render: (c) => {
        const f = (v: number) => v.toFixed(1);
        const low = lastOf(s.rate);
        return (
          <div>
            <p className="st-kicker">Best hit rate</p>
            <h2 className="st-title">
              {c.name(s.rate[0].pid)} gets {f(s.rate[0].value)} reactions per 100 messages
            </h2>
            <p className="st-sub">
              Volume isn't everything. Quality over quantity. {c.name(low.pid)} ({f(low.value)}) is
              mostly sending messages into the void.
            </p>
            <Bars rows={s.rate} c={c} fmt={f} />
            <YouLine rows={s.rate} c={c} fmt={f} />
            <p className="st-foot">Only counts people with at least {s.minMsgs} messages.</p>
          </div>
        );
      },
    },
    {
      id: "anyone",
      hue: 7,
      render: (c) => {
        const top = s.anyoneThere[0];
        return (
          <div>
            <p className="st-kicker">Is anyone there?</p>
            <h2 className="st-title">
              {c.name(top.pid)} sent {top.n} messages in a row. Nobody answered. Nobody even
              pity-reacted.
            </h2>
            <p className="st-sub">Longest runs with no reply and no reaction.</p>
            <ol className="st-list">
              {s.anyoneThere.map((r, i) => (
                <li key={i} className={c.me === r.pid ? "me" : undefined}>
                  <Who pid={r.pid} c={c} />
                  <span>
                    {r.n} in a row · {fmtSpan(r.end - r.start)} ·{" "}
                    {all ? fmtDateY(r.start) : fmtDate(r.start)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        );
      },
    },
    {
      id: "onesided",
      hue: 5,
      render: (c) => {
        const top = s.pairs[0];
        return (
          <div>
            <p className="st-kicker">One-sided glazing</p>
            <h2 className="st-title">
              {c.name(top.from)} reacted to {c.name(top.to)} {top.gave} times. Got {top.got} back.
            </h2>
            <p className="st-sub">The biggest gaps between reactions given and reactions received.</p>
            <ol className="st-list">
              {s.pairs.slice(0, 4).map((p) => (
                <li
                  key={`${p.from}-${p.to}`}
                  className={c.me === p.from || c.me === p.to ? "me" : undefined}
                >
                  <span className="st-pair">
                    <Who pid={p.from} c={c} /> → <Who pid={p.to} c={c} />
                  </span>
                  <span>
                    {p.gave} given · {p.got} received back
                  </span>
                </li>
              ))}
            </ol>
          </div>
        );
      },
    },
    {
      id: "signatures",
      hue: 1,
      render: (c) => {
        const top = s.signatures[0];
        return (
          <div>
            <p className="st-kicker">Signature moves</p>
            <h2 className="st-title">
              {c.name(top.pid)} used {top.glyph} for {Math.round(top.share * 100)}% of their
              reactions
            </h2>
            <ol className="st-sig">
              {s.signatures.map((g) => (
                <li key={g.pid} className={c.me === g.pid ? "me" : undefined}>
                  <span className="st-glyph">{g.glyph}</span>
                  <Who pid={g.pid} c={c} />
                  <span className="st-val">
                    {Math.round(g.share * 100)}% of {fmtN(g.total)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        );
      },
    },
    {
      id: "ghost",
      hue: 6,
      render: (c) => {
        const top = s.ghosts[0];
        return (
          <div>
            <p className="st-kicker">👻 Ghost of {all ? "all time" : "the year"}</p>
            <h2 className="st-title">
              {c.name(top.pid)} vanished for {top.days.toFixed(1)} days
            </h2>
            <p className="st-sub">
              Starting {all ? fmtDateY(top.from) : fmtDate(top.from)}. Missed{" "}
              {fmtN(top.missed)} messages. No one noticed.
            </p>
            <ScrollList className="st-list">
              {s.ghosts.slice(1).map((g) => (
                <li key={g.pid} className={c.me === g.pid ? "me" : undefined}>
                  <Who pid={g.pid} c={c} />
                  <span>
                    {g.days.toFixed(1)} days · {fmtN(g.missed)} missed
                  </span>
                </li>
              ))}
            </ScrollList>
          </div>
        );
      },
    },
    {
      id: "replied",
      hue: 3,
      render: (c) => {
        const top = s.replied[0];
        return (
          <div>
            <p className="st-kicker">Most replied to</p>
            <h2 className="st-title">
              {c.name(top.pid)} got {fmtN(top.value)} swipe-replies
            </h2>
            <Bars rows={s.replied} c={c} />
            {s.topThread && <ThreadQuote c={c} pos={s.topThread.pos} replies={s.topThread.replies} />}
          </div>
        );
      },
    },
    {
      id: "ratioed",
      hue: 2,
      render: (c) => {
        const giver = s.thumbsDownGiven[0];
        const top = s.thumbsDown[0];
        return (
          <div>
            <p className="st-kicker">Ratioed 👎</p>
            <h2 className="st-title">
              {c.name(top.pid)} took {top.value} thumbs-downs
            </h2>
            <Bars rows={s.thumbsDown} c={c} />
            {giver && giver.value > 0 && (
              <p className="st-foot">
                Most 👎 handed out: {c.name(giver.pid)}, {giver.value}.{" "}
                {all ? "Hater." : "Hater of the year."}
              </p>
            )}
          </div>
        );
      },
    },
    {
      id: "ratios",
      hue: 4,
      render: (c) => {
        const f = (v: number) => `${v.toFixed(2)}×`;
        const top = s.ratios[0];
        const low = lastOf(s.ratios);
        return (
          <div>
            <p className="st-kicker">Givers vs takers</p>
            <h2 className="st-title">
              {c.name(top.pid)} gives {f(top.value)} what they get. {c.name(low.pid)}:{" "}
              {f(low.value)}.
            </h2>
            <p className="st-sub">Reactions given for every reaction received.</p>
            <Bars rows={s.ratios} c={c} fmt={f} />
          </div>
        );
      },
    },
    {
      id: "cold",
      hue: 1,
      render: (c) => {
        const top = s.cold[0];
        return (
          <div>
            <p className="st-kicker">Cold streak 🥶</p>
            <h2 className="st-title">
              {c.name(top.pid)} sent {top.n} straight messages without a single reaction
            </h2>
            <p className="st-sub">
              {all ? fmtDateY(top.start) : fmtDate(top.start)} to{" "}
              {all ? fmtDateY(top.end) : fmtDate(top.end)}. Everyone's longest dry spell:
            </p>
            <Bars rows={s.cold.map((r) => ({ pid: r.pid, value: r.n }))} c={c} />
          </div>
        );
      },
    },
    {
      id: "recap",
      hue: 5,
      needsMe: true,
      render: (c) => (c.me === null ? null : <Recap s={s} c={c} me={c.me} />),
    },
  ];

  // A quiet chat (or a different one) can leave a card with nothing to say.
  // Thin data gets skipped rather than shown as a silly headline.
  const has: Record<string, boolean> = {
    received: (s.received[0]?.value ?? 0) > 0,
    rate: s.rate.length >= 3,
    // A burst sent inside a minute or two isn't being ignored, just fast typing.
    anyone:
      (s.anyoneThere[0]?.n ?? 0) >= 4 &&
      s.anyoneThere[0].end - s.anyoneThere[0].start >= ANYONE_MIN_SPAN_S,
    onesided: s.pairs.length > 0 && s.pairs[0].gave - s.pairs[0].got >= 3,
    signatures: SHOW_SIGNATURES && s.signatures.length > 0,
    ghost: (s.ghosts[0]?.days ?? 0) >= 3,
    replied: (s.replied[0]?.value ?? 0) >= 3,
    ratioed: (s.thumbsDown[0]?.value ?? 0) >= 2,
    ratios: s.ratios.length > 1,
    cold: (s.cold[0]?.n ?? 0) >= 5,
  };
  const kept = cards.filter((c) => has[c.id] ?? true);

  // Cards from the exporter's text facts, each slotted after a neighbour that
  // may itself have been skipped, in which case it goes before the recap.
  const slot = (card: Card | null, after?: string) => {
    if (!card) return;
    const k = after ? kept.findIndex((c) => c.id === after) : -1;
    const recap = kept.findIndex((c) => c.id === "recap");
    kept.splice(k >= 0 ? k + 1 : recap, 0, card);
  };
  if (x) {
    slot(rentFreeCard(x[all ? "all" : "year"]), "rate");
    slot(leftOnReadCard(x[all ? "all" : "year"]), "ratioed");
    if (!all) {
      slot(weekendCard(x), "volume");
      slot(silenceCard(x), "ghost");
      slot(obitCard(x), "cold");
    }
    slot(quizCard(data, x));
  }

  // Message of the year is always the finale.
  if (s.moty) {
    const m = s.moty;
    kept.push({
      id: "moty",
      hue: 4,
      hold: true,
      render: (c) => {
        const where = all ? "in this chat, ever" : `in ${s.label}`;
        const shown = m.tied.slice(0, MOTY_MAX);
        // A tie shows every winner, each its own way into the chat.
        if (shown.length > 1) {
          const ways = ["", "", "two", "three", "four", "five"][m.tied.length] ?? String(m.tied.length);
          return (
            <div>
              <p className="st-kicker">Messages of {all ? "all time" : "the year"}</p>
              <p className="st-lead">
                {m.count} reactions each. A {ways}-way tie for the most {where}.
                {m.tied.length > shown.length ? ` First ${shown.length} shown.` : ""}
              </p>
              <div className="st-msgs">
                {shown.map((w) => (
                  <MotyMessage key={w.index} c={c} index={w.index} glyphs={w.glyphs} compact />
                ))}
              </div>
              <div className="st-actions left">
                <button className="st-btn ghost" onClick={c.replay}>
                  Watch again
                </button>
              </div>
            </div>
          );
        }
        const msg = c.data.messages[m.index];
        return (
          <div>
            <p className="st-kicker">Message of {all ? "all time" : "the year"}</p>
            <MotyMessage c={c} index={m.index} glyphs={m.glyphs} />
            {/* A hand-written line from config.json replaces the count, only
                while the message it was written for is still the winner. */}
            <p className="st-lead">
              {c.data.moty_line && msg.t?.startsWith(c.data.moty_line.match)
                ? c.data.moty_line.line
                : `${m.count} reactions, more than anything else anyone sent ${where}.`}
            </p>
            <div className="st-actions left">
              <button className="st-btn ghost" onClick={c.replay}>
                Watch again
              </button>
            </div>
          </div>
        );
      },
    });
  }

  return kept;
}

// ------------------------------------------------------------------ message of the year

/** At most this many tied winners share the last card. */
const MOTY_MAX = 3;

/** One winning message. The whole block opens it in the chat. */
function MotyMessage({
  c,
  index,
  glyphs,
  compact = false,
}: {
  c: CardCtx;
  index: number;
  glyphs: [string, number][];
  compact?: boolean;
}) {
  const msg = c.data.messages[index];
  return (
    <button className={`st-msg tap${compact ? " sm" : ""}`} onClick={() => c.openMessage(index)}>
      {msg.m && <img src={`media/${msg.m}`} alt="" />}
      {/* Plain text: a link inside the button would fight the tap. */}
      {msg.t && <div className="st-msgtext">{msg.t}</div>}
      <div className="st-msgmeta">
        <Who pid={msg.a} c={c} />
        <span>{glyphs.slice(0, 4).map(([g, n]) => `${g}${n > 1 ? ` ${n}` : ""}`).join("  ")}</span>
      </div>
      <span className="st-open">See it in the chat ›</span>
    </button>
  );
}

// ------------------------------------------------------------------ from message text

function rentFreeCard(x: ExtrasScope): Card | null {
  const [top] = x.named;
  if (!top || top[1] < 10) return null;
  const [pid, count, fan, times] = top;
  return {
    id: "rentfree",
    hue: 7,
    render: (c) => (
      <div>
        <p className="st-kicker">Rent free</p>
        <h2 className="st-title">
          {c.name(pid)} came up in {fmtN(count)} messages
        </h2>
        <p className="st-sub">
          {c.name(fan)} is responsible for {fmtN(times)} of them.
        </p>
        <Bars rows={x.named.map(([p, n]) => ({ pid: p, value: n }))} c={c} />
        <p className="st-foot">Messages by everyone else that say their name or nickname.</p>
      </div>
    ),
  };
}

function leftOnReadCard(x: ExtrasScope): Card | null {
  const q = x.asks;
  if (!q || !hasIgnored(q)) return null;
  const worst = [...q.ignored].sort((a, b) => b.wait - a.wait);
  return {
    id: "leftonread",
    ms: 15000,
    hue: 5,
    render: (c) => (
      <div>
        <p className="st-kicker">Left on read</p>
        <h2 className="st-title">
          {c.name(q.pid)} asked the chat something {q.asked} times. {q.ignored.length} times, not one
          person replied.
        </h2>
        <p className="st-sub">Not within the hour, anyway. All {q.ignored.length}:</p>
        <ScrollList className="st-list">
          {worst.map((m) => (
            <li key={m.i}>
              <span className="st-said">“{m.t}”</span>
              <span>{fmtSpan(m.wait)} of nothing</span>
            </li>
          ))}
        </ScrollList>
      </div>
    ),
  };
}

// ------------------------------------------------------------------ thread

/**
 * The most-replied message, in full. Its text comes from the chat transcript
 * (the same lazy file the context popup uses): the message may never have been
 * reacted to, so it isn't in data.messages, and those are clipped anyway.
 */
function ThreadQuote({ c, pos, replies }: { c: CardCtx; pos: number; replies: number }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadTranscript(c.data.slug).then(
      (tr) => live && setText(tr.t[pos] ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [c.data.slug, pos]);
  const author = c.data.timeline.a[pos];
  return (
    <button className="st-quote tap" onClick={() => c.openThread(pos)}>
      <p className="st-quote-label">
        Biggest thread: {replies} replies to {author >= 0 ? c.name(author) : "someone"}
      </p>
      <p className="st-quote-text">{text ?? "…"}</p>
      <span className="st-open">Open the full thread ›</span>
    </button>
  );
}

// ------------------------------------------------------------------ volume

function VolumeYear({ s }: { s: StoryStats }) {
  const mc = pctChange(s.messages, s.messagesPrev);
  const rc = pctChange(s.reactions, s.reactionsPrev);
  const year = Number(s.scope);
  return (
    <div>
      <p className="st-kicker">{s.label} in numbers</p>
      <div className="st-big">{fmtN(s.messages)}</div>
      <p className="st-lead">
        {/* No previous year to compare with: say when it started instead. */}
        {s.messagesPrev === 0 && new Date(s.firstTime * 1000).getMonth() > 0
          ? `messages since ${fmtDate(s.firstTime)}. That's ${Math.round(s.messages / s.days)} a day.`
          : "messages."}{" "}
        {mc === null
          ? ""
          : mc < 0
            ? `Down ${-mc}% from ${year - 1}.`
            : `Up ${mc}% from ${year - 1}.`}
        {mc !== null && Math.abs(mc) >= DEAD_PCT && (
          <span className="st-quip">{mc < 0 ? "This chat is dead." : "Go outside."}</span>
        )}
      </p>
      <div className="st-big sm">{fmtN(s.reactions)}</div>
      <p className="st-lead">
        reactions.{" "}
        {rc === null
          ? ""
          : rc < 0
            ? `Down ${-rc}% from ${year - 1}.`
            : `Up ${rc}% from ${year - 1}.`}
      </p>
      {s.busiestDay && (
        <p className="st-foot">
          Busiest day: {fmtDate(s.busiestDay.date)}, with {fmtN(s.busiestDay.count)} messages.
        </p>
      )}
    </div>
  );
}

function VolumeAll({ s }: { s: StoryStats }) {
  const max = Math.max(1, ...s.years.map(([, v]) => v));
  return (
    <div>
      <p className="st-kicker">All time in numbers</p>
      <div className="st-big">{fmtN(s.messages)}</div>
      <p className="st-lead">
        messages since {fmtDateY(s.firstTime)}. That's {Math.round(s.messages / s.days)} a day.
      </p>
      <div className="st-big sm">{fmtN(s.reactions)}</div>
      <p className="st-lead">reactions handed out.</p>
      <ol className="st-years">
        {s.years.map(([y, v]) => (
          <li key={y}>
            <span>{y}</span>
            <span className="st-val">{fmtN(v)}</span>
            <span className="st-bar">
              <span style={{ width: `${(v / max) * 100}%`, background: "var(--hue)" }} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ------------------------------------------------------------------ recap

function Recap({ s, c, me }: { s: StoryStats; c: CardCtx; me: number }) {
  const sent = s.msgsBy.get(me) || 0;
  const got = s.received.find((r) => r.pid === me)?.value ?? 0;
  const gave = s.given.find((r) => r.pid === me)?.value ?? 0;
  const ratio = got ? gave / got : 0;
  const sig = s.signatures.find((g) => g.pid === me);
  const cold = s.cold.find((r) => r.pid === me);
  const downs = s.thumbsDown.find((r) => r.pid === me)?.value ?? 0;
  const others = c.data.people.map((p) => p.id).filter((p) => p !== me);
  const best = (key: (o: number) => string) =>
    others
      .map((o) => ({ o, n: s.pairMap.get(key(o)) || 0 }))
      .sort((x, y) => y.n - x.n)[0];
  const fan = best((o) => `${o}>${me}`);
  const crush = best((o) => `${me}>${o}`);

  const verdict =
    ratio > 1.3
      ? "You give way more than you get. Have some self-respect."
      : ratio > 0 && ratio < 0.8
        ? "You take way more than you give. React to someone else's stuff for once."
        : "Perfectly balanced, as all things should be. Boring, though.";

  const rows: [string, ReactNode][] = [
    ["Messages sent", <>{fmtN(sent)} <em>#{rankOf(s.sent, me)}</em></>],
    ["Reactions received", <>{fmtN(got)} <em>#{rankOf(s.received, me)}</em></>],
    ["Reactions given", <>{fmtN(gave)} <em>#{rankOf(s.given, me)}</em></>],
  ];
  if (sig) rows.push(["Go-to reaction", <>{sig.glyph} {Math.round(sig.share * 100)}%</>]);
  if (fan?.n) rows.push(["Biggest fan", <>{c.name(fan.o)} · {fan.n}</>]);
  if (crush?.n) rows.push(["You glaze", <>{c.name(crush.o)} · {crush.n}</>]);
  if (cold) rows.push(["Longest cold streak", <>{cold.n} messages</>]);
  rows.push(["Thumbs-downs taken", <>{downs}</>]);

  return (
    <div>
      <p className="st-kicker">Your {s.label}</p>
      <h2 className="st-title">{c.name(me)}, here's the damage.</h2>
      <dl className="st-recap">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="st-foot">{verdict}</p>
    </div>
  );
}
