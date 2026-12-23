#!/usr/bin/env python3
"""
Export iMessage group-chat reaction data to a static data.json for the web app.

Reads ~/Library/Messages/chat.db READ-ONLY (via a temp snapshot, since Messages is
constantly writing to the live file) and emits a compact JSON payload that the
browser can filter entirely client-side.

Usage:  ./.venv/bin/python export.py
"""

import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import urllib.request
import glob
from collections import Counter, defaultdict
from datetime import datetime, timezone, timedelta

from typedstream.stream import TypedStreamReader

# ---------------------------------------------------------------- config

HERE = os.path.dirname(os.path.abspath(__file__))

# config.json is gitignored — it names real chats and carries Vercel ids. Copy
# config.example.json and fill it in. `refresh.sh` and `web/vite.config.ts` read
# the same file, so a chat or a deployment is described in exactly one place.
#
# A dataset is one leaderboard. `chat_ids` is unioned, which is what stitches a
# thread iMessage re-keyed into several `chat` rows back together. `floor` is the
# minimum messages to appear on the leaderboard; quieter people still count
# toward everyone else's totals.
#
# A site is one deployment and can ship several datasets — the app grows a chat
# switcher on its own when it sees more than one, so nothing else needs changing.
CONFIG_PATH = os.path.join(HERE, "config.json")
if not os.path.exists(CONFIG_PATH):
    sys.exit(
        f"missing {CONFIG_PATH}\n"
        "copy config.example.json to config.json and fill in your chat ids "
        "and Vercel project."
    )
with open(CONFIG_PATH) as _f:
    _CONFIG = json.load(_f)
DATASETS = _CONFIG["datasets"]
SITES = _CONFIG["sites"]

PEOPLE_PATH = os.path.join(HERE, "people.json")
# Overridable so a local preview can be exported without touching web/public.
PUBLIC_DIR = os.environ.get("PUBLIC_DIR") or os.path.join(HERE, "web", "public")

# Thumbnails for reacted photos/videos, so the Hall of Fame can show them
# instead of a "📎 Photo" placeholder. Originals are never copied — only these
# downscaled JPEGs ship. Datasets share one pool keyed by attachment GUID, so
# a photo reacted in two different chats is only converted once.
MEDIA_DIR = os.path.join(PUBLIC_DIR, "media")
# Conversions live here, outside web/public, and are never deployed. public/media
# is wiped and repopulated from this cache on every run, so exporting a different
# site doesn't throw away the thumbnails the other site already paid for.
CACHE_DIR = os.path.join(HERE, ".thumbcache")
THUMB_PX = 420  # longest edge; ~30 KB per JPEG at quality 62
THUMB_QUALITY = 62

CHAT_DB = os.path.expanduser("~/Library/Messages/chat.db")
ATTACH_DIR = os.path.expanduser("~/Library/Messages/Attachments")
# Messages keeps its own ~750px preview of every photo and video it has drawn, at
# the same relative path as the original, as Apple .ktx textures that sips can
# read. They survive when Messages in iCloud offloads the original, so they are
# the fallback before a photo counts as unavailable.
PREVIEW_DIR = os.path.expanduser("~/Library/Messages/Caches/Previews/Attachments")
ADDRESSBOOK_GLOB = os.path.expanduser(
    "~/Library/Application Support/AddressBook/Sources/*/AddressBook-v22.abcddb"
)

APPLE_EPOCH = 978307200  # 2001-01-01 UTC, in Unix seconds

# Handles that are the same human, {primary: [others]}. Without this the person
# is split in two and undercounted — people switch between their number and an
# email address, sometimes mid-thread.
#
# Kept in a gitignored file rather than inline: it is a list of real phone
# numbers and email addresses, and only matters the once, when people.json is
# first generated. After that the grouping lives in people.json's `handles`.
# See aliases.example.json.
ALIASES_PATH = os.path.join(HERE, "aliases.json")
KNOWN_ALIASES = {}
if os.path.exists(ALIASES_PATH):
    with open(ALIASES_PATH) as _f:
        KNOWN_ALIASES = json.load(_f)


TAPBACKS = {
    2000: ("loved", "Loved", "❤️"),
    2001: ("liked", "Liked", "👍"),
    2002: ("disliked", "Disliked", "👎"),
    2003: ("haha", "Haha", "😂"),
    2004: ("emphasized", "Emphasized", "‼️"),
    2005: ("questioned", "Questioned", "❓"),
    2007: ("sticker", "Sticker", "🏷️"),
}

ME = "__me__"
# Received messages whose handle row is gone. They must NOT fall through to the
# ME sentinel, or they get silently credited to you.
UNKNOWN = "__unknown__"


# ---------------------------------------------------------------- helpers


def log(msg):
    print(msg, file=sys.stderr)


def snapshot_db():
    """Copy chat.db + WAL to a temp dir so we never read a file Messages is writing."""
    tmp = tempfile.mkdtemp(prefix="wrapped-")
    for suffix in ("", "-wal", "-shm"):
        src = CHAT_DB + suffix
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(tmp, "chat.db" + suffix))
    path = os.path.join(tmp, "chat.db")
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn, tmp


