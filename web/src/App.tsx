import { useCallback, useEffect, useMemo, useState } from "react";
import type { Data, Dataset, Metric, Range } from "./types";
import {
  computeTotals,
  dateToDay,
  formatDay,
  presetRange,
  PRESETS,
  type PresetId,
} from "./compute";
import { HallOfFame, Leaderboard, Podium } from "./sections";
import { ContextSheet } from "./context";
import { Story, StoryRing, useStory } from "./story/Story";

// ------------------------------------------------------------------ url state

function readHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  return {
    preset: (h.get("p") as PresetId) || null,
    from: h.get("f") ? Number(h.get("f")) : null,
    to: h.get("t") ? Number(h.get("t")) : null,
    off: h.get("k") ? h.get("k")!.split(".").map(Number) : null,
    metric: (h.get("m") as Metric) || null,
  };
}

function writeHash(
  chat: string | null,
  preset: PresetId,
  range: Range,
  off: number[],
  metric: Metric,
) {
  const h = new URLSearchParams();
  // Chat first, and only when it isn't the default — this runs on every filter
  // change, so forgetting it here would silently drop the chat from a shared URL.
  if (chat) h.set("c", chat);
  h.set("p", preset);
  if (preset === "custom") {
    h.set("f", String(range.from));
    h.set("t", String(range.to));
  }
  if (off.length) h.set("k", off.join("."));
  if (metric !== "received") h.set("m", metric);
  history.replaceState(null, "", `#${h.toString()}`);
}

// ------------------------------------------------------------------ app

const json = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  });

/** The chat picked in the URL, if this deployment actually ships it. */
function slugFromHash(sets: Dataset[]) {
  const want = new URLSearchParams(location.hash.slice(1)).get("c");
  return sets.find((d) => d.slug === want)?.slug ?? sets[0]?.slug ?? null;
}

export default function App() {
  const [sets, setSets] = useState<Dataset[] | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    json("datasets.json")
      .then((list: Dataset[]) => {
        setSets(list);
        setSlug(slugFromHash(list));
      })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!slug) return;
    setData(null);
    json(`data-${slug}.json`).then(setData).catch((e) => setError(String(e)));
  }, [slug]);

  // Chat is the outermost filter. Day numbers are relative to each chat's own
  // day_zero, so a custom range carried across would land on the wrong dates —
  // and Board reads the hash on mount, so it has to be cleared *before* the
  // remount rather than after.
  const choose = (next: string) => {
    history.replaceState(null, "", next === sets?.[0].slug ? " " : `#c=${next}`);
    setSlug(next);
  };

  if (error)
    return (
      <div className="app">
        <div className="empty">Couldn't load the data. {error}</div>
      </div>
    );
  if (!data || !sets || !slug)
    return (
      <div className="app">
        <div className="empty">Loading…</div>
      </div>
    );
  return (
    <Board
      key={slug}
      data={data}
      sets={sets}
      slug={slug}
      onChoose={choose}
    />
  );
}

