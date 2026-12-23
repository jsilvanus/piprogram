# piprogram

Content for distribution: hymns, slides, PPTX, Canva integration and the stage page.

Extracted from `jsilvanus/pimatrix` (`packages/api/src/pipgm`).

## Build and test

```bash
pnpm install
pnpm run build   # tsc -p tsconfig.json -> dist/
pnpm test        # build, then node --test (no test files yet)
```

Requires Node.js 24 or later. Dependencies: `typescript` and `@types/node` only.

## Seam interfaces

The code does not import from pimatrix. The two types it used to take from there are defined locally in `src/types/external.ts`:

- `ManagedStreamSnapshot`: the stream fields the service reads and writes (`state`, `jobId`, `attempt`, `lastError`, `stderrTail`).
- `PiMatrixEventBroker`: the single `emit({ type, data })` method the service calls. It is optional at the call site.

A host that embeds piprogram must provide objects that satisfy these interfaces. They are not copies of the pimatrix implementations.

## HTTP API (1.0)

`pnpm start` runs the PiPGM API (`PIPGM_PORT`, default 3200; `PIPGM_HOST`, default 127.0.0.1; `PIPGM_API_KEY` required for any non-loopback host). Routes and error shapes match the old pimatrix `/api/v1/pipgm/*` routes, so clients keep working; the contract is `openapi/openapi.yaml`.