def apple_ts(raw):
    """message.date is nanoseconds since the Apple epoch (older rows are seconds)."""
    if raw is None:
        return None
    if raw > 1_000_000_000_000:
        raw = raw / 1_000_000_000
    return raw + APPLE_EPOCH


def norm_handle(h):
    """Normalize a handle for aliasing: phone numbers to their last 10 digits."""
    if not h:
        return h
    if "@" in h:
        return h.strip().lower()
    digits = re.sub(r"\D", "", h)
    return digits[-10:] if len(digits) >= 10 else digits


def clean_text(s):
    """
    Strip iMessage's inline-attachment placeholder (U+FFFC) and any undecodable
    bytes, collapsing to None if nothing real is left.

    This has to run on *both* text sources. 21 messages in this thread carry a
    plain `text` of exactly "￼" — a bare photo with no caption. Returning that
    verbatim made the message look like it had text, which cost it a thumbnail
    and rendered an invisible character as a blank row in the Hall of Fame.
    """
    if s is None:
        return None
    s = s.replace("￼", "").replace("�", "").strip()
    return s or None


def decode_text(blob, plain):
    """Message text lives in attributedBody (an NSKeyedArchiver typedstream), not `text`."""
    cleaned = clean_text(plain)
    if cleaned:
        return cleaned
    # `plain` held nothing but placeholders — the blob may still carry a caption.
    if not blob:
        return None
    try:
        for event in TypedStreamReader.from_data(blob):
            if isinstance(event, bytes):
                if event.startswith(b"__k") or event.startswith(b"NS"):
                    continue
                return clean_text(event.decode("utf-8", errors="replace"))
            if isinstance(event, str):
                if event.startswith("__k") or event.startswith("NS"):
                    continue
                return clean_text(event)
    except Exception:
        return None
    return None


# ---------------------------------------------------------------- thumbnails


def thumb_name(attachment_guid):
    """Stable filename for an attachment's thumbnail, so re-exports reuse the cache."""
    return hashlib.sha1(attachment_guid.encode()).hexdigest()[:16] + ".jpg"


def probe_size(path):
    """(width, height) of an image, via sips. None if it isn't readable."""
    try:
        out = subprocess.run(
            ["sips", "-g", "pixelWidth", "-g", "pixelHeight", path],
            capture_output=True, text=True, timeout=20,
        ).stdout
    except (subprocess.SubprocessError, OSError):
        return None
    dims = dict(re.findall(r"(pixelWidth|pixelHeight):\s*(\d+)", out))
    if "pixelWidth" not in dims or "pixelHeight" not in dims:
        return None
    return int(dims["pixelWidth"]), int(dims["pixelHeight"])


def messages_preview(filename):
    """Path of Messages' own preview of an attachment, or None if it has none."""
    src = os.path.expanduser(filename or "")
    if not src.startswith(ATTACH_DIR + os.sep):
        return None
    folder = os.path.dirname(PREVIEW_DIR + src[len(ATTACH_DIR):])
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return None
    for n in names:
        if n.endswith("-preview.ktx"):
            return os.path.join(folder, n)
    return None


def make_thumb(src, mime, dest):
    """
    Downscale one attachment to a JPEG at `dest`. Images go through sips (which
    reads HEIC natively); videos get a poster frame from ffmpeg first.
    Returns True on success.
    """
    tmp_poster = None
    try:
        if mime.startswith("video/"):
            if not shutil.which("ffmpeg"):
                return False
            tmp_poster = dest + ".poster.jpg"
            # -ss before -i seeks by keyframe and is much faster; 0 is always safe.
            r = subprocess.run(
                ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-ss", "0",
                 "-i", src, "-frames:v", "1", "-q:v", "3", tmp_poster],
                capture_output=True, timeout=120,
            )
            if r.returncode != 0 or not os.path.exists(tmp_poster):
                return False
            src = tmp_poster

        r = subprocess.run(
            ["sips", "-Z", str(THUMB_PX), "-s", "format", "jpeg",
             "-s", "formatOptions", str(THUMB_QUALITY), src, "--out", dest],
            capture_output=True, timeout=120,
        )
        return r.returncode == 0 and os.path.exists(dest)
    except (subprocess.SubprocessError, OSError):
        return False
    finally:
        if tmp_poster and os.path.exists(tmp_poster):
            os.remove(tmp_poster)


