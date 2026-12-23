# IMessage Wrapped

A reaction leaderboard and a Wrapped-style story for an iMessage group chat, as
a static site.

<img width="488" height="689" alt="Screenshot 2026-08-14 alle 1 15 59 PM" src="https://github.com/user-attachments/assets/bdef1305-675f-4fd1-898c-0991d00c4e23" />

`export.py` reads `~/Library/Messages/chat.db` read-only and emits a compact
JSON payload; the browser does all the filtering, so changing the date range or
toggling a reaction kind recomputes instantly with no server involved.

**Sections:** podium · leaderboard (total received / per-100-messages / given,
each row expanding to a per-reaction breakdown) · a hall of fame of the
most-reacted messages, photos and videos included · a who-reacts-to-whom matrix
· a monthly trend. Tapping a message opens the chat around it.

## The story

The ring around the chat's icon opens a full-screen story: tap the sides to move,
hold to pause. Cards stay up for 9 seconds (`CARD_MS` in `web/src/story/Story.tsx`;
a card can set its own `ms`), and a chat older than this year can also be played
as all time.

A card only appears when the chat has the data for it. Besides the reaction
cards, some are worked out from message text at export time (`build_extras` in
`export.py`):

| Card | Shows |
|---|---|
| Rent free | Whose name comes up most in everyone else's messages |
| Left on read | Whoever asks the whole chat things most, and every ask that got no reply within an hour |
| Weekend chat | Messages by weekday, if Friday and Saturday carry the week |
| The silence | The year's longest gap, if it's 5 days or more, and what ended it |
| In memoriam | A word the chat stopped using |
| Who said it? | A five-question quiz, drawn at random from messages you pick |

The wording and picks for a chat go under its `extras` in `config.json`. All of
it is optional:

| Key | What it does |
|---|---|
| `nicknames` | Other names that count as a person for Rent free, keyed by their name in `people.json` |
| `songs` | Background music: Apple Music track ids and who sent each one |
| `quiz` | Opening words of messages for the quiz, from any year. Needs at least 5 |
| `obit` | The word for In memoriam, and the card's title |
| `silence_line` | A closing line for The silence, shown only while `match` still fits the message that broke it |

A song's id is the number after `?i=` in its Apple Music link, or at the end of a
`/song/` link. The export looks ids up with Apple and stores links to the
30-second previews, so the site streams them from Apple. Songs shuffle on every
opening, and browsers hold sound until the first tap. The export log warns about
any song or quiz message it couldn't find.

The recap year is set in two places that have to match: `STORY_YEAR` in
`export.py` and `YEAR` in `web/src/story/stats.ts`.

## Your chat data never enters this repo

Message text, photo thumbnails, `people.json`, `aliases.json` and `config.json`
are all gitignored. They're derived from `chat.db` and rebuilt in about 30
seconds, so there's nothing to gain by committing them — and git history doesn't
forget. Only code is tracked.

The deployed site is different: it includes the text of every message, for the
chat popup, and anyone with the link can open it.

## Setup

```sh
python3 -m venv .venv && ./.venv/bin/pip install pytypedstream
(cd web && npm install)

cp config.example.json config.json     # chat ids, Vercel project, OG block
cp aliases.example.json aliases.json   # optional: handles that are one person
```

To find a chat's `chat_ids`, query the database directly:

```sh
sqlite3 ~/Library/Messages/chat.db \
  "select ROWID, display_name, count(*) from chat c
     join chat_message_join j on j.chat_id = c.ROWID group by 1 order by 3 desc limit 20"
```

A thread iMessage has re-keyed shows up as **several rows with the same
participants** — list all of them in `chat_ids` and they're unioned, or you'll
export half the history.

Then generate the roster and edit the names:

```sh
./.venv/bin/python export.py            # writes people.json from Contacts
# edit the display names in people.json, then:
./refresh.sh
```

Requires macOS (`sips` for thumbnails, `ffmpeg` for video poster frames) and a
terminal with **Full Disk Access** — `chat.db` and `~/Library/Messages/
Attachments` are both TCC-protected. Without the grant it fails at
`snapshot_db()` with `Operation not permitted`; that's the permission, not a bug.

## Refreshing

```sh
./refresh.sh            # config.json's defaultSite
./refresh.sh <site>     # one named site
./refresh.sh all        # every site, in turn
```

~20 seconds once thumbnails are cached; the first run also converts every
reacted photo and video (~1 minute for a few hundred). Conversions live in
`.thumbcache/`, *not* `web/public/media` — public/media is disposable and
rebuilt on every run, so the cache is what keeps a refresh cheap.

## More than one chat

Add a dataset to `config.json` and list its slug under a site. The app grows a
chat switcher on its own when a deployment ships more than one; nothing else
changes. Several chats can share a site, or each can have its own — separate
deployments matter when the chats are different groups of people, since one link
would otherwise show them each other's photos and messages.

`config.json` is the single source for datasets, Vercel ids and the Open Graph
block. `export.py`, `refresh.sh` and `web/vite.config.ts` all read it.

To work on two sites side by side, give each its own data folder with
`PUBLIC_DIR`, which both the exporter and Vite read:

```sh
PUBLIC_DIR="$PWD/web/.preview/<site>" ./.venv/bin/python export.py <site>
(cd web && SITE=<site> PUBLIC_DIR=.preview/<site> npx vite --port 5174)
```

## Layout

| Path | What it is |
|---|---|
| `config.json` | Chats, sites, Vercel ids, OG block. **Gitignored** — see `config.example.json` |
| `export.py` | Reads `chat.db` read-only; writes `web/public/data-<slug>.json`, `chat-<slug>.json`, `datasets.json`, `media/` |
| `people.json` | Handle → person registry. **Hand-edit the names here.** Gitignored — see `people.example.json` |
| `aliases.json` | Handles that are the same human, for first generation only. Gitignored |
| `.thumbcache/` | Every thumbnail ever converted, keyed by attachment GUID. Never deployed |
| `web/` | Vite + React app |
| `web/src/story/` | The story: cards, quiz, music |
| `web/audit.mjs` | Mobile audit: overflow, tap targets, filter math. `node audit.mjs <outdir>` |
| `web/make-og.mjs` | Renders `web/public/og.png`, the link-preview image, for one site |
| `refresh.sh` | export → og image → build → deploy |

## Deploy notes

Deploys run from `web/`, **not** `vercel deploy dist` — passing a path makes
Vercel treat that directory as its own project root and silently create a second
project named "dist". `web/vercel.json` skips install and build so the prebuilt
`dist/` is served as-is.

`web/.vercelignore` patterns are anchored with a leading slash on purpose:
gitignore semantics match at any depth, so a bare `index.html` would also strip
`dist/index.html` and ship a deployment with no entry point.

Nothing here is wired to GitHub — `./refresh.sh` deploys straight from your Mac,
so pushing a commit does not redeploy.
