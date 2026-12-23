import { useCallback, useEffect, useRef, useState } from "react";
import type { Song } from "../types";

const VOLUME = 0.5;

function load(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function save(key: string, v: string) {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* private mode */
  }
}

/** A fresh random order that never opens on the song heard last. */
function shuffled(songs: Song[], last: string | null) {
  const out = [...songs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  if (out.length > 1 && out[0].src === last) out.push(out.shift()!);
  return out;
}

/**
 * Background songs for the story: each opening shuffles them, and a finished
 * clip rolls into the one after. Browsers refuse sound until the
 * visitor touches the page, so a refused start is retried on their first tap.
 */
export function useSongs(slug: string, all: Song[], paused: boolean) {
  const key = `wrapped:${slug}:song`;
  const [songs] = useState(() => shuffled(all, load(key)));
  const [at, setAt] = useState(0);
  const [muted, setMuted] = useState(() => load("wrapped:muted") === "1");
  const audio = useRef<HTMLAudioElement | null>(null);
  const failed = useRef(0);
  const song = songs[at] as Song | undefined;
  const silent = muted || paused;

  useEffect(() => {
    if (!song) return;
    save(key, song.src);
    const el = new Audio(song.src);
    el.volume = VOLUME;
    const skip = () => setAt((k) => (k + 1) % songs.length);
    el.onended = skip;
    el.onplaying = () => (failed.current = 0);
    // A dead link moves on, but not forever if they're all dead.
    el.onerror = () => {
      if (++failed.current < songs.length) skip();
    };
    audio.current = el;
    return () => {
      el.onended = el.onerror = el.onplaying = null;
      el.pause();
      audio.current = null;
    };
  }, [song, at, key, songs.length]);

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    if (silent) {
      el.pause();
      return;
    }
    const start = () => {
      el.play().then(stop, () => {});
    };
    const stop = () => {
      window.removeEventListener("click", start);
      window.removeEventListener("keydown", start);
    };
    window.addEventListener("click", start);
    window.addEventListener("keydown", start);
    start();
    return stop;
  }, [silent, song]);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      save("wrapped:muted", m ? "0" : "1");
      return !m;
    });
  }, []);

  return { song, muted, toggleMute };
}

export function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.8v4.4h2.8L9 14.4V3.6L5.3 6.8z" fill="currentColor" />
      {muted ? <path d="M12 7l4 4m0-4l-4 4" /> : <path d="M11.8 6.4a3.6 3.6 0 0 1 0 5.2M13.9 4.4a6.5 6.5 0 0 1 0 9.2" />}
    </svg>
  );
}