def build_thumbs(attachments, stats):
    """
    attachments: {message_guid: [(attachment_guid, filename, mime), ...]}
    Returns {message_guid: {"f": name, "w": w, "h": h, "v": is_video, "n": extra}}.

    Only the first renderable attachment of a message gets a thumbnail; `n` is
    how many more came with it, so the UI can say "+2" rather than imply one.
    Conversions land in CACHE_DIR and are reused forever, so a re-export only
    pays for genuinely new media. `stats` accumulates across the datasets of one
    site; the caller publishes and prunes once all of them have run.
    """
    os.makedirs(CACHE_DIR, exist_ok=True)
    out = {}
    for mguid, items in attachments.items():
        renderable = [
            (ag, fn, mime) for ag, fn, mime in items
            if mime and (mime.startswith("image/") or mime.startswith("video/"))
        ]
        if not renderable:
            continue
        chosen = None
        for aguid, filename, mime in renderable:
            name = thumb_name(aguid)
            dest = os.path.join(CACHE_DIR, name)
            # The cache is checked before the original, not after: with Messages
            # in iCloud, macOS offloads old attachments from disk, and a thumbnail
            # made back when the photo was local is still perfectly good.
            src = os.path.expanduser(filename or "")
            preview = None
            if os.path.exists(dest) and os.path.getsize(dest) > 0:
                stats["reused"] += 1
            elif src and os.path.exists(src):
                if make_thumb(src, mime, dest):
                    stats["made"] += 1
                else:
                    stats["failed"] += 1
                    if os.path.exists(dest):
                        os.remove(dest)
                    continue
            elif (preview := messages_preview(filename)) and make_thumb(preview, "image/ktx", dest):
                # A video's preview is already a still, so it skips ffmpeg.
                stats["from_preview"] += 1
            else:
                stats["offloaded"] += 1
                if os.path.exists(dest):
                    os.remove(dest)
                continue
            size = probe_size(dest)
            if not size:
                stats["failed"] += 1
                continue
            chosen = {
                "f": name,
                "w": size[0],
                "h": size[1],
                "v": mime.startswith("video/"),
                "n": len(renderable) - 1,
            }
            break
        if chosen:
            out[mguid] = chosen
    return out


def publish_thumbs(keep):
    """
    Copy just the thumbnails this site's datasets reference into web/public/media,
    and drop anything else there. public/media is disposable — CACHE_DIR is the
    thing worth keeping.
    """
    os.makedirs(MEDIA_DIR, exist_ok=True)
    have = {f for f in os.listdir(MEDIA_DIR) if f.endswith(".jpg")}
    for f in have - keep:
        os.remove(os.path.join(MEDIA_DIR, f))
    for f in keep - have:
        shutil.copy2(os.path.join(CACHE_DIR, f), os.path.join(MEDIA_DIR, f))
    size = sum(os.path.getsize(os.path.join(MEDIA_DIR, f)) for f in keep)
    log(f"published {len(keep)} thumbnails to public/media ({size / 1e6:.1f} MB), "
        f"{len(have - keep)} removed")
    return size


# ---------------------------------------------------------------- people


def load_contact_names():
    """handle -> display name, from the macOS Contacts database."""
    names = {}
    for path in glob.glob(ADDRESSBOOK_GLOB):
        try:
            ab = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        except sqlite3.Error:
            continue
        q = """
          select r.ZFIRSTNAME, r.ZLASTNAME, r.ZORGANIZATION, {col}
          from {table} p join ZABCDRECORD r on r.Z_PK = p.ZOWNER
        """
        for table, col in (
            ("ZABCDPHONENUMBER", "p.ZFULLNUMBER"),
            ("ZABCDEMAILADDRESS", "p.ZADDRESS"),
        ):
            try:
                rows = ab.execute(q.format(table=table, col=col)).fetchall()
            except sqlite3.Error:
                continue
            for first, last, org, value in rows:
                if not value:
                    continue
                name = " ".join(x for x in (first, last) if x).strip() or (org or "")
                if name:
                    names.setdefault(norm_handle(value), name)
        ab.close()
    return names


def message_counts(conn, chat_ids):
    """{handle: non-reaction message count} for a set of chat rows."""
    placeholders = ",".join("?" * len(chat_ids))
    # Must match pid_of() exactly: dedup the message that lives in more than one
    # chat row, and let is_from_me win over the handle (some sent messages carry
    # a non-null handle_id). Otherwise people.json and data.json disagree.
    rows = conn.execute(
        f"""
        select case when m.is_from_me = 1 then '{ME}'
                    else coalesce(h.id, '{UNKNOWN}') end as handle,
               count(*) as msgs
        from (
            select distinct j.message_id as mid
            from chat_message_join j
            where j.chat_id in ({placeholders})
        ) d
        join message m on m.ROWID = d.mid
        left join handle h on h.ROWID = m.handle_id
        where m.associated_message_type = 0
        group by 1
        """,
        chat_ids,
    ).fetchall()
    return {r["handle"]: r["msgs"] for r in rows if r["handle"] != UNKNOWN}


