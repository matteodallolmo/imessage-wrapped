import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Data, Song } from "../types";
import { buildCards, type CardCtx } from "./cards";
import { startsInYear, YEAR, type Scope } from "./stats";
import { SpeakerIcon, useSongs } from "./music";
import "./story.css";

/** How long each card stays up before advancing on its own. */
export const CARD_MS = 9000;
const NO_SONGS: Song[] = [];
/** Press longer than this and it's a hold (pause), not a tap. */
const HOLD_MS = 220;

// ------------------------------------------------------------------ storage

const seenKey = (slug: string) => `wrapped:${slug}:${YEAR}:seen`;
const meKey = (slug: string) => `wrapped:${slug}:me`;
const scopeKey = (slug: string) => `wrapped:${slug}:scope`;

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode — the story just plays again next time */
  }
}

/**
 * Open/closed state for the story. It opens by itself on a visitor's first
 * load of this chat's Wrapped, and only then; the ring replays it after.
 */
export function useStory(slug: string) {
  const [open, setOpen] = useState(() => !read(seenKey(slug)));
  const [seen, setSeen] = useState(() => !!read(seenKey(slug)));
  useEffect(() => {
    if (open) {
      write(seenKey(slug), "1");
      setSeen(true);
    }
  }, [open, slug]);
  return {
    open,
    seen,
    show: useCallback(() => setOpen(true), []),
    hide: useCallback(() => setOpen(false), []),
  };
}

// ------------------------------------------------------------------ ring

export function StoryRing({
  seen,
  emoji,
  onClick,
}: {
  seen: boolean;
  emoji?: string;
  onClick: () => void;
}) {
  return (
    <button
      className={`st-ringbtn${seen ? " seen" : ""}`}
      onClick={onClick}
      aria-label={`Play Wrapped ${YEAR}`}
    >
      <span className="st-ring" aria-hidden="true">
        <span className="st-ring-inner">{emoji || "😼"}</span>
      </span>
    </button>
  );
}

// ------------------------------------------------------------------ viewer

