import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Data, Transcript } from "./types";
import { colorOf, Linkified } from "./sections";

/** Messages shown either side of the tapped one, and how many more each scroll-to-edge loads. */
export const CONTEXT_RADIUS = 15;

/** Messages shown before a thread starts and after its last reply. */
const THREAD_LEAD = 4;

/** A gap this long between two messages gets a timestamp divider, like Messages does. */
const DIVIDER_GAP_S = 60 * 60;

// ------------------------------------------------------------------ data

const transcripts = new Map<string, Promise<Transcript>>();

/** The full transcript is ~400 KB gzipped, so it loads on first tap, once per chat. */
export function loadTranscript(slug: string): Promise<Transcript> {
  let p = transcripts.get(slug);
  if (!p) {
    p = fetch(`chat-${slug}.json`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    });
    p.catch(() => transcripts.delete(slug)); // let a retry refetch
    transcripts.set(slug, p);
  }
  return p;
}

/** Absolute unix seconds for every timeline position, from the delta encoding. */
const timesCache = new WeakMap<Data, Float64Array>();
export function timesOf(data: Data): Float64Array {
  let out = timesCache.get(data);
  if (!out) {
    const { base, dt } = data.timeline;
    out = new Float64Array(dt.length);
    let t = base;
    for (let i = 0; i < dt.length; i++) {
      t += dt[i];
      out[i] = t;
    }
    timesCache.set(data, out);
  }
  return out;
}

const ATTACHMENT_LABEL: Record<string, string> = {
  p: "📷 Photo",
  g: "GIF",
  v: "🎞️ Video",
  s: "Sticker",
  a: "🎤 Audio",
  f: "📎 File",
  u: "Unsent",
};