def build_registry(conn):
    """
    The identity layer: which handles are the same human, and what to call them.

    One registry spans every dataset, which is what keeps a merged view honest —
    someone in two of the chats resolves to one person rather than being counted
    twice. It carries no per-chat numbers; membership and ordering are computed
    per dataset by people_for().

    Written on first run, then hand-editable and treated as the source of truth.
    """
    all_ids = sorted({cid for d in DATASETS.values() for cid in d["chat_ids"]})
    counts = message_counts(conn, all_ids)

    if os.path.exists(PEOPLE_PATH):
        with open(PEOPLE_PATH) as f:
            people = json.load(f)
        known = {h for p in people for h in p["handles"]}
        missing = sorted(
            (h for h in counts if h not in known and counts[h] >= 25),
            key=lambda h: -counts[h],
        )
        if missing:
            log(f"!! {len(missing)} handles missing from people.json (>=25 msgs): "
                + ", ".join(f"{h}({counts[h]})" for h in missing[:8]))
        return people

    contacts = load_contact_names()
    alias_target = {}
    for primary, others in KNOWN_ALIASES.items():
        for other in others:
            alias_target[norm_handle(other)] = norm_handle(primary)

    groups = defaultdict(list)
    for handle in counts:
        if handle == ME:
            groups[ME].append(handle)
            continue
        key = norm_handle(handle)
        groups[alias_target.get(key, key)].append(handle)

    people = []
    for key, handles in groups.items():
        if key == ME:
            full = "You"
        else:
            full = next(
                (contacts[norm_handle(h)] for h in handles if norm_handle(h) in contacts),
                handles[0],
            )
        people.append(
            {"name": full, "handles": sorted(handles), "_msgs": sum(counts[h] for h in handles)}
        )

    # First name only — but these chats have three Alexes and two each of Eli,
    # Ben, Colin and Zach. A leaderboard with two rows reading "Alex" is useless,
    # so anyone whose first name is contested keeps a last initial.
    def first(p):
        return p["name"].split()[0] if not p["name"].startswith("+") else p["name"]

    contested = {n for n, c in Counter(first(p) for p in people).items() if c > 1}
    for p in people:
        if p["name"].startswith("+"):
            continue
        parts = p["name"].split()
        p["name"] = (
            f"{parts[0]} {parts[1][0]}." if parts[0] in contested and len(parts) > 1
            else parts[0]
        )

    people.sort(key=lambda p: -p["_msgs"])
    for p in people:
        del p["_msgs"]

    with open(PEOPLE_PATH, "w") as f:
        json.dump(people, f, indent=2, ensure_ascii=False)
    log(f"wrote {PEOPLE_PATH} — {len(people)} people; edit the names, then re-run")
    return people


def people_for(registry, counts, floor):
    """
    The roster of one dataset: everyone over `floor` messages *in this chat*,
    ranked by volume, with ids assigned per dataset.

    Ids are deliberately local rather than global. Series colors key off the id,
    and there are 14 distinct slots — local ids keep every person in a dataset
    a different color, at the cost of someone changing color when you switch
    datasets. Nobody compares two datasets side by side; two people sharing a
    color inside one leaderboard would read as a bug.
    """
    out = []
    for p in registry:
        if p.get("exclude"):
            continue
        msgs = sum(counts.get(h, 0) for h in p["handles"])
        if msgs >= floor:
            out.append({"name": p["name"], "handles": p["handles"], "messages": msgs})
    out.sort(key=lambda p: (-p["messages"], p["name"]))
    for i, p in enumerate(out):
        p["id"] = i
    return out


# ---------------------------------------------------------------- timeline


def build_timeline(timeline, tl_index, pid_of):
    """
    The whole chat as compact parallel arrays, aligned by position:

      base  unix seconds of the first message
      a     author person id, or -1 for anyone not on the leaderboard (below
            the floor, or a handle that no longer resolves). -1 still counts as
            *someone* — they break an "is anyone there" run like anyone else.
      dt    seconds since the previous message (delta-encoded; ~35k ints)
      rep   [reply position, original position] for every swipe-reply whose
            original is in this chat

    No text — that lives in the transcript file, which only loads on demand.
    """
    a, dt, prev = [], [], None
    base = None
    for r in timeline:
        ts = apple_ts(r["date"])
        t = int(ts) if ts is not None else (prev if prev is not None else 0)
        if base is None:
            base = t
            prev = t
        pid = pid_of(r)
        a.append(-1 if pid is None else pid)
        dt.append(max(0, t - prev))
        prev = t
    replies = []
    for i, r in enumerate(timeline):
        tog = r["tog"]
        j = tl_index.get(tog) if tog else None
        if j is not None and j != i:
            replies.append([i, j])
    return {"base": base, "a": a, "dt": dt, "rep": replies}


ATTACHMENT_CODE = (
    # (test on mime/sticker, code) — first match wins
    (lambda mime, sticker: sticker, "s"),
    (lambda mime, sticker: mime == "image/gif", "g"),
    (lambda mime, sticker: mime.startswith("image/"), "p"),
    (lambda mime, sticker: mime.startswith("video/"), "v"),
    (lambda mime, sticker: mime.startswith("audio/"), "a"),
    (lambda mime, sticker: bool(mime), "f"),
)


