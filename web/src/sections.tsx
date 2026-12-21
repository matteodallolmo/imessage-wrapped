import { useState } from "react";
import type { Data, Kind, Message, Metric } from "./types";
import type { Totals } from "./compute";
import { formatDayShort, topMessages } from "./compute";

/**
 * Two lightness tiers of the same seven validated hues — 14 slots, which is
 * plenty for a normal group chat. Past 14 it wraps; a third tier was measured
 * against the CVD/contrast checks and fails at every lightness, so wrapping is
 * the honest ceiling. Harmless in practice: every mark using a series color
 * sits beside the person's name, so color is redundant identity, not the only
 * cue.
 */
export const SERIES = [
  "var(--s1)",
  "var(--s2)",
  "var(--s3)",
  "var(--s4)",
  "var(--s5)",
  "var(--s6)",
  "var(--s7)",
  "var(--s8)",
  "var(--s9)",
  "var(--s10)",
  "var(--s11)",
  "var(--s12)",
  "var(--s13)",
  "var(--s14)",
];

/** Color follows the person, never their current rank — filtering never repaints. */
export const colorOf = (personId: number) => SERIES[personId % SERIES.length];

const initial = (name: string) => name.trim()[0]?.toUpperCase() ?? "?";

const kindLabel = (k: Kind) => (k.tapback ? k.label : k.glyph);

function metricValue(t: Totals, metric: Metric, id: number) {
  if (metric === "received") return t.received[id];
  if (metric === "given") return t.given[id];
  return t.rate[id];
}

/** In a short window nobody has hundreds of messages, so the bar scales. */
function rateFloor(t: Totals) {
  const total = t.messages.reduce((a, b) => a + b, 0);
  return Math.max(10, Math.round(total * 0.03));
}

// ------------------------------------------------------------------ podium

