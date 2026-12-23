import { useMemo, useState } from "react";
import type { Data, Extras } from "../types";
import { colorOf } from "../sections";
import type { Card, CardCtx } from "./cards";

/** Fri + Sat need this share of messages to be worth a card (an even week is 29%). */
const WEEKEND_MIN = 0.45;
/** Shorter gaps than this are just a quiet few days. */
const SILENCE_MIN_S = 5 * 86400;
/** Fewer ignored questions than this isn't a pattern. */
const IGNORED_MIN = 5;
const QUIZ_LENGTH = 5;

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = "JFMAMJJASOND".split("");

const fmtDate = (t: number) =>
  new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Columns with their counts on top; `hot` ones are lit. */
function Columns({ values, labels, hot }: { values: number[]; labels: string[]; hot: (i: number) => boolean }) {
  const max = Math.max(1, ...values);
  return (
    <div className="st-cols">
      {values.map((v, i) => (
        <div key={i} className={hot(i) ? "hot" : undefined}>
          <span className="st-colval">{v || ""}</span>
          <span className="st-col" style={{ height: `${Math.max(v ? 3 : 1, (v / max) * 130)}px` }} />
          <span>{labels[i]}</span>
        </div>
      ))}
    </div>
  );
}

export function weekendCard(x: Extras): Card | null {
  const total = x.week.reduce((p, q) => p + q, 0);
  const share = total ? (x.week[4] + x.week[5]) / total : 0;
  if (share < WEEKEND_MIN) return null;
  const pct = Math.round(share * 100);
  return {
    id: "weekend",
    hue: 6,
    render: () => (
      <div>
        <p className="st-kicker">Weekend chat</p>
        <h2 className="st-title">
          {pct >= 48 && pct <= 52 ? "Half" : `${pct}%`} of all messages come on a Friday or Saturday
        </h2>
        <Columns values={x.week} labels={DAYS} hot={(i) => i === 4 || i === 5} />
      </div>
    ),
  };
}

export function silenceCard(x: Extras): Card | null {
  const q = x.silence;
  if (!q || q.to - q.from < SILENCE_MIN_S || !q.t) return null;
  return {
    id: "silence",
    hue: 3,
    render: (c) => (
      <div>
        <p className="st-kicker">The silence</p>
        <h2 className="st-title">
          Chat went quiet from {fmtDate(q.from)} to {fmtDate(q.to)}...
        </h2>
        <p className="st-lead">then {q.a === null ? "someone" : c.name(q.a)} broke the silence:</p>
        <button className="st-msg tap" onClick={() => c.openAt(q.i)}>
          <div className="st-msgtext">{q.t}</div>
          <span className="st-open">See it in the chat ›</span>
        </button>
        {q.line && <p className="st-lead">{q.line}</p>}
      </div>
    ),
  };
}

export function obitCard(x: Extras): Card | null {
  const o = x.obit;
  if (!o) return null;
  // The last month of regular use; anything after it is a stray mention.
  let end = 0;
  while (end < 11 && o.months[end + 1] > 0) end++;
  const before = o.months.slice(0, end + 1).reduce((p, q) => p + q, 0);
  const after = o.months.slice(end + 1).reduce((p, q) => p + q, 0);
  const last = [...o.last].reverse().find((m) => new Date(m.at * 1000).getMonth() <= end);
  if (end > 8 || before < 10) return null; // still alive
  return {
    id: "obit",
    hue: 1,
    render: (c) => (
      <div>
        <p className="st-kicker">In memoriam</p>
        <h2 className="st-title">{o.title}</h2>
        <p className="st-sub">
          {before} mentions by{" "}
          {new Date(2026, end, 1).toLocaleDateString("en-US", { month: "long" })}.{" "}
          {after === 0 ? "None" : after === 1 ? "One" : after} since.
        </p>
        <Columns values={o.months} labels={MONTHS} hot={(i) => i <= end} />
        {last && (
          <button className="st-quote tap" onClick={() => c.openAt(last.i)}>
            <p className="st-quote-label">
              Last words: {last.a === null ? "someone" : c.name(last.a)}, {fmtDate(last.at)}
            </p>
            <p className="st-quote-text">{last.t}</p>
            <span className="st-open">See it in the chat ›</span>
          </button>
        )}
      </div>
    ),
  };
}

export const hasIgnored = (asks: Extras["year"]["asks"]) =>
  !!asks && asks.ignored.length >= IGNORED_MIN;

// ------------------------------------------------------------------ quiz

function shuffled<T>(xs: T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function quizCard(data: Data, x: Extras): Card | null {
  if (x.quiz.length < QUIZ_LENGTH) return null;
  return {
    id: "quiz",
    hue: 2,
    hold: true,
    render: (c) => <Quiz data={data} pool={x.quiz} c={c} />,
  };
}

/** Real messages, four names each. A different handful every time. */
function Quiz({ data, pool, c }: { data: Data; pool: Extras["quiz"]; c: CardCtx }) {
  const rounds = useMemo(
    () =>
      shuffled(pool)
        .slice(0, QUIZ_LENGTH)
        .map(({ i, a, t }) => {
          const others = shuffled(data.people.filter((p) => p.id !== a)).slice(0, 3);
          return { i, a, t, names: shuffled([a, ...others.map((p) => p.id)]) };
        }),
    [data, pool],
  );
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [right, setRight] = useState(0);
  const done = at >= rounds.length;

  if (done)
    return (
      <div>
        <p className="st-kicker">Who said it?</p>
        <div className="st-big">
          {right}/{rounds.length}
        </div>
        <div className="st-actions left">
          <button className="st-btn" onClick={c.next}>
            Keep going
          </button>
        </div>
      </div>
    );

  const r = rounds[at];
  return (
    <div>
      <p className="st-kicker">
        Who said it? {at + 1} of {rounds.length}
      </p>
      <div className="st-msg">
        <div className="st-msgtext">{r.t}</div>
      </div>
      <div className="st-pick quiz">
        {r.names.map((pid) => (
          <button
            key={pid}
            disabled={picked !== null}
            className={picked === null ? undefined : pid === r.a ? "right" : pid === picked ? "wrong" : "dim"}
            onClick={() => {
              setPicked(pid);
              if (pid === r.a) setRight((n) => n + 1);
            }}
          >
            <i className="dot" style={{ background: colorOf(pid) }} />
            {c.name(pid)}
          </button>
        ))}
      </div>
      <div className="st-actions left">
        {picked === null ? (
          <button className="st-btn ghost" onClick={c.next}>
            Skip
          </button>
        ) : (
          <button
            className="st-btn"
            onClick={() => {
              setPicked(null);
              setAt((k) => k + 1);
            }}
          >
            {at + 1 === rounds.length ? "See score" : "Next"}
          </button>
        )}
        {picked !== null && (
          <button className="st-btn ghost" onClick={() => c.openAt(r.i)}>
            See it in the chat
          </button>
        )}
      </div>
    </div>
  );
}