def write_transcript(conn, slug, chat_ids, timeline, tl_index, thumbs):
    """
    chat-<slug>.json: the text of every message, aligned with the timeline, for
    the context popup. Kept out of data-<slug>.json so first paint doesn't wait
    on ~2 MB of text; the app fetches it the first time someone taps a message.

      t  text (None for a bare attachment, an unsent message, or nothing)
      x  attachment code: p photo, g gif, v video, s sticker, a audio, f file,
         u unsent; None for plain text. A captioned photo has both t and x.
      m  [[position, thumbnail file, width, height, is_video], ...] for every
         message with a thumbnail, sorted by position
    """
    placeholders = ",".join("?" * len(chat_ids))
    kinds = {}
    for guid, mime, sticker in conn.execute(
        f"""
        select m.guid, a.mime_type, a.is_sticker
        from chat_message_join j
        join message m on m.ROWID = j.message_id
        join message_attachment_join maj on maj.message_id = m.ROWID
        join attachment a on a.ROWID = maj.attachment_id
        where j.chat_id in ({placeholders}) and m.associated_message_type = 0
        order by maj.ROWID
        """,
        chat_ids,
    ):
        if guid in kinds:
            continue
        code = next((c for test, c in ATTACHMENT_CODE if test(mime or "", sticker)), None)
        if code:
            kinds[guid] = code

    texts, codes = [], []
    for r in timeline:
        if r["date_retracted"]:
            texts.append(None)
            codes.append("u")
            continue
        text = decode_text(r["attributedBody"], r["text"])
        if text and len(text) > 1000:
            text = text[:999].rstrip() + "…"
        texts.append(text)
        codes.append(kinds.get(r["guid"]))

    path = os.path.join(PUBLIC_DIR, f"chat-{slug}.json")
    with open(path, "w") as f:
        media = sorted(
            [tl_index[g], t["f"], t["w"], t["h"], int(t["v"])]
            for g, t in thumbs.items()
        )
        json.dump({"t": texts, "x": codes, "m": media}, f, ensure_ascii=False, separators=(",", ":"))
    log(f"[{slug}] wrote chat-{slug}.json — {os.path.getsize(path) / 1e6:.1f} MB, "
        f"{len(texts)} messages, {sum(1 for t in texts if t)} with text")


# ---------------------------------------------------------------- extras

# The recap's year. Keep in step with YEAR in web/src/story/stats.ts.
STORY_YEAR = 2026
# "Anyone…", "where y'all at", "what y'all up to": asking the whole chat.
ASK_RE = re.compile(
    r"^\W*(?:what|where|who).{0,8}(?:y[’']?all|everyone|everybody)\b.*\b(?:at|up to|doing)\b"
    r"|^\W*anyone\b",
    re.I,
)
NO_REPLY_S = 3600


def fetch_songs(songs, pid_by_name):
    """Titles, 30-second previews and store links for the story's songs, from
    Apple's public lookup. The story just plays silently if this fails."""
    if not songs:
        return []
    url = "https://itunes.apple.com/lookup?id=" + ",".join(str(x["id"]) for x in songs)
    try:
        with urllib.request.urlopen(url, timeout=20) as r:
            found = {x.get("trackId"): x for x in json.load(r)["results"]}
    except (OSError, ValueError) as e:
        log(f"WARNING: no songs, Apple lookup failed: {e}")
        return []
    out = []
    for x in songs:
        hit = found.get(x["id"])
        if not hit or not hit.get("previewUrl") or x["by"] not in pid_by_name:
            log(f"WARNING: skipped song {x['id']} sent by {x['by']}")
            continue
        out.append({
            "title": hit["trackName"], "artist": hit["artistName"],
            "src": hit["previewUrl"], "url": hit["trackViewUrl"],
            "by": pid_by_name[x["by"]],
        })
    return out