export function Podium({
  data,
  totals,
  metric,
}: {
  data: Data;
  totals: Totals;
  metric: Metric;
}) {
  const floor = rateFloor(totals);
  const ranked = data.people
    .filter((p) => metric !== "rate" || totals.messages[p.id] >= floor)
    .map((p) => ({ p, v: metricValue(totals, metric, p.id) }))
    .filter((r) => r.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3);

  if (ranked.length < 3) return null;

  const order = [ranked[1], ranked[0], ranked[2]];
  const place = ["second", "first", "third"];
  const unit =
    metric === "rate" ? "per 100 msgs" : metric === "given" ? "given" : "received";

  return (
    <section className="card">
      <h2>Podium</h2>
      <p className="sub">
        Top three by {metric === "rate" ? "reaction rate" : metric === "given" ? "reactions given" : "reactions received"} in this window.
      </p>
      <div className="podium">
        {order.map((r, i) => (
          <div className={`pod ${place[i]}`} key={r.p.id}>
            <div className="avatar" style={{ background: colorOf(r.p.id) }}>
              {initial(r.p.name)}
            </div>
            <div className="who">{r.p.name}</div>
            <div className="val">
              {metric === "rate" ? r.v.toFixed(1) : r.v.toLocaleString("en-US")}
            </div>
            <div className="unit">{unit}</div>
            <div
              className="plinth"
              style={{
                background: `color-mix(in srgb, ${colorOf(r.p.id)} 20%, var(--surface-2))`,
              }}
            >
              {i === 1 ? 1 : i === 0 ? 2 : 3}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ leaderboard

export function Leaderboard({
  data,
  totals,
  metric,
  setMetric,
}: {
  data: Data;
  totals: Totals;
  metric: Metric;
  setMetric: (m: Metric) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const floor = rateFloor(totals);

  const rows = data.people
    .map((p) => {
      const qualified = metric !== "rate" || totals.messages[p.id] >= floor;
      return { p, v: qualified ? metricValue(totals, metric, p.id) : -1, qualified };
    })
    .sort((a, b) => b.v - a.v);

  const max = Math.max(...rows.map((r) => r.v), 1);
  const anyExcluded = rows.some((r) => !r.qualified);
  // "Rate" is received-per-message, so its numerator is the received breakdown.
  const breakdown =
    metric === "given" ? totals.givenByKind : totals.receivedByKind;

  return (
    <section className="card">
      <h2>Leaderboard</h2>
      <p className="sub">
        {metric === "received"
          ? "Total reactions each person's messages received."
          : metric === "rate"
            ? "Reactions received per 100 messages sent — corrects for how much people talk."
            : "Reactions each person handed out."}{" "}
        Tap a row for the breakdown.
      </p>

      <div className="segmented" style={{ marginBottom: 16 }}>
        {(
          [
            ["received", "Received"],
            ["rate", "Per 100 msgs"],
            ["given", "Given"],
          ] as [Metric, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            aria-pressed={metric === id}
            onClick={() => setMetric(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="bars">
        {rows.map(({ p, v, qualified }) => (
          <div key={p.id}>
            <button
              className="barrow"
              onClick={() => setOpen(open === p.id ? null : p.id)}
              aria-expanded={open === p.id}
            >
              <div className="barhead">
                <span className="barname">
                  <i className="dot" style={{ background: colorOf(p.id) }} />
                  {p.name}
                </span>
                <span className="barval">
                  {!qualified
                    ? "—"
                    : metric === "rate"
                      ? v.toFixed(1)
                      : v.toLocaleString("en-US")}
                  {qualified && metric === "rate" && <small>/100</small>}
                  {qualified && metric !== "rate" && (
                    <small>
                      {totals.messages[p.id].toLocaleString("en-US")} msgs
                    </small>
                  )}
                </span>
              </div>
              <div className="bartrack">
                <div
                  className="barfill"
                  style={{
                    width: `${qualified ? Math.max(0, (v / max) * 100) : 0}%`,
                    background: colorOf(p.id),
                  }}
                />
              </div>
            </button>
            {open === p.id && (
              <div className="barkinds">
                {/* Must follow the metric. "Given" counts by reactor, the other
                    two by author — showing the received breakdown under a
                    given bar made the row disagree with its own number. */}
                {breakdown[p.id]
                  .map((c, kindId) => ({ c, kindId }))
                  .filter((x) => x.c > 0)
                  .sort((a, b) => b.c - a.c)
                  .map(({ c, kindId }) => (
                    <span key={kindId}>
                      {data.kinds[kindId].glyph} {c}
                    </span>
                  ))}
                {breakdown[p.id].every((c) => c === 0) && (
                  <span>
                    No reactions {metric === "given" ? "given" : "received"} in
                    this window.
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {metric === "rate" && anyExcluded && (
        <p className="sub" style={{ margin: "14px 0 0" }}>
          Shown as — : fewer than {floor.toLocaleString("en-US")} messages in this window,
          too few for a meaningful rate.
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ hall of fame

/**
 * Turn bare URLs in message text into tappable links. The ellipsis is excluded
 * from the character class so the export's 280-char truncation marker never
 * gets swallowed into an href.
 */
const URL_RE = /(https?:\/\/[^\s<>"'…]+|www\.[^\s<>"'…]+)/gi;

/** Trailing sentence punctuation is almost never part of the URL. */
function splitUrl(raw: string) {
  const stripped = raw.replace(/[.,;:!?)\]}>]+$/, "");
  return {
    href: stripped.startsWith("http") ? stripped : `https://${stripped}`,
    suffix: raw.slice(stripped.length),
  };
}

function prettyUrl(href: string) {
  try {
    const u = new URL(href.startsWith("http") ? href : `https://${href}`);
    const tail = (u.pathname + u.search).replace(/\/$/, "");
    const host = u.hostname.replace(/^www\./, "");
    return tail.length > 1 && host.length + tail.length < 42
      ? host + tail
      : host;
  } catch {
    return href;
  }
}

export function Linkified({ text }: { text: string }) {
  // split() on a capturing group puts the matches at odd indices — that
  // positional check is the match test, so no stateful .test() on a /g regex.
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <span key={i}>{part}</span>;
        const { href, suffix } = splitUrl(part);
        return (
          <span key={i}>
            <a
              className="msglink"
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              {prettyUrl(href)}
            </a>
            {suffix}
          </span>
        );
      })}
    </>
  );
}

/**
 * A reacted photo or video. The box is sized from the exported dimensions so
 * the row doesn't reflow when the image arrives — every one of these is below
 * the fold on a phone, so they all load lazily.
 */
function Thumb({ msg }: { msg: Message }) {
  const ratio = msg.mw && msg.mh ? `${msg.mw} / ${msg.mh}` : "4 / 3";
  return (
    <div className="hofmedia" style={{ aspectRatio: ratio }}>
      <img src={`media/${msg.m}`} alt="" loading="lazy" decoding="async" />
      {msg.mv ? <span className="hofplay" aria-hidden="true" /> : null}
      <span className="hofmediatag">
        {msg.mv ? "Video" : "Photo"}
        {msg.mn ? ` · +${msg.mn}` : ""}
      </span>
    </div>
  );
}

export function HallOfFame({
  data,
  totals,
  onOpen,
}: {
  data: Data;
  totals: Totals;
  onOpen: (messageIndex: number) => void;
}) {
  // Text or a thumbnail is enough to earn a slot. Media the export couldn't
  // render (audio, files, unsent) still counts toward every leaderboard total —
  // it just gets skipped here and the next showable message moves up.
  const top = topMessages(
    totals.events,
    10,
    (i) => !!(data.messages[i].t || data.messages[i].m),
    (i) => !!data.messages[i].m,
  );
  const names = Object.fromEntries(data.people.map((p) => [p.id, p.name]));

  return (
    <section className="card">
      <h2>Hall of Fame</h2>
      <p className="sub">
        The 10 most-reacted messages in this window, with the reactions you've
        got switched on. Tap one to see the chat around it.
      </p>
      {top.length === 0 ? (
        <div className="empty">
          Nothing showable in this window. Widen the dates.
        </div>
      ) : (
        <div className="hof">
          {top.map((m, i) => {
            const msg = data.messages[m.index];
            return (
              <div
                className={`hofrow tappable${i === 0 ? " top" : ""}`}
                key={m.index}
                role="button"
                tabIndex={0}
                onClick={() => onOpen(m.index)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpen(m.index);
                  }
                }}
              >
                <div className="rank">{i + 1}</div>
                <div>
                  {msg.m ? <Thumb msg={msg} /> : null}
                  {msg.t ? (
                    <div className="hoftext">
                      <Linkified text={msg.t} />
                    </div>
                  ) : null}
                  <div className="hofmeta">
                    <span className="hofwho">
                      <i className="dot" style={{ background: colorOf(msg.a) }} />
                      {names[msg.a]}
                    </span>
                    <span>{formatDayShort(data.day_zero, msg.d)}</span>
                    <span className="hofreacts">
                      {m.kinds.slice(0, 4).map((k) => (
                        <span key={k.kind}>
                          {data.kinds[k.kind].glyph}
                          {k.count > 1 ? ` ${k.count}` : ""}
                        </span>
                      ))}
                      <b>· {m.count} total</b>
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ matrix

/**
 * Short matrix column headers, resolved against the whole roster rather than
 * one name at a time — a fixed rule can't work, because which names collide
 * depends on who's in the chat.
 *
 * A name the export disambiguated ("Alex K.") takes both initials, since its
 * first two letters are exactly what's contested. Everyone else takes a prefix,
 * grown until it's unique — a chat containing both a Sam and a Sammy needs
 * three letters to tell their columns apart.
 */
export function abbrevMap(names: string[]) {
  const out = new Map<string, string>();
  const taken = new Map<string, number>();
  for (const name of names) {
    const parts = name.split(" ");
    let short =
      parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2);
    if (parts.length === 1) {
      for (let n = 3; n <= name.length && names.filter((o) => o.slice(0, short.length) === short).length > 1; n++) {
        short = name.slice(0, n);
      }
    }
    // Anything still contested (identical names, or a prefix that ran out of
    // letters) gets a numeric suffix rather than silently rendering as a twin.
    const seen = taken.get(short) ?? 0;
    taken.set(short, seen + 1);
    out.set(name, seen ? `${short}${seen + 1}` : short);
  }
  return out;
}

export function Matrix({ data, totals }: { data: Data; totals: Totals }) {
  const people = data.people;
  const abbr = abbrevMap(people.map((p) => p.name));
  let max = 0;
  for (let r = 0; r < people.length; r++)
    for (let a = 0; a < people.length; a++)
      if (r !== a) max = Math.max(max, totals.matrix[r][a]);

  // One hue, light->dark. Ink is picked against the *cell fill*, not the card
  // surface — the ramp is mode-invariant, so light-gray ink on a pale blue cell
  // is unreadable in dark mode. Steps 1-3 take dark ink, 4-5 take white.
  const ramp = [
    { bg: "var(--surface-2)", fg: "var(--ink-2)" },
    { bg: "var(--seq-1)", fg: "#0b0b0b" },
    { bg: "var(--seq-2)", fg: "#0b0b0b" },
    { bg: "var(--seq-3)", fg: "#0b0b0b" },
    { bg: "var(--seq-4)", fg: "#ffffff" },
    { bg: "var(--seq-5)", fg: "#ffffff" },
  ];

  const stepOf = (v: number) => {
    if (v === 0) return 0;
    if (max === 0) return 0;
    return Math.min(5, 1 + Math.floor((v / max) * 4.999));
  };

  // The standout pair, said in words — the grid alone makes people hunt for it.
  let best = { r: -1, a: -1, v: 0 };
  for (let r = 0; r < people.length; r++)
    for (let a = 0; a < people.length; a++)
      if (r !== a && totals.matrix[r][a] > best.v)
        best = { r, a, v: totals.matrix[r][a] };

  return (
    <section className="card">
      <h2>Glaze Table 🍆💦🧎</h2>
      <p className="sub">
        Rows react to columns. Darker means more — the number is in every cell too.
      </p>
      <div className="matrixwrap">
        <table className="matrix">
          <thead>
            <tr>
              <th />
              {people.map((p) => (
                <th className="col" key={p.id} scope="col" title={p.name}>
                  {abbr.get(p.name)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {people.map((r) => (
              <tr key={r.id}>
                <th className="row" scope="row">
                  {r.name}
                </th>
                {people.map((a) => {
                  const v = totals.matrix[r.id][a.id];
                  const step = stepOf(v);
                  const self = r.id === a.id;
                  return (
                    <td
                      key={a.id}
                      className={self ? "self" : undefined}
                      style={
                        self
                          ? undefined
                          : { background: ramp[step].bg, color: ramp[step].fg }
                      }
                    >
                      {self ? "·" : v || ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="legend">
        <span>fewer</span>
        <span className="swatches">
          {ramp.slice(1).map((c) => (
            <i key={c.bg} style={{ background: c.bg }} />
          ))}
        </span>
        <span>more</span>
      </div>
      {best.v > 0 && (
        <div className="callout">
          <b>{people[best.r].name}</b> reacts to <b>{people[best.a].name}</b> more
          than anyone reacts to anyone — {best.v.toLocaleString("en-US")} times in this
          window.
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ trend

/** "2026-07" -> "Jul 2026" */
function monthLabel(key: string) {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function Trend({
  data,
  series,
  from,
  to,
}: {
  data: Data;
  series: { day: number; label: string; count: number }[];
  from: number;
  to: number;
}) {
  if (series.length < 2) return null;

  const W = 320;
  const H = 88;
  const minDay = series[0].day;
  const maxDay = Math.max(series[series.length - 1].day, data.last_day);
  const span = Math.max(1, maxDay - minDay);
  const max = Math.max(...series.map((s) => s.count), 1);

  const x = (d: number) => ((d - minDay) / span) * W;
  const y = (c: number) => H - (c / max) * (H - 6);

  const pts = series.map((s) => `${x(s.day).toFixed(1)},${y(s.count).toFixed(1)}`);
  const area = `M0,${H} L${pts.join(" L")} L${W},${H} Z`;
  const line = `M${pts.join(" L")}`;

  const selX = Math.max(0, x(from));
  const selW = Math.min(W, x(to)) - selX;

  return (
    <section className="card">
      <h2>Reactions over time</h2>
      <p className="sub">
        Every reaction you have switched on, by complete month. The lit band is
        the window you're looking at.
      </p>
      <svg
        className="trend"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Monthly reaction totals across the chat's history"
      >
        <rect
          x={selX}
          y={0}
          width={Math.max(2, selW)}
          height={H}
          fill="var(--s1)"
          opacity="0.13"
        />
        <line x1="0" y1={H} x2={W} y2={H} stroke="var(--axis)" strokeWidth="1" />
        <path d={area} fill="var(--s1)" opacity="0.18" />
        <path
          d={line}
          fill="none"
          stroke="var(--s1)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
        />
      </svg>
      <div className="trendaxis">
        <span>{monthLabel(series[0].label)}</span>
        <span>peak {max}/mo</span>
        <span>{monthLabel(series[series.length - 1].label)}</span>
      </div>
    </section>
  );
}

export { kindLabel };