/** Fit within 220×260, keeping the exported aspect ratio. */
function thumbSize(w = 4, h = 3) {
  const scale = Math.min(220 / w, 260 / h);
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

function stamp(t: number) {
  return new Date(t * 1000).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// ------------------------------------------------------------------ sheet

/**
 * The chat around one message, opened from the Hall of Fame. Starts at
 * ±CONTEXT_RADIUS and grows by the same amount whenever you scroll to either
 * end, so there's no hard cap — just no reason to load what nobody reads.
 */
export function ContextSheet({
  data,
  pos: target,
  thread = false,
  onClose,
}: {
  data: Data;
  /** Timeline position of the message to open on. */
  pos: number;
  /**
   * Open on the swipe-reply thread under `pos`: everything from the message
   * itself to its last reply, with the replies lit and the rest dimmed.
   */
  thread?: boolean;
  onClose: () => void;
}) {
  const n = data.timeline.a.length;
  // Replies to the target, in order. Only used in thread mode.
  const threadReplies = useMemo(
    () =>
      thread
        ? new Set(data.timeline.rep.filter(([, o]) => o === target).map(([r]) => r))
        : new Set<number>(),
    [thread, data.timeline.rep, target],
  );
  const lastReply = Math.max(target, ...threadReplies);
  const [transcript, setTranscript] = useState<Transcript | null>(null);
  const [failed, setFailed] = useState(false);
  const [lo, setLo] = useState(() =>
    Math.max(0, target - (thread ? THREAD_LEAD : CONTEXT_RADIUS)),
  );
  const [hi, setHi] = useState(() =>
    Math.min(n - 1, (thread ? lastReply : target) + (thread ? THREAD_LEAD : CONTEXT_RADIUS)),
  );

  const scroller = useRef<HTMLDivElement>(null);
  const targetEl = useRef<HTMLDivElement>(null);
  const topSentinel = useRef<HTMLDivElement>(null);
  const bottomSentinel = useRef<HTMLDivElement>(null);
  const ready = useRef(false);
  // When older messages load above, the bubble the reader was looking at is
  // pinned to where it sat on screen. Pinning the bubble rather than the row
  // matters: the old first row loses its timestamp divider once it's no longer
  // first, which would otherwise nudge everything by the divider's height.
  const anchor = useRef<{ i: number; offset: number } | null>(null);

  useEffect(() => {
    let live = true;
    loadTranscript(data.slug).then(
      (t) => live && setTranscript(t),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [data.slug]);

  // Escape closes; the page behind stays put while the sheet scrolls.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const names = useMemo(
    () => Object.fromEntries(data.people.map((p) => [p.id, p.name])),
    [data.people],
  );
  const times = timesOf(data);

  // Every reaction each timeline message earned, unfiltered — this is the
  // chat as it happened, not the leaderboard's current view of it.
  const reactionsAt = useMemo(() => {
    const m = new Map<number, Map<number, number>>();
    for (const e of data.events) {
      const pos = data.messages[e[4]].i;
      let k = m.get(pos);
      if (!k) m.set(pos, (k = new Map()));
      k.set(e[3], (k.get(e[3]) || 0) + 1);
    }
    return m;
  }, [data]);
  // Every photo in the chat that has a thumbnail, not just the reacted ones.
  const thumbAt = useMemo(
    () => new Map((transcript?.m ?? []).map(([pos, f, w, h, v]) => [pos, { f, w, h, v }])),
    [transcript],
  );
  const repliesTo = useMemo(
    () => new Map(data.timeline.rep.map(([r, o]) => [r, o])),
    [data.timeline.rep],
  );

  // Centre the tapped message once the transcript arrives, then arm the
  // edge-loading — armed earlier, both sentinels start visible and fire at once.
  useLayoutEffect(() => {
    if (!transcript || ready.current) return;
    // Not scrollIntoView: that also scrolls every ancestor, page included,
    // which shifts the whole sheet on a phone.
    const el = scroller.current;
    const t = targetEl.current;
    if (el && t) {
      // A thread reads downward from its first message, so that goes near
      // the top; a single message sits in the middle of its surroundings.
      const room = thread ? Math.min(80, el.clientHeight / 6) : (el.clientHeight - t.offsetHeight) / 2;
      el.scrollTop += t.getBoundingClientRect().top - el.getBoundingClientRect().top - room;
    }
    requestAnimationFrame(() => {
      ready.current = true;
    });
  }, [transcript]);

  const bubbleAt = (i: number) =>
    scroller.current?.querySelector<HTMLElement>(`[data-i="${i}"] .ctxbubble`);

  // Prepending pushes everything down; put the reader back where they were.
  useLayoutEffect(() => {
    const el = scroller.current;
    const a = anchor.current;
    if (!el || !a) return;
    const b = bubbleAt(a.i);
    if (b) el.scrollTop += b.getBoundingClientRect().top - el.getBoundingClientRect().top - a.offset;
    anchor.current = null;
  }, [lo]);

  useEffect(() => {
    const root = scroller.current;
    if (!root || !transcript) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!ready.current) return;
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          if (e.target === topSentinel.current && lo > 0 && !anchor.current) {
            const b = bubbleAt(lo);
            if (b) {
              anchor.current = {
                i: lo,
                offset: b.getBoundingClientRect().top - root.getBoundingClientRect().top,
              };
            }
            setLo((v) => Math.max(0, v - CONTEXT_RADIUS));
          }
          if (e.target === bottomSentinel.current && hi < n - 1) {
            setHi((v) => Math.min(n - 1, v + CONTEXT_RADIUS));
          }
        }
      },
      { root, rootMargin: "200px 0px" },
    );
    if (topSentinel.current) io.observe(topSentinel.current);
    if (bottomSentinel.current) io.observe(bottomSentinel.current);
    return () => io.disconnect();
  }, [transcript, lo, hi, n]);

  const rows = [];
  if (transcript) {
    for (let i = lo; i <= hi; i++) {
      const author = data.timeline.a[i];
      const prevAuthor = i > lo ? data.timeline.a[i - 1] : null;
      const gap = i > lo ? times[i] - times[i - 1] : Infinity;
      const divider = i === lo || gap >= DIVIDER_GAP_S;
      const showName = divider || author !== prevAuthor;
      const text = transcript.t[i];
      const code = transcript.x[i];
      const reacted = reactionsAt.get(i);
      const replyOf = repliesTo.get(i);
      const thumb = thumbAt.get(i);
      const isTarget = i === target;
      const inThread = isTarget || threadReplies.has(i);
      // Messages between the thread's replies are still shown, just quieter.
      const aside = thread && !inThread && i > target && i < lastReply;

      rows.push(
        <div
          key={i}
          className={`ctxrow${aside ? " aside" : ""}`}
          data-i={i}
          ref={isTarget ? targetEl : undefined}
        >
          {divider && <div className="ctxstamp">{stamp(times[i])}</div>}
          {showName && (
            <div className="ctxname">
              <i
                className="dot"
                style={{ background: author >= 0 ? colorOf(author) : "var(--muted)" }}
              />
              {author >= 0 ? names[author] : "Someone"}
            </div>
          )}
          <div
            className={`ctxbubble${isTarget ? " target" : ""}${thread && threadReplies.has(i) ? " threaded" : ""}`}
          >
            {/* In a thread the highlight already says what each reply answers. */}
            {replyOf !== undefined && !(thread && replyOf === target) && (
              <div className="ctxquote">
                ↩ {data.timeline.a[replyOf] >= 0 ? names[data.timeline.a[replyOf]] : "Someone"}
                {transcript.t[replyOf] ? `: ${transcript.t[replyOf]}` : ""}
              </div>
            )}
            {thumb ? (
              <span className={`ctxmedia${thumb.v ? " video" : ""}`}>
                <img
                  className="ctximg"
                  src={`media/${thumb.f}`}
                  alt=""
                  loading="lazy"
                  // Sized before it loads: an image growing in above the reader
                  // would undo the scroll pinning.
                  style={thumbSize(thumb.w, thumb.h)}
                />
              </span>
            ) : code ? (
              <span className="ctxatt">{ATTACHMENT_LABEL[code]}</span>
            ) : null}
            {text ? <div className="ctxtext"><Linkified text={text} /></div> : null}
            {!text && !code && !thumb ? <span className="ctxatt">…</span> : null}
          </div>
          {reacted && (
            <div className="ctxreacts">
              {[...reacted.entries()]
                .sort((x, y) => y[1] - x[1])
                .map(([k, c]) => (
                  <span key={k}>
                    {data.kinds[k].glyph}
                    {c > 1 ? ` ${c}` : ""}
                  </span>
                ))}
            </div>
          )}
        </div>,
      );
    }
  }

  return (
    <div className="ctxbackdrop" onClick={onClose}>
      <div
        className="ctxsheet"
        role="dialog"
        aria-modal="true"
        aria-label={thread ? "Thread" : "Message in context"}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ctxhead">
          <span>
            {thread ? `Thread · ${threadReplies.size} ${threadReplies.size === 1 ? "reply" : "replies"}` : "In context"}
          </span>
          <button className="ctxclose" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="ctxscroll" ref={scroller}>
          {failed ? (
            <div className="empty">Couldn't load the chat. Try again in a moment.</div>
          ) : !transcript ? (
            <div className="empty">Loading the chat…</div>
          ) : (
            <>
              <div ref={topSentinel} className="ctxedge">
                {lo === 0 ? "Start of the chat" : ""}
              </div>
              {rows}
              <div ref={bottomSentinel} className="ctxedge">
                {hi === n - 1 ? "Latest message" : ""}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