- Pipelines: list, read, config, control, ftb, audio, playlist add/remove
- Playlist: `GET /pipelines/:id/playlist/steps` lists every step of the playlist in order (item, step, label, `thumbnailUrl` when prepared, `isActive`); `PUT /pipelines/:id/playlist/order {itemIds}` replaces or reorders it atomically (422 `UNKNOWN_ITEMS`, nothing changes then; the same item may be listed more than once, each copy is its own playlist entry with an `entryId`; ids may be item ids or existing entry ids, and entry ids keep a copy's identity through a reorder; the active entry stays when it is still listed; `DELETE /playlist/:id` and `control {entryId}` accept an entry id)
- Library items: list, read, hymn, YouTube, media, PPTX, asset bytes
- Stage page: `GET /pipgm/:pipelineId/stage`
- Slide frame: `GET /api/v1/pipgm/pipelines/:pipelineId/frame.png?width=&height=&alpha=` renders the current stage as a PNG (default size = the pipeline resolution). `alpha=1` leaves the stage background out, so the picture keeps alpha. It needs a headless Chromium: `PIPGM_CHROMIUM` (default `chromium`; `PIPGM_CHROMIUM_NO_SANDBOX=1` only when running as root). Without one it answers 503. One long-lived headless Chromium is started on the first render and driven over the DevTools protocol (`src/cdp.ts`, the WebSocket built into Node 24; no browser library), one page per render. Renders wait in a queue: `PIPGM_RENDER_CONCURRENCY` (default 1) run at once. The browser is shut down after `PIPGM_CHROMIUM_IDLE_MS` without a render (default 60000, 0 = never) and replaced after `PIPGM_CHROMIUM_MAX_RENDERS` renders (default 200, 0 = never), after a crash or after a render that times out (30 s); a render that meets a dead browser is retried once on a fresh one. Its profile directory is a temp directory removed when the browser stops. Tests use a fake browser and DevTools socket; a real Chromium (Chrome 1xx) was tried by hand on a development machine, not on the Pi. A fade to black is not applied to the picture; read `fadeToBlack` from the pipeline.
- Pipeline snapshots carry `slideFeed`: the frame path, the real size, the aspect (portrait is 9:16 at 1080x1920, not the projectors' 10:16 preset) and `hasSlide`.

Writes need `Authorization: Bearer <key>` or `x-api-key` when a key is set. Reads stay open.

Not in 1.0: the Canva Connect export route (`items/:id/canva/export`); the push and the export-package routes are below. The effects bridge that pimatrix used for PiPGM fades and mutes is not here; a host that needs it should listen for the pipeline snapshots.

## Slide files (PowerPoint, OpenDocument, PDF)

`POST /api/v1/pipgm/items/pptx {filename, dataBase64, title?, type?, useAt?}` takes `.pptx`, `.ppsx`, `.ppt`, `.pps`, `.odp` and `.pdf` (CLI: `piprogram items upload-slides <file>`). The item is there at once; one picture per slide is then made in the background (`src/slide-convert.ts`), one file at a time and at the lowest CPU priority. `pptx.conversion.state` of the item is `queued`, `converting`, `done`, `failed` or `unavailable`, with `error`.

- **Programs needed:** LibreOffice (`PIPGM_SOFFICE`, default `soffice`) and poppler's pdftoppm (`PIPGM_PDFTOPPM`, default `pdftoppm`). On Debian: `sudo apt install --no-install-recommends libreoffice-impress-nogui poppler-utils`. A PDF needs only pdftoppm. Without them the state is `unavailable` and a `.pptx` is shown as plain text slides, as before.
- On the Pi, set `PIPGM_SOFFICE` to `deploy/soffice-scope.sh`: it runs LibreOffice in its own systemd scope with a memory limit, so a heavy file cannot disturb the feeds.
- Each slide is one step, in its finished form: animations and transitions are not kept, hidden slides are left out. A font that is not installed on the machine is replaced by a similar one, so use a PDF when the exact look matters.
- A conversion cut off by a restart is marked failed. `POST /items/{id}/slides/convert` (CLI: `items convert-slides <id>`) makes the pictures again, also for files uploaded before this existed.
- Tests: `src/slides.test.ts` (one test runs the real programs and is skipped without them). Not tried on the Pi.

## Who added an item

An item stores only a random creator UUID. The creator map on the Pi (`PIPGM_CREATOR_MAP`) links it to a Tunnus subject. When a page shows the names, `POST /api/v1/pipgm/creators/names` (needs the API key) asks Tunnus for them. Names are kept in memory for ten minutes and never written to disk or to the log.

To turn it on, set `PIPGM_TUNNUS_NAMES_URL` (`<issuer>/api/v1/subjects/names`) next to the lookup settings `PIPGM_TUNNUS_TOKEN_URL`, `PIPGM_TUNNUS_LOOKUP_CLIENT_ID`, `PIPGM_TUNNUS_LOOKUP_CLIENT_SECRET` and `PIPGM_TUNNUS_LOOKUP_RESOURCE`, and give the client the `subject:name` scope in Tunnus. Items added with a PIN, and items added before the Tunnus login was passed on, have no name.

## Usage log

piprogram records when each item was on a feed (`shown`) or played (`played`): start, end, length, feed (`src/usage-log.ts`). Nothing has to be pressed. `GET /api/v1/pipgm/usage` lists it, newest first, filtered by `itemId`, `q`, `type`, `feed`, `from`, `to` (local days) and `minSeconds`; the answer also has totals per item. CLI: `piprogram usage [--item <id>] [--from ...] [--totals]`.

- It tells what a feed carried, **not** whether that feed was routed to a projector or the stream, and rehearsals are in it too.
- A fade to black ends an entry; the same item back on the same feed within a minute continues it. Items on a feed for less than about a second are not caught.
- The days marked by hand (`usedOn`) appear as `marked` entries. They stay on the item and are not made automatically.
- No person is recorded. Entries stay when the item is deleted.
- Stored as `piprogram/usage/<YYYY-MM>.json` in the same store as playlists. After a power cut an entry has no known end (`interrupted`).

## Saved playlists

A saved playlist is a named list of library items (`piprogram.playlist/1`, see `src/playlist-store.ts`): per entry the item id, with kind, title and, for a hymn, its number as a fallback match. It holds no slides or bytes. Each one is a JSON file `piprogram/playlists/<id>.json` in the same store as the library (pistorage when `PIPGM_STORAGE_URL` is set, memory otherwise). Writes need the API key; a store that cannot be reached answers 503 `STORAGE_UNAVAILABLE`.

- `GET /api/v1/pipgm/playlists` (summaries, newest first), `POST` (create, 201), `GET|PUT|DELETE /playlists/{id}`. Invalid documents answer 422 `INVALID_PLAYLIST` with every problem in `error.errors` (name 1 to 120 characters, at most 500 items).
- `POST /pipelines/{id}/playlist/save {name, playlistId?}` saves a feed's current playlist (201), or replaces the saved one named by `playlistId` (200).
- Entries are a library item (`itemId`) or a pause marker (`{pause: true, label?}`), and an item can carry `advanceSeconds` (above 0, at most 3600). **These are stored and exchanged only**: nothing on a feed acts on them yet, and a load skips pause markers (`report.skipped`).
- `POST /playlists/generate {date, name?, orientation?}` returns a draft (a playlist document, not saved) from the items whose `useAt` overlaps that day: hymns first, then slide decks, Canva, images, video, then by time of day and age; audio is left out. The operator edits it, then saves or loads it.
- `POST /pipelines/{id}/playlist/load {playlistId, mode?: replace|append, strict?}` puts a saved playlist on a feed **without touching what is on air**: the active item and its step stay. If the new list does not hold the item on air, that item is carried first in the list until the feed moves on (so Next goes to the first new item) and is then dropped; it is never stored. Nothing is cued when nothing was active. Entries are matched by id, else by kind and title (newest item), else a hymn by number. Entries that match nothing come back in `report.missing` (with `strict`, any of them answers 409 and nothing changes); append adds repeats too (`report.duplicates` stays empty). Tests: `src/server.test.ts`.

## Audio and the basic image

Each of the three feeds has **visual content** (the active item, or black) and, separately, **audio content** (a track). A video item carries its own sound as before. piprogram only outputs the feed; where the sound ends up after the Atlona (the PA, via the left projector on output 1) is not its concern.

- **Arm state:** sound is off by default. `POST /pipelines/:id/audio {audioEnabled:true, armSeconds?}` arms it for `armSeconds` (default `PIPGM_AUDIO_ARM_SECONDS`, 900; at most 3600). When the time ends the feed is disarmed by itself, the track stops, and video items on it go silent. `audioArmedUntil` shows the end.
- **Play:** `POST /pipelines/:id/audio/play {itemId, loop?, volume?}` starts an audio library item (create one with `POST /items/media {kind:"audio"}`). Refused with 409 `AUDIO_NOT_ARMED` unless armed. `POST .../audio/stop` stops the track and leaves the feed armed. The sound fades in over 1.5 s.
- **Gain cap:** `PIPGM_AUDIO_MAX_VOLUME` (default 60) is the highest volume any feed plays at. `volume` is what was asked for, `effectiveVolume` what the stage plays (applies to video items too).
- **Levels (whisper, normal, loud, shout):** instead of a number, `volume` can be given as `level` on `POST /pipelines/:id/audio` and `.../audio/play` (CLI: `pipelines audio-play <id> <itemId> --level loud`; `piprogram audio levels` and `GET /api/v1/pipgm/audio/levels` show the numbers). The numbers behind the names are set with `PIPGM_AUDIO_LEVELS`, for example `PIPGM_AUDIO_LEVELS=whisper=8,normal=25,loud=45,shout=60` (names not listed keep their default; values must rise whisper < normal < loud < shout). **The built-in defaults (8, 25, 45, 60) are provisional guesses, not measurements:** the real values are meant to be found by listening tests in the church and then set in the env. A level is still capped by `PIPGM_AUDIO_MAX_VOLUME` (default 60), so `shout` can only be louder than 60 if the cap is raised on purpose. `volume` and `level` together are refused (422). Tests: `src/audio-levels.test.ts`.
- **Kill switch:** `POST /api/v1/pipgm/audio/kill` stops every track, disarms and mutes all feeds at once (CLI: `piprogram audio kill`). It needs the API key like any write.
- **Basic image:** `PUT /pipelines/:id/basic-image {itemId|null}` picks an image library item that a feed shows when nothing else is active. The default stays black.
- **Text to speech (prepare):** `POST /api/v1/pipgm/tts/prepare {text, voice?}` renders the phrase to a WAV ahead of time and returns it as an audio library item (CLI: `piprogram tts prepare "<text>"`); play it later with `audio/play`. The same text and voice give the same item back (200, `cached`). Engine: [Piper](https://github.com/rhasspy/piper), offline, with Finnish voices such as `fi_FI-harri-medium`; piprogram does not bundle it. Install the binary and put the voice files (`<voice>.onnx` and `<voice>.onnx.json`) in a directory, then set `PIPGM_TTS_MODEL_DIR` (and `PIPGM_TTS_VOICE`, `PIPGM_TTS_PIPER`, `PIPGM_TTS_TIMEOUT_MS`). Without `PIPGM_TTS_MODEL_DIR` the route answers 503 `TTS_NOT_CONFIGURED`. Check the licence of the voice you choose.
- **Generic library (types, filters, active folder):** every library item has a *type* the user filters by: `sound`, `tts`, `hymn`, `song`, `image`, `video`, `slides`, `canva`, or any short lowercase name (`jingle`, `prayer`). The default follows the item's kind (prepared speech is `tts`, other audio `sound`); set it on upload (`type`), on a hymn/song (`POST /items/hymn {type: "song"}`) or later with `PATCH /items/{id} {title?, type?}` (`type: null` = default). `GET /items` takes `type`, `kind`, `q`, `usedFrom`/`usedTo` (items whose `useAt` overlaps the range), `unscheduled`, `sort`, `limit`, `offset` and answers `{items, total, types:[{type,count}]}` for filter chips (`src/library-query.ts`). **Sound upload:** `POST /items/media {kind: "audio", ...}` accepts any audio format (wav, mp3, m4a, ogg, flac, webm from a browser recording; `recorded: true` marks a recording); ffmpeg converts it to a 48 kHz stereo mp3 and reads its length (`src/audio-upload.ts`; a valid PCM WAV is kept as it is; `PIPGM_AUDIO_CONVERT=off` stores files as sent; `PIPGM_FFPROBE` names ffprobe; 422 `AUDIO_UNREADABLE`/`AUDIO_TOO_LONG`). Prepared TTS phrases are ordinary sound items of type `tts`. **Active folder:** `GET /library/active?date=` lists the items whose `useAt` covers the day (default today in `PIPGM_TIMEZONE`) plus the ones added by hand (`PUT/DELETE /library/active/{itemId}`, `DELETE /library/active` clears the hand-picked ones), each with a `reason` (`date`, `manual`, `both`); `POST /library/active/playlist {name, date?, itemIds?, includeAudio?}` saves a playlist from it (sound items are left out unless `includeAudio`; they play through `audio/play`). Only the hand-picked ids are stored (one JSON in the blob store). CLI: `items list --type ... --from ... --to ...`, `items upload-sound`, `items set`, `library active|active-add|active-remove|active-clear|active-playlist`. **Hymnals:** a hymn number carries its book as a prefix: `123` or `VK 123` is the Virsikirja, `LV 12` is Lasten virsi (stored as `LV 12`; the stanza text is split on blank lines, one slide per stanza). Any 1-6 letter prefix works; `PIPGM_HYMNALS` (`VK=Virsikirja,LV=Lasten virsi`, or a JSON array of `{prefix, name}`) sets the names, VK is always there. `GET /items?hymnal=LV,VK` shows only hymn items of those books and the answer adds `hymnals:[{prefix,count}]` (chips) and `hymnalList`; `GET /hymnals` lists the configured books; CLI `items list --hymnal LV`. Playlists saved with a hymn number match by book and number. Linking hymns and songs to liturgos-musicus / simple-music-reader is not built. Tests: `src/library.test.ts` (the ogg conversion runs a real ffmpeg and is skipped without one).
- **Limits on audio files** (prepared speech and uploads alike): `PIPGM_TTS_MAX_CHARS` (500 characters of text), `PIPGM_TTS_MAX_SECONDS` (60 s; a WAV is read from its header, so an upload longer than this is refused with 422), `PIPGM_AUDIO_MAX_BYTES` (20 MB; uploads over it get 413). Prepared phrases are cached on disk in `PIPGM_CACHE_DIR` (default `./data/cache/tts`, a WAV plus a small JSON per phrase), survive restarts and are streamed from the file (with Range), not held in memory; their ids are stable (`tts-<hash>`). Beyond `PIPGM_TTS_MAX_ITEMS` (50) or `PIPGM_TTS_MAX_TOTAL_BYTES` (100 MB) the oldest is dropped (never the one that is playing). One render runs at a time and at most three wait (429 `TTS_BUSY`).
- **Uploading WAV files:** `POST /items/media {kind:"audio", filename, mimeType:"audio/wav", dataBase64}` is the same as preparing; a valid WAV within the limits becomes an audio item with its duration. Other audio formats (mp3 and so on) are only size-checked.
- **The stage page is silent unless opened with `?audio=1`** (`/pipgm/:id/stage?audio=1`): no track, and video items stay muted. That is the link the page worker uses to capture a feed's sound; a preview opened at a desk, a frame render (`frame.png`, the piswitch sync) and the publisher's screenshots never play sound. The browser that plays it must be allowed to autoplay (for Chromium: `--autoplay-policy=no-user-gesture-required`).
- A non-looping track that has finished stays in the snapshot as `audioTrack` until it is stopped or the arming ends. Tests: `src/audio.test.ts`. Not tried on the Pi or with a real PA.

## Publishing the feeds to MediaMTX

piprogram can push PiPGM1-3 to MediaMTX itself, so pimatrix does not have to poll for pictures. Set `PIPGM_PUBLISH_RTSP_BASE` (for example `rtsp://127.0.0.1:8554`); the stream of `PiPGM1` is then `<base>/PiPGM1`, the same names pimatrix already routes. Without it nothing is published.

- One long-running ffmpeg per feed reads PNG frames from stdin (`image2pipe`) and publishes H.264 over RTSP (TCP). A timer writes the current picture at `PIPGM_PUBLISH_FPS` (default 5). A slide change only swaps the picture the timer writes, so the stream never drops and there is no black gap on the HDMI side (the old route restarted ffmpeg per slide). ffmpeg restarts by itself with a growing delay if it dies; a changed output size (orientation) restarts it once.
- A fade to black or an empty pipeline publishes a black frame, it does not take the stream down. The basic image, when set, shows as the visual of an idle feed.
- **Chroma key colour (ATEM feeds):** `PUT /pipelines/:id/config {keyColor: "#00b140" | null}` (CLI: `pipelines key <pipelineId> <#rrggbb|green|blue|off>`). Off (`null`) by default, so projector feeds keep the normal stage background. When set, the feed's stage background and every transparent area of its content (alpha PNGs from Canva, letterbox bars) are filled with that colour before the frame is published, and the ATEM keys it out. Alpha PNG assets are stored as they came in; only the published picture changes. A keyed feed renders its own pictures and does not use the prepared step pictures (those carry the normal background). A fade to black is still black. The setting is per feed, kept in `feed-settings.json` in `PIPGM_CACHE_DIR` (default `data/cache`).
- Settings: `PIPGM_PUBLISH_RTSP_BASE`, `PIPGM_PUBLISH_FPS` (1-30), `PIPGM_PUBLISH_ENCODER` (`auto` default, `libx264` or `h264_v4l2m2m`), `PIPGM_ENCODER_FALLBACK` (`off` disables the fallback below), `PIPGM_FEED_IDLE_STOP_SECONDS` (default 0 = off), `PIPGM_FEED_INPUT` (`raw` default, or `png`), `PIPGM_FFMPEG` (binary). `GET /api/v1/pipgm/feeders` (CLI `piprogram feeders`) shows each feed's state (`running`, `idle-stopped` or `stopped`), the encoder in use and whether a fallback happened.
- **Encoder `auto`:** on Linux, one probe at start (`ffmpeg -hide_banner -encoders`, cached) picks `h264_v4l2m2m` when listed, else `libx264`; other platforms use `libx264`. If a feeder ffmpeg using `h264_v4l2m2m` exits within about 3 seconds of starting, all feeders restart with `libx264`, the fallback is remembered until the process ends and one warning is logged. An explicit `h264_v4l2m2m` falls back the same way unless `PIPGM_ENCODER_FALLBACK=off`; an explicit `libx264` never changes.
- **Idle stop:** with `PIPGM_FEED_IDLE_STOP_SECONDS` > 0, a pipeline with no active item, no basic image and an empty playlist for that long gets its ffmpeg stopped (the RTSP path goes away, state `idle-stopped`). It starts again on the next pass (250 ms) once a slide appears. Pre-warm: a loaded playlist counts as armed, so the feeder runs (and is started) as soon as a playlist is loaded, before the first slide is shown. A fade to black with an item on air is not idle. A route to an idle-stopped feed has no stream until it restarts.
- **Sound on the feeds (opt-in):** set `PIPGM_PUBLISH_AUDIO=1` and every published feed carries an AAC track (48 kHz stereo, 96 kb/s) next to the picture. It is silent until an audio library item (prepared TTS or an uploaded WAV/mp3) is played on an armed feed (`audio/play`); then that track is heard on that feed's stream only, at the feed's effective volume (the gain cap applies), with the usual 1.5 s fade-in and a short fade-out on stop, arming timeout or the kill switch. The audio item is decoded once per play (ffmpeg, at most 5 minutes) and written as PCM on a second pipe of the feed's single ffmpeg, so the stream never drops when sound starts or stops. A feed that has a track playing is not idle-stopped. Which feed is heard in the PA is decided by routing: the feed that pimatrix sends to hdmi0 (left projector, Atlona input 3) is the sound feed. Without `PIPGM_PUBLISH_AUDIO` the streams have no audio track, as before. Video items still publish only their picture. Tests: `src/feed-audio.test.ts` (fake ffmpeg; the real ffmpeg args were run once to a file and probed: h264 + aac, tone present). Not tried against MediaMTX, pimatrix or the Pi.
- **Feed input:** with `PIPGM_FEED_INPUT=raw` (default) a new picture is decoded once by a one-shot ffmpeg into a raw yuv420p frame (even size, same `trunc(iw/2)*2` rule as before) and the long-lived publisher reads raw frames (`-f rawvideo`), so it no longer PNG-decodes the still every second. If that conversion fails, the PNG itself is fed for that picture (a warning is logged; the publisher restarts once to switch input type). `png` keeps the old behaviour (ffmpeg decodes the PNG each tick) as a fallback. Not verified on the Pi.
- **Do not run two publishers.** Turn pimatrix's own PiPGM publishing off (`PIMATRIX_PIPGM_FEED=publish-off`) before enabling this, or both fight for the same stream names.
- Video and embedded items show only their still frame here; moving content needs the live route. Tests: `src/feeder.test.ts` (fake ffmpeg); the PNG frames and the picture swap were checked against a real ffmpeg once. Not tried against MediaMTX or on the Pi.

## Runtime switches: publishing and local audio

Both are set through the API (and so through pigateway, never by editing env files) and kept in the cache directory, so they survive a restart. Both are **off by default**.

- **Publishing:** `GET/PUT /api/v1/pipgm/publish {enabled, feeds, rtspBase, audio}` (CLI: `piprogram publish status|on <rtspBase>|off|audio on|off|feed <PiPGM1-3> on|off`). Each feed publishes on its own: `{"feeds":{"PiPGM2":true}}` starts only that feed's ffmpeg and leaves the others untouched; `enabled` switches all three at once and is true while any feed publishes. An address (`rtspBase`) alone starts nothing, and all feeds are off by default. Settings stored before per-feed switches meant all three. Turning feeds on starts the feed publishers (see "Publishing the feeds to MediaMTX"); a change of address or sound restarts them once. `PIPGM_PUBLISH_RTSP_BASE` and `PIPGM_PUBLISH_AUDIO` now only seed the **first** start, when nothing has been stored (so an existing deployment keeps working); once a setting has been stored, it wins, including "off". The encoder probe (`ffmpeg -encoders`) runs when publishing is first switched on. Without a stored setting and without the env, publishing is off. Do not run two publishers (pimatrix `publish-off`).
- **Local audio (TTS straight to the HDMI sound):** `GET/PUT /api/v1/pipgm/local-audio {enabled, devices}` sets whether it is on and the ALSA device of each Pi HDMI output (`{"hdmi0":"hdmi:CARD=vc4hdmi0","hdmi1":"hdmi:CARD=vc4hdmi1"}`; letters, digits and `. _ : , = / -` only; `null` removes one). `PIPGM_LOCAL_AUDIO_DEVICES` (`hdmi0=...,hdmi1=...`) only seeds the devices; it stays off until switched on. `POST /api/v1/pipgm/audio/speak {itemId, level|volume, dryRun}` plays an audio item (for example prepared TTS) with `aplay` on the output that reaches the PA, with the same `PIPGM_AUDIO_MAX_VOLUME` cap and levels as the feeds (default level `normal`). `dryRun` checks everything and reports what would play without decoding or playing. `POST /api/v1/pipgm/audio/speak/stop` and the kill switch stop a phrase that is playing. CLI: `piprogram speak <itemId> --level loud [--dry-run]`, `piprogram local-audio ...`.
- **Which output is it?** piprogram does not decide. pigateway reports it (`PUT /api/v1/pipgm/audio/sound-output {output: "hdmi0"|"hdmi1"|null}`), working it out from the Atlona route and pimatrix's wiring of the Pi outputs. A report older than 30 s counts as unknown, and `speak` then answers 409 `SOUND_OUTPUT_UNKNOWN` rather than play into a route that may have changed. `GET .../audio/sound-output` shows the report.
- **Sharing the card:** an ALSA `hdmi:` device is exclusive. If a pimatrix player (ffplay) has that card open for the stream's sound, `aplay` cannot open it; keep the player silent on that output, or use `dmix:` devices on both sides. Unverified on the Pi. Tests: `src/runtime-config.test.ts`.

## Keeping the library in pistorage

By default the media library (uploaded images, audio, video, .pptx files, hymns, Canva items) lives in memory and is gone after a restart. Set `PIPGM_STORAGE_URL` (for example `http://127.0.0.1:3700`) to keep it in [pistorage](https://github.com/jsilvanus/pistorage), which stores the files in S3 and caches them on the Pi.

| Variable | Meaning |
|---|---|
| `PIPGM_STORAGE_URL` | pistorage base URL. Unset = memory only. |
| `PIPGM_STORAGE_API_KEY` | pistorage key, sent as a Bearer token on reads and writes (pistorage wants it for both when it has a key). |
| `PIPGM_HYMNALS` | Known hymnals: `VK=Virsikirja,LV=Lasten virsi` (default) or a JSON array of `{prefix, name}`. |
| `PIPGM_STORAGE_PREFIX` | Key prefix, default `piprogram/library`. |

- Each item is stored as `<prefix>/items/<id>.json` and its bytes as `<prefix>/assets/<assetId>`. The bytes are written first, so a listed item always has them.
- At start the items are read back and ids continue after the highest stored one. File bytes are fetched from pistorage when a browser or the stage asks for them (503 if pistorage is down, never a silent empty file).
- A write that fails (pistorage or the bucket is down) keeps the item in memory as *unsaved* and is retried every minute. `GET /api/v1/pipgm/library/storage` lists unsaved items and the last error. If pistorage is down at start, loading is retried the same way.
- `DELETE /api/v1/pipgm/items/{itemId}` removes the item, its files and its places in the playlists.
- **Live playlists** survive a restart: each feed's playlist (item ids, in order) is written to `<prefix>/live/<pipelineId>.json` whenever it changes (retried like items; nothing is written before the stored ones have been read, so a store that was down at start cannot be overwritten). At load the items are put back from the library; ids that are gone are skipped and reported. No item is active after a restart (the feeds stay black until cued). Prepared speech items are not stored, so they drop out.
- Prepared speech is not stored there: it is rebuilt from text and stays in `PIPGM_CACHE_DIR`.
- Canva exports are links, not files, so there is nothing to keep (and no retention deadline) for them yet.
- Not run against a real pistorage or S3; the tests use a fake store and a fake fetch.

## Prepared step pictures and thumbnails

For slide, hymn, image and Canva items piprogram can keep a picture and a small thumbnail of every step, so that a step going on air is read, not rendered by Chromium, and the UI has thumbnails.

- `POST /api/v1/pipgm/items/{id}/prepare {orientation?}` (landscape by default) renders the steps that have no picture yet, one at a time in the background (202; poll `GET .../steps`). `GET /api/v1/pipgm/items/{id}/steps?orientation=` lists the steps with `prepared`, `imageUrl` and `thumbnailUrl`; the pictures are `.../steps/{n}/image.png` and `.../thumbnail.jpg` (320 px wide JPEG, scaled with ffmpeg, `PIPGM_FFMPEG`).
- Pictures are stored in the same store as the library (`PIPGM_STORAGE_URL`, keys `piprogram/steps/<item>/<version>/<orientation>/<n>.png`). The version is a hash of the item's steps and the output size, so an edited item never shows an old picture; old versions are removed when a new one is prepared, and deleting the item removes its pictures. Without `PIPGM_STORAGE_URL` they are kept in memory only.
- The feed publisher uses a prepared picture when there is one and otherwise renders as before, then keeps what it rendered for next time. Video, audio and YouTube items have no step pictures (422).
- Thumbnails are made here, not in pistorage. Not run with a real Chromium, ffmpeg or pistorage; the tests use fakes.

## Canva export packages

The Canva side exports the pages and delivers them to piprogram, which keeps them (nothing is downloaded from Canva by piprogram).

1. `POST /api/v1/pipgm/items/canva {designId|embedUrl, title, ...}` creates the Canva item (201).
1b. `useAt` (optional, on the create call or later with `PUT /api/v1/pipgm/items/{id}/use-at`) says when the presentation is meant to be used: `2026-11-08`, `2026-11-08T10`, `2026-11-08T10:30` or `2026-11-08/2026-11-10`, several separated by commas. It is stored with the item and every file in pistorage, which then fetches them into the Pi cache 48 hours before and keeps them there until 6 hours after (`PIPGM_TIMEZONE`, default Europe/Helsinki, for dates without a zone). The format is in `src/use-at.ts`, a copy of pistorage's. Changing the date later does not send the files again: pistorage changes the date of each stored object in place (`POST /api/v1/use-at`, needs a pistorage with that call), including the prepared step pictures; only the small item JSON is rewritten. Step pictures made afterwards carry the item's date.
2. `POST /api/v1/pipgm/items/{id}/canva/export-package[?orientation=landscape|portrait|landscape,portrait]` delivers the pages as a zip (`Content-Type: application/zip`) or as JSON `{pages:[{filename, mimeType?, pageNumber?, dataBase64}]}`. It answers **202 with a task** (`taskId`, `Location: /api/v1/pipgm/tasks/{taskId}`) at once; the upload progress is the sender's own.
3. `GET /api/v1/pipgm/tasks/{taskId}` reports `state` (`queued`, `unpacking`, `preparing`, `ready`, `failed`), `progress` (0 to 1, never goes back), `pages.total`, `pictures {done,total}` (a step picture with its thumbnail each, per orientation), `saved` (stored in the library store; not needed for ready), `ready` and `error`. `ready: true` means the item can go on air with its pictures prepared; thumbnails are then at `items/{id}/steps/{n}/thumbnail.jpg`.

Details: pages are numbered by the last number in the file name (page-2 before page-10; else natural file order; an explicit `pageNumber` in JSON wins); folders, `__MACOSX`, dot files and non-images (png, jpg, webp) in the zip are ignored; zip64, encrypted entries, more than 300 entries, an entry over 25 MB or 250 MB unpacked are refused (the task fails with the reason). The pages become library assets and the item switches to showing them as slides; the page files and the item JSON get a retention deadline of `PIPGM_CANVA_RETENTION_DAYS` (default 60, 0 = forever) in the store, after which pistorage deletes them. A second package for the same item replaces the first (409 while one is still running). Tasks are kept in memory (the last 50 finished ones), so a restart forgets them; the item itself is stored. The request body limit is 50 MB. Not tried against the real Canva plugin.

Screenshots of the stage page now carry a `<base href>` pointing at this server (`PIPGM_PORT`, or the `selfUrl` option), because the browser loads the page from a temporary file and relative asset URLs such as `/api/v1/pipgm/assets/...` did not resolve before.

## Generated client and CLI

`src/generated/` is generated from `openapi/openapi.yaml` with `openapi-typescript-codegen` (`pnpm run generate`; `prebuild` runs it, so the folder is not committed). The `piprogram` CLI (`dist/cli-main.js`) calls that client and reads `PIPGM_URL` (default `http://127.0.0.1:3200`) and `PIPGM_API_KEY`.

The generated client reads every non-JSON body as text, so it cannot return the frame PNG intact. `piprogram pipelines frame <id> --out file.png [--width n] [--height n] [--alpha]` fetches the frame route directly instead.

Playlists from the CLI: `piprogram playlists list|get|save|load|export|import|generate|delete` and `piprogram pipelines playlist steps|order` (see `piprogram help`). `export` writes the `piprogram.playlist/1` document without its id, `import` makes a new saved playlist from such a file, so playlists can move between Pis.

## Fonts for hymn and slide text

Every library item (hymn, slides, PowerPoint) can carry a text style: `textStyle` = `{font, headingFont, sizePercent, weight, lineHeight}` (`PATCH /api/v1/pipgm/items/{id}`, `null` clears it). `font` is the body face (hymn stanzas, PowerPoint bullets); `headingFont` is the heading face (hymn number and title, PowerPoint slide titles). Both are a built-in id (`martti`, `aptos`, `georgia`, `sans`) or `upload:<id>` of an uploaded font. The defaults are Martti for headings and Aptos for body (the uploaded faces, see `DEFAULT_HEADING_FONT` and `DEFAULT_BODY_FONT` in `src/fonts.ts`), 100 %, weight 400, line height 1.32. The stage page and the step pictures both read it (`src/fonts.ts`, `src/stage-html.ts`); a change re-renders the item's step pictures and reaches the copies in playlists at once, so an item already on air changes too. Items with no stored `textStyle` take the defaults; an item whose stored style sets `font` keeps that body face.
- **CLI:** `items set <id> --font ... --heading-font ... --size 50-200 --weight 300-700 --line-height 1-2` (`none` clears a face back to the default).
- **Martti and Aptos are not bundled.** They are used when the render machine has them installed; otherwise the stack falls back to a serif (Martti) or a sans-serif (Aptos) face. To have them on every machine, upload the font file. Changing the defaults means changing the two constants and restarting the service.
- **Upload:** `POST /api/v1/pipgm/fonts` with `{name, filename, dataBase64}` takes ttf, otf, woff or woff2 (at most 16 MB, at most 32 fonts; the file's header is checked, not its name). `GET /api/v1/pipgm/fonts` lists the built-in, uploaded and suggested fonts; `DELETE /api/v1/pipgm/fonts/{id}` removes one (items that used it fall back to the default face). CLI: `fonts list`, `fonts upload <file> [--name n]`, `fonts delete <id>`.
- **Suggested open-licence fonts** (not bundled; download them and upload): Noto Serif and Atkinson Hyperlegible, both under the SIL Open Font License 1.1 (`GET /api/v1/pipgm/fonts` returns the sources).
- **Storage:** uploads are kept in the font store (`PIPGM_STORAGE_URL` puts them in pistorage, memory otherwise). They are served from this server, so frame renders reach them through the same base URL as the other assets.
- **Not built:** per-slide styles inside one hymn or slide deck (a style is per item), and autofit (dropped on 24 November 2026).
- Tests: `src/fonts.test.ts`. The stage was checked by hand in Chromium with DejaVu Serif as the uploaded face (the picture changes with the upload); Martti and Aptos were not available on the test machine.

## Future work: video playback on feeds

Video and YouTube items can be created and cued today, but a feed only publishes still PNG frames, so moving pictures and their sound do not reach the HDMI side (see "Publishing the feeds to MediaMTX"). Planned, not built:

- **The live route:** while a video or YouTube item is active, an ffmpeg process per feed replaces the PNG loop and publishes the moving picture (with the item's audio when the feed is armed) to the same MediaMTX stream name, then hands back to the PNG loop afterwards. The stream must not drop at the switch. Sound stays subject to the arm state and the gain cap.
- **Video thumbnails:** step pictures and thumbnails for video items (for example a frame at a chosen time), so the playlist steps strip and the UI show something other than a placeholder (today `prepare` answers 422 for video, audio and YouTube).
- **Canva mp4 target:** Canva export as mp4 into the same video path (Canva items already have an `exported_mp4` mode in the model, but nothing plays it on a feed yet).

## Still in pimatrix

Until the Pi switches over, pimatrix still mounts the old `/api/v1/pipgm/*` routes. They can go once picontrol points at this API.

---

## Pi Ecosystem Integration & Status Updates

This project is an integral component of the [Pi Production Ecosystem](file:///d:/piecosystem).

> [!IMPORTANT]
> Any changes to this repository's architectural role, API routes, communication protocols, exposed ports, dependencies, or runtime status **must be documented in the central `piecosystem` coordination repository** (`docs/projects-catalog.md` and `docs/inter-service-matrix.md`).
> Always verify cross-system health with `npm run status` in `D:\piecosystem`.