function Board({
  data,
  sets,
  slug,
  onChoose,
}: {
  data: Data;
  sets: Dataset[];
  slug: string;
  onChoose: (slug: string) => void;
}) {
  const today = Math.max(dateToDay(data.day_zero, new Date()), data.last_day);
  const initial = readHash();

  const [preset, setPreset] = useState<PresetId>(initial.preset ?? "all");
  const [range, setRange] = useState<Range>(() =>
    initial.preset === "custom" && initial.from !== null && initial.to !== null
      ? { from: initial.from, to: initial.to }
      : presetRange(data, initial.preset ?? "all", today),
  );
  const [metric, setMetric] = useState<Metric>(initial.metric ?? "received");
  const [off, setOff] = useState<Set<number>>(
    () => new Set(initial.off ?? []),
  );
  const [chipsOpen, setChipsOpen] = useState(false);

  const enabled = useMemo(() => {
    const s = new Set<number>();
    data.kinds.forEach((_, i) => {
      if (!off.has(i)) s.add(i);
    });
    return s;
  }, [off, data.kinds]);

  const chatParam = slug === sets[0].slug ? null : slug;
  useEffect(() => {
    writeHash(chatParam, preset, range, [...off].sort((a, b) => a - b), metric);
  }, [chatParam, preset, range, off, metric]);

  const totals = useMemo(
    () => computeTotals(data, range, enabled),
    [data, range, enabled],
  );
  // Which Hall of Fame message has its context open, by index into data.messages.
  // Which message (timeline position) has its context open, and whether as a thread.
  const [ctx, setCtx] = useState<{ pos: number; thread: boolean } | null>(null);
  const closeCtx = useCallback(() => setCtx(null), []);
  const story = useStory(slug);
  // From the story, the chat opens on top of it; closing it lands you back
  // on the same card, paused where you left off.
  const openFromStory = useCallback(
    (index: number) => setCtx({ pos: data.messages[index].i, thread: false }),
    [data],
  );
  const openThreadFromStory = useCallback(
    (pos: number) => setCtx({ pos, thread: true }),
    [],
  );
  const openAtFromStory = useCallback(
    (pos: number) => setCtx({ pos, thread: false }),
    [],
  );
  const openFromHall = useCallback(
    (index: number) => setCtx({ pos: data.messages[index].i, thread: false }),
    [data],
  );

  const choosePreset = (id: PresetId) => {
    setPreset(id);
    if (id !== "custom") setRange(presetRange(data, id, today));
  };

  const onCount = enabled.size;
  const generated = new Date(data.generated_at * 1000);

  return (
    <div className="app">
      {sets.length > 1 && (
        <div className="chatpick" role="tablist" aria-label="Chat">
          {sets.map((d) => (
            <button
              key={d.slug}
              role="tab"
              aria-selected={d.slug === slug}
              onClick={() => onChoose(d.slug)}
            >
              {d.label}
            </button>
          ))}
        </div>
      )}

      <header className="masthead">
        <div className="mastrow">
          <StoryRing seen={story.seen} emoji={data.emoji} onClick={story.show} />
          <h1>{data.title}</h1>
        </div>
        <p>
          All-time reaction leaderboard · {data.events.length.toLocaleString("en-US")}{" "}
          reactions across{" "}
          {Object.values(data.counts)
            .reduce((a, d) => a + d.reduce((x, [, c]) => x + c, 0), 0)
            .toLocaleString("en-US")}{" "}
          messages
        </p>
      </header>

      <div className="filters">
        <div className="segmented">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              aria-pressed={preset === p.id}
              onClick={() => choosePreset(p.id)}
            >
              {p.label}
            </button>
          ))}
          <button
            aria-pressed={preset === "custom"}
            onClick={() => choosePreset("custom")}
          >
            Custom
          </button>
        </div>

        {preset === "custom" && (
          <DualSlider max={today} range={range} onChange={setRange} />
        )}

        <div className="rangeline">
          <span>
            <strong>{formatDay(data.day_zero, range.from)}</strong> —{" "}
            <strong>{formatDay(data.day_zero, range.to)}</strong>
          </span>
          <button
            className="linkish"
            onClick={() => setChipsOpen((v) => !v)}
            aria-expanded={chipsOpen}
          >
            {off.size === 0
              ? `All ${data.kinds.length} reactions`
              : `${onCount} of ${data.kinds.length} on`}{" "}
            {chipsOpen ? "▴" : "▾"}
          </button>
        </div>

        {chipsOpen && (
          <ChipPanel
            data={data}
            off={off}
            setOff={setOff}
          />
        )}
      </div>

      {totals.total === 0 ? (
        <section className="card">
          <div className="empty">
            No reactions in this window with the current filters.
            <br />
            Widen the dates or switch some reactions back on.
          </div>
        </section>
      ) : (
        <>
          <Podium data={data} totals={totals} metric={metric} />
          <Leaderboard
            data={data}
            totals={totals}
            metric={metric}
            setMetric={setMetric}
          />
          <HallOfFame data={data} totals={totals} onOpen={openFromHall} />
        </>
      )}

      {story.open && (
        <Story
          data={data}
          onClose={story.hide}
          onOpenMessage={openFromStory}
          onOpenThread={openThreadFromStory}
          onOpenAt={openAtFromStory}
          covered={ctx !== null}
        />
      )}

      {ctx !== null && (
        <ContextSheet
          key={`${ctx.pos}-${ctx.thread}`}
          data={data}
          pos={ctx.pos}
          thread={ctx.thread}
          onClose={closeCtx}
        />
      )}

      <div className="foot">
        {totals.total.toLocaleString("en-US")} reactions in view · data through{" "}
        {generated.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ chips

function ChipPanel({
  data,
  off,
  setOff,
}: {
  data: Data;
  off: Set<number>;
  setOff: (s: Set<number>) => void;
}) {
  const [showRare, setShowRare] = useState(false);
  const common = data.kinds
    .map((k, i) => ({ k, i }))
    .filter(({ k }) => k.total >= 2);
  const rare = data.kinds.map((k, i) => ({ k, i })).filter(({ k }) => k.total < 2);
  const shown = showRare ? [...common, ...rare] : common;

  const toggle = (i: number) => {
    const next = new Set(off);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setOff(next);
  };

  return (
    <>
      <div className="chips">
        {shown.map(({ k, i }) => (
          <button
            key={i}
            className="chip"
            aria-pressed={!off.has(i)}
            onClick={() => toggle(i)}
          >
            <span className="glyph">{k.glyph}</span>
            {k.tapback && <span>{k.label}</span>}
            <span className="n">{k.total}</span>
          </button>
        ))}
        {!showRare && rare.length > 0 && (
          <button className="chip more" onClick={() => setShowRare(true)}>
            +{rare.length} used once
          </button>
        )}
      </div>
      <div className="rangeline">
        <button className="linkish" onClick={() => setOff(new Set())}>
          Select all
        </button>
        <button
          className="linkish"
          onClick={() => setOff(new Set(data.kinds.map((_, i) => i)))}
        >
          Clear all
        </button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ slider

function DualSlider({
  max,
  range,
  onChange,
}: {
  max: number;
  range: Range;
  onChange: (r: Range) => void;
}) {
  const pct = (v: number) => (v / Math.max(1, max)) * 100;
  return (
    <div className="slider">
      <div className="track" />
      <div
        className="fill"
        style={{
          left: `${pct(range.from)}%`,
          width: `${Math.max(0, pct(range.to) - pct(range.from))}%`,
        }}
      />
      <input
        type="range"
        min={0}
        max={max}
        value={range.from}
        aria-label="Start of date range"
        onChange={(e) =>
          onChange({
            from: Math.min(Number(e.target.value), range.to - 1),
            to: range.to,
          })
        }
      />
      <input
        type="range"
        min={0}
        max={max}
        value={range.to}
        aria-label="End of date range"
        onChange={(e) =>
          onChange({
            from: range.from,
            to: Math.max(Number(e.target.value), range.from + 1),
          })
        }
      />
    </div>
  );
}