def build_extras(cfg, timeline, pid_of, people):
    """Facts for the story that need message text: who gets talked about, who
    asks and gets no reply, and so on. Chat-specific wording lives in config."""
    ex = cfg.get("extras") or {}
    n = len(timeline)
    who = [pid_of(r) for r in timeline]
    when = [apple_ts(r["date"]) for r in timeline]
    local = [datetime.fromtimestamp(t) for t in when]
    text = [
        None if r["date_retracted"] else decode_text(r["attributedBody"], r["text"])
        for r in timeline
    ]
    year = [i for i in range(n) if local[i].year == STORY_YEAR]
    pid_by_name = {p["name"]: p["id"] for p in people}

    name_res = {}
    for p in people:
        names = [p["name"], *ex.get("nicknames", {}).get(p["name"], [])]
        # Not after a digit: "10 miles" isn't about anybody.
        name_res[p["id"]] = re.compile(
            r"(?<!\d )\b(?:" + "|".join(map(re.escape, names)) + r")(?:[’']?s)?\b", re.I)

    def scoped(idx):
        named = {pid: defaultdict(int) for pid in name_res}
        asked = defaultdict(int)
        ignored = defaultdict(list)
        for i in idx:
            if not text[i] or who[i] is None:
                continue
            for pid, rx in name_res.items():
                if pid != who[i] and rx.search(text[i]):
                    named[pid][who[i]] += 1
            if ASK_RE.search(text[i]):
                asked[who[i]] += 1
                j = i + 1
                while j < n and who[j] == who[i]:
                    j += 1
                if j < n and when[j] - when[i] > NO_REPLY_S:
                    ignored[who[i]].append(
                        {"i": i, "t": text[i][:120], "wait": int(when[j] - when[i])})
        rows = []
        for pid, by in named.items():
            top = max(by.items(), key=lambda kv: kv[1], default=(pid, 0))
            rows.append([pid, sum(by.values()), top[0], top[1]])
        rows.sort(key=lambda r: -r[1])
        asker = max(asked, key=asked.get, default=None)
        return {
            "named": rows,
            "asks": None if asker is None else {
                "pid": asker, "asked": asked[asker], "ignored": ignored[asker]},
        }

    out = {
        "year": scoped(year),
        "all": scoped(range(n)),
        "songs": fetch_songs(ex.get("songs"), pid_by_name),
        "quiz": [],
    }

    week = [0] * 7  # Monday first
    for i in year:
        week[local[i].weekday()] += 1
    out["week"] = week

    gaps = [i for i in year if i and local[i - 1].year == STORY_YEAR]
    if gaps:
        i = max(gaps, key=lambda i: when[i] - when[i - 1])
        line = ex.get("silence_line")
        out["silence"] = {
            "from": int(when[i - 1]), "to": int(when[i]), "i": i, "a": who[i],
            "t": (text[i] or "")[:200],
            "line": line["line"] if line and (text[i] or "").startswith(line["match"]) else None,
        }

    obit = ex.get("obit")
    if obit:
        rx = re.compile(r"\b" + re.escape(obit["term"]) + r"\b", re.I)
        hits = [i for i in year if text[i] and rx.search(text[i])]
        months = [0] * 12
        for i in hits:
            months[local[i].month - 1] += 1
        out["obit"] = {"title": obit["title"], "months": months,
                       "last": [{"i": i, "at": int(when[i]), "a": who[i], "t": text[i][:140]}
                                for i in hits[-3:]]}

    # Picked by hand in config, by opening text; any message, reacted to or not.
    for start in ex.get("quiz", []):
        # This year's first, so a repeated phrase resolves to the recent one.
        i = next((i for i in [*year, *range(n)] if text[i] and text[i].startswith(start)), None)
        if i is None or who[i] is None:
            log(f"WARNING: quiz message not found: {start[:30]!r}")
        else:
            out["quiz"].append({"i": i, "a": who[i], "t": text[i][:280]})
    return out


# ---------------------------------------------------------------- main


