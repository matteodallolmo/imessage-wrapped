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
  day_zero: string;
  last_day: number;
  people: Person[];
  kinds: Kind[];
  messages: Message[];
  events: Event[];
  counts: Record<string, [number, number][]>;
};

export type Metric = "received" | "rate" | "given";

export type Range = { from: number; to: number };
