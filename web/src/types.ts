export type Person = { id: number; name: string };

export type Kind = {
  label: string;
  glyph: string;
  tapback: boolean;
  total: number;
};

export type Message = {
  a: number; // author person id
  d: number; // day index
  t: string | null; // decoded text
  x: "image" | "video" | "audio" | "file" | "unsent" | "unknown" | null;
  m?: string; // thumbnail filename under /media, when the export could make one
  mw?: number; // thumbnail width, for reserving layout space before it loads
  mh?: number; // thumbnail height
  mv?: 1; // thumbnail is a video poster frame
  mn?: number; // how many *additional* attachments came with this message
  i: number; // this message's position in the timeline
};

/**
 * Every message in the chat, as parallel arrays aligned by position. Reacted
 * messages point into it via Message.i. No text — see Transcript.
 */
export type Timeline = {
  base: number; // unix seconds of the first message
  a: number[]; // author person id, -1 for anyone not on the leaderboard
  dt: number[]; // seconds since the previous message
  rep: [number, number][]; // [swipe-reply position, original position]
};

/** chat-<slug>.json, fetched the first time someone opens a message's context. */
export type Transcript = {
  t: (string | null)[];
  /** p photo, g gif, v video, s sticker, a audio, f file, u unsent */
  x: ("p" | "g" | "v" | "s" | "a" | "f" | "u" | null)[];
  /** [position, thumbnail file, width, height, is video (0/1)], by position */
  m: [number, string, number, number, number][];
};

/** [day, reactor, author, kindId, messageIndex] */
export type Event = [number, number, number, number, number];

/** One entry of datasets.json — the chats this deployment ships. */
export type Dataset = {
  slug: string;
  label: string;
  title: string;
  people: number;
  reactions: number;
};

export type Data = {
  generated_at: number;
  slug: string;
  title: string;
  /** The chat's mark on the story ring and intro card. */
  emoji?: string;
  /** Replaces the count line on the message-of-the-year card when its text starts with `match`. */
  moty_line?: { match: string; line: string } | null;
  day_zero: string;
  last_day: number;
  people: Person[];
  kinds: Kind[];
  messages: Message[];
  events: Event[];
  counts: Record<string, [number, number][]>;
  timeline: Timeline;
};

export type Metric = "received" | "rate" | "given";

export type Range = { from: number; to: number };