def export_dataset(conn, registry, slug, cfg, thumb_stats):
    """Build one leaderboard's payload. Returns (payload, thumbnail filenames used)."""
    chat_ids = cfg["chat_ids"]
    counts_by_handle = message_counts(conn, chat_ids)
    included = people_for(registry, counts_by_handle, cfg["floor"])
    handle_to_pid = {}
    for p in included:
        for h in p["handles"]:
            handle_to_pid[h] = p["id"]
    log(f"[{slug}] {len(included)} people (>={cfg['floor']} msgs): "
        + ", ".join(f"{p['name']}({p['messages']})" for p in included))

    placeholders = ",".join("?" * len(chat_ids))

    # ---- every message in the thread, reactions included
    rows = conn.execute(
        f"""
        select m.ROWID, m.guid, m.text, m.attributedBody, m.date, m.is_from_me,
               m.associated_message_type as amt, m.associated_message_guid as agid,
               m.associated_message_emoji as emoji, m.cache_has_attachments as att,
               m.date_retracted, m.thread_originator_guid as tog,
               coalesce(h.id, '{UNKNOWN}') as handle
        from chat_message_join j
        join message m on m.ROWID = j.message_id
        left join handle h on h.ROWID = m.handle_id
        where j.chat_id in ({placeholders})
        group by m.ROWID
        order by m.date, m.ROWID
        """,
        chat_ids,
    ).fetchall()
    log(f"[{slug}] {len(rows)} rows in thread")

    def pid_of(row):
        if row["is_from_me"]:
            return handle_to_pid.get(ME)
        return handle_to_pid.get(row["handle"])

    # ---- pass 1: index real messages by guid
    by_guid = {}
    day_counts = defaultdict(lambda: defaultdict(int))
    first_ts = None
    for r in rows:
        ts = apple_ts(r["date"])
        if ts and (first_ts is None or ts < first_ts):
            first_ts = ts
        if r["amt"] == 0:
            by_guid[r["guid"]] = r

    day_zero = datetime.fromtimestamp(first_ts, timezone.utc).date()

    # Every real message in chat order. The streak and story stats walk this
    # sequence, and the context popup indexes into it; `messages` below holds
    # only the reacted subset, each pointing back here via "i".
    timeline = [r for r in rows if r["amt"] == 0]
    tl_index = {r["guid"]: i for i, r in enumerate(timeline)}

    def day_index(ts):
        return (datetime.fromtimestamp(ts, timezone.utc).date() - day_zero).days

    for r in rows:
        if r["amt"] != 0:
            continue
        pid = pid_of(r)
        ts = apple_ts(r["date"])
        if pid is None or ts is None:
            continue
        day_counts[pid][day_index(ts)] += 1

    # ---- pass 2: reaction events, with removals applied
    # keyed by (reactor, target_guid, kind) keeping the latest event, so a
    # 3000-series "removed" row cancels the 2000-series "added" row.
    latest = {}
    skipped_no_target = 0
    for r in rows:
        amt = r["amt"] or 0
        if not (2000 <= amt <= 2007 or 3000 <= amt <= 3007):
            continue
        removed = amt >= 3000
        base = amt - 1000 if removed else amt

        agid = r["agid"] or ""
        target_guid = agid.split("/", 1)[1] if "/" in agid else agid
        target = by_guid.get(target_guid)
        if target is None:
            skipped_no_target += 1
            continue

        reactor = pid_of(r)
        author = pid_of(target)
        if reactor is None or author is None:
            continue

        if base == 2006:
            kind = r["emoji"] or "?"
        elif base in TAPBACKS:
            kind = TAPBACKS[base][0]
        else:
            continue

        ts = apple_ts(r["date"])
        if ts is None:
            continue
        key = (reactor, target_guid, kind)
        prev = latest.get(key)
        if prev is None or ts >= prev[0]:
            latest[key] = (ts, removed, author, target_guid, kind, reactor)

    live = [v for v in latest.values() if not v[1]]
    log(f"{len(live)} reactions live ({len(latest) - len(live)} removed, {skipped_no_target} orphaned)")

    # ---- pass 3: only the messages that actually got a reaction
    reacted_guids = {v[3] for v in live}
    msg_index = {}
    messages = []
    decode_fail = 0
    attach_kinds = {}
    attachments = defaultdict(list)
    # Every message's attachments, not only the reacted ones: the context popup
    # shows any photo in the chat, so they all get a thumbnail.
    for g, mime, aguid, filename in conn.execute(
        f"""
        select m.guid, a.mime_type, a.guid as aguid, a.filename
        from chat_message_join j
        join message m on m.ROWID = j.message_id
        join message_attachment_join maj on maj.message_id = m.ROWID
        join attachment a on a.ROWID = maj.attachment_id
        where j.chat_id in ({placeholders}) and m.associated_message_type = 0
        order by maj.ROWID
        """,
        chat_ids,
    ):
        if g not in by_guid:
            continue
        attach_kinds.setdefault(g, mime or "")
        attachments[g].append((aguid, filename, mime or ""))

    thumbs = build_thumbs(
        {g: items for g, items in attachments.items() if not by_guid[g]["date_retracted"]},
        thumb_stats,
    )

    # Chat order, not set order: iterating the set made every export reshuffle
    # the file (and every event's message index) even when nothing had changed.
    for guid in sorted(reacted_guids, key=tl_index.__getitem__):
        r = by_guid[guid]
        ts = apple_ts(r["date"])
        text = decode_text(r["attributedBody"], r["text"])
        if r["date_retracted"]:
            text = None
            att = "unsent"
        else:
            att = None
            mime = attach_kinds.get(guid)
            if not text:
                if mime and mime.startswith("image/"):
                    att = "image"
                elif mime and mime.startswith("video/"):
                    att = "video"
                elif mime and mime.startswith("audio/"):
                    att = "audio"
                elif r["att"] or mime:
                    att = "file"
                else:
                    att = "unknown"
                    decode_fail += 1
        if text and len(text) > 280:
            text = text[:279].rstrip() + "…"
        msg_index[guid] = len(messages)
        entry = {
            "a": pid_of(r),
            "d": day_index(ts),
            "t": text,
            "x": att,
            "i": tl_index[guid],
        }
        # Only media with no text of its own — a captioned photo already has
        # something to show in the Hall of Fame.
        thumb = thumbs.get(guid) if not text else None
        if thumb:
            entry["m"] = thumb["f"]
            entry["mw"] = thumb["w"]
            entry["mh"] = thumb["h"]
            if thumb["v"]:
                entry["mv"] = 1
            if thumb["n"]:
                entry["mn"] = thumb["n"]
        messages.append(entry)

    non_attachment = sum(1 for m in messages if m["x"] in (None, "unknown"))
    if non_attachment:
        log(
            f"text decoded for {non_attachment - decode_fail}/{non_attachment} "
            f"non-attachment messages ({100 * (non_attachment - decode_fail) / non_attachment:.1f}%)"
        )

    # ---- kinds, sorted by frequency so the UI leads with what's actually used
    totals = defaultdict(int)
    for ts, _, author, guid, kind, reactor in live:
        totals[kind] += 1
    ordered = sorted(totals, key=lambda k: (-totals[k], k))
    kind_id = {k: i for i, k in enumerate(ordered)}
    label_for = {v[0]: (v[1], v[2]) for v in TAPBACKS.values()}
    kinds = []
    for k in ordered:
        if k in label_for:
            label, glyph = label_for[k]
            kinds.append({"label": label, "glyph": glyph, "tapback": True, "total": totals[k]})
        else:
            kinds.append({"label": k, "glyph": k, "tapback": False, "total": totals[k]})

    events = sorted(
        [
            [day_index(ts), reactor, author, kind_id[kind], msg_index[guid]]
            for ts, _, author, guid, kind, reactor in live
        ]
    )

    counts = {
        str(pid): sorted([d, c] for d, c in days.items())
        for pid, days in day_counts.items()
        if pid is not None
    }

    payload = {
        "generated_at": int(datetime.now(timezone.utc).timestamp()),
        "slug": slug,
        "title": cfg["title"],
        "emoji": cfg.get("emoji", ""),
        # A hand-written line for the message of the year, shown only while the
        # message it was written for (matched by its opening text) still wins.
        "moty_line": cfg.get("moty_line"),
        "day_zero": day_zero.isoformat(),
        "last_day": max(e[0] for e in events) if events else 0,
        "people": [{"id": p["id"], "name": p["name"]} for p in included],
        "kinds": kinds,
        "messages": messages,
        "events": events,
        "counts": counts,
        "timeline": build_timeline(timeline, tl_index, pid_of),
        "extras": build_extras(cfg, timeline, pid_of, included),
    }

    write_transcript(conn, slug, chat_ids, timeline, tl_index, thumbs)

    out_path = os.path.join(PUBLIC_DIR, f"data-{slug}.json")
    os.makedirs(PUBLIC_DIR, exist_ok=True)
    with open(out_path, "w") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    size = os.path.getsize(out_path)
    with_media = sum(1 for m in messages if m.get("m"))
    blank = sum(1 for m in messages if not m["t"] and not m.get("m") and m["x"] != "unsent")
    log(f"[{slug}] wrote data-{slug}.json — {size / 1024:.0f} KB, {len(events)} events, "
        f"{len(messages)} messages, {with_media} with a thumbnail, {blank} with nothing to show")

    # ---- self-check: reactions received per person
    recv = defaultdict(int)
    for e in events:
        recv[e[2]] += 1
    name = {p["id"]: p["name"] for p in included}
    log(f"[{slug}] received: " + ", ".join(
        f"{name.get(pid, pid)}={n}" for pid, n in sorted(recv.items(), key=lambda x: -x[1])
    ))
    return payload, {t["f"] for t in thumbs.values()}