export function Story({
  data,
  onClose,
  onOpenMessage,
  onOpenThread,
  onOpenAt,
  covered = false,
}: {
  data: Data;
  onClose: () => void;
  onOpenMessage: (index: number) => void;
  /** Opens the swipe-reply thread under a timeline position. */
  onOpenThread: (pos: number) => void;
  /** Opens the chat at a timeline position. */
  onOpenAt: (pos: number) => void;
  /** The chat is open on top: hold the card and leave the keys to it. */
  covered?: boolean;
}) {
  // A chat that began this year only has the one story; ignore a stored choice.
  const [scope, setScopeState] = useState<Scope>(() =>
    !startsInYear(data) && read(scopeKey(data.slug)) === "all" ? "all" : YEAR,
  );
  const [i, setI] = useState(0);
  const [held, setHeld] = useState(false); // press-and-hold
  const [stopped, setStopped] = useState(false); // the pause button
  const [run, setRun] = useState(0); // bumps to restart the current bar
  const [me, setMeState] = useState<number | null>(() => {
    const v = read(meKey(data.slug));
    const n = v === null ? NaN : Number(v);
    return data.people.some((p) => p.id === n) ? n : null;
  });

  const songs = data.extras?.songs ?? NO_SONGS;
  const { song, muted, toggleMute } = useSongs(data.slug, songs, stopped);

  const built = useMemo(() => buildCards(data, scope), [data, scope]);
  const cards = useMemo(
    () => built.filter((c) => !c.needsMe || me !== null),
    [built, me],
  );
  const card = cards[Math.min(i, cards.length - 1)];
  const last = i === cards.length - 1;

  // Read through a ref so next() can close the story without calling a
  // parent's setState from inside a state updater.
  const at = useRef(0);
  at.current = i;
  const next = useCallback(() => {
    if (at.current >= cards.length - 1) onClose();
    else setI(at.current + 1);
  }, [cards.length, onClose]);
  const prev = useCallback(() => {
    setI((k) => Math.max(0, k - 1));
    setRun((r) => r + 1);
  }, []);
  const replay = useCallback(() => {
    setI(0);
    setRun((r) => r + 1);
  }, []);
  const setMe = useCallback(
    (pid: number) => {
      setMeState(pid);
      write(meKey(data.slug), String(pid));
    },
    [data.slug],
  );
  const setScope = useCallback(
    (v: Scope) => {
      setScopeState(v);
      write(scopeKey(data.slug), String(v));
    },
    [data.slug],
  );

  // Page behind stays put while the story is up.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    if (covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === " ") {
        e.preventDefault();
        setStopped((h) => !h);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, onClose, covered]);

  // Tap left half = back, right half = forward, press and hold = pause.
  // Buttons inside a card handle their own taps.
  const press = useRef<{ t: number; timer: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button, a")) return;
    const timer = window.setTimeout(() => setHeld(true), HOLD_MS);
    press.current = { t: performance.now(), timer };
  };
  const onUp = (e: React.PointerEvent) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    clearTimeout(p.timer);
    if (performance.now() - p.t >= HOLD_MS) {
      setHeld(false);
      return;
    }
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.clientX - box.left < box.width / 2) prev();
    else next();
  };
  const onCancel = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    setHeld(false);
  };

  const ctx: CardCtx = {
    data,
    me,
    scope,
    setScope,
    name: (pid) => data.people.find((p) => p.id === pid)?.name ?? "Someone",
    setMe,
    next,
    replay,
    close: onClose,
    openMessage: onOpenMessage,
    openThread: onOpenThread,
    openAt: onOpenAt,
  };

  const paused = held || stopped || covered || !!card.hold;

  return (
    <div
      className="st-root"
      role="dialog"
      aria-modal="true"
      aria-label={`${data.title} Wrapped ${YEAR}`}
      style={{ ["--hue" as string]: `var(--s${card.hue})` }}
    >
      <div className="st-frame">
        <div className="st-progress" aria-hidden="true">
          {cards.map((c, k) => (
            <span key={c.id} className="st-seg">
              {k < i && <span className="st-fill done" />}
              {k === i && (
                <span
                  key={run}
                  className={`st-fill${c.hold ? " done" : " live"}`}
                  style={{
                    animationDuration: `${c.ms ?? CARD_MS}ms`,
                    animationPlayState: paused ? "paused" : "running",
                  }}
                  onAnimationEnd={() => {
                    if (!last) next();
                  }}
                />
              )}
            </span>
          ))}
        </div>
        <div className="st-controls">
          {song && (
            <button className="st-ctl" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"}>
              <SpeakerIcon muted={muted} />
            </button>
          )}
          {!card.hold && (
            <button
              className="st-ctl"
              onClick={() => setStopped((v) => !v)}
              aria-label={stopped ? "Play" : "Pause"}
              aria-pressed={stopped}
            >
              {stopped ? <PlayIcon /> : <PauseIcon />}
            </button>
          )}
          <button className="st-ctl" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div
          className="st-stage"
          onPointerDown={onDown}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          onPointerLeave={onCancel}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="st-card" key={`${card.id}-${run}`}>
            {card.render(ctx)}
          </div>
        </div>
        {song && !muted && (
          <a className="st-song" href={song.url} target="_blank" rel="noreferrer">
            <span>
              ♪ {song.title.replace(/ \((?:from|feat|Original|Stereo).*$/, "")} · {song.artist}
            </span>
            <span>sent by {ctx.name(song.by)}</span>
          </a>
        )}
        <div className="st-count" aria-live="polite">
          {i + 1} / {cards.length}
          {(held || stopped) && !card.hold ? " · paused" : ""}
        </div>
      </div>
    </div>
  );
}

function PauseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
      <rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 2.5v11a1 1 0 0 0 1.5.86l9-5.5a1 1 0 0 0 0-1.72l-9-5.5A1 1 0 0 0 4 2.5z" fill="currentColor" />
    </svg>
  );
}