def main():
    site = sys.argv[1] if len(sys.argv) > 1 else _CONFIG["defaultSite"]
    if site not in SITES:
        log(f"unknown site {site!r}; known: {', '.join(SITES)}")
        sys.exit(2)
    slugs = SITES[site]["datasets"]

    conn, tmpdir = snapshot_db()
    try:
        registry = build_registry(conn)
        thumb_stats = defaultdict(int)
        keep = set()
        manifest = []
        for slug in slugs:
            cfg = DATASETS[slug]
            payload, used = export_dataset(conn, registry, slug, cfg, thumb_stats)
            keep |= used
            manifest.append({
                "slug": slug,
                "label": cfg["label"],
                "title": cfg["title"],
                "people": len(payload["people"]),
                "reactions": len(payload["events"]),
            })

        log(f"thumbnails: {thumb_stats['made']} new from originals, "
            f"{thumb_stats['from_preview']} new from Messages previews, "
            f"{thumb_stats['reused']} cached, {thumb_stats['failed']} failed, "
            f"{thumb_stats['offloaded']} offloaded to iCloud with no copy anywhere")
        publish_thumbs(keep)

        # Datasets the site ships, in switcher order. Always written, even for a
        # one-dataset site — the app decides whether to show a switcher from this.
        with open(os.path.join(PUBLIC_DIR, "datasets.json"), "w") as f:
            json.dump(manifest, f, ensure_ascii=False, separators=(",", ":"))

        # Anything from another site would otherwise be deployed alongside this
        # one. "data.json" is the pre-multi-chat filename and is never written
        # again, but a working copy from before the rename would still ship.
        for f in os.listdir(PUBLIC_DIR):
            stale = f == "data.json" or any(
                f.startswith(prefix) and f.endswith(".json")
                and f[len(prefix):-5] not in slugs
                for prefix in ("data-", "chat-")
            )
            if stale:
                os.remove(os.path.join(PUBLIC_DIR, f))
                log(f"removed stale {f}")

        log(f"site '{site}' -> {SITES[site]['project']}: "
            + ", ".join(f"{m['label']}({m['people']}p/{m['reactions']}r)" for m in manifest))
    finally:
        conn.close()
        shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    main()
