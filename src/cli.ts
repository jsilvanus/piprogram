/**
 * `piprogram` CLI for the PiPGM API. Commands call the client generated from
 * openapi/openapi.yaml (src/generated). Regenerate with `npm run generate`.
 * Set PIPGM_URL (default http://127.0.0.1:3200) and PIPGM_API_KEY.
 */

import { readFile, writeFile } from "node:fs/promises";
import { ApiError, FontsService, ItemsService, LibraryService, OpenAPI, PipelinesService, PlaylistsService } from "./generated/index.js";
import { PipgmPipelineId as PipelineId } from "./generated/index.js";

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
  baseUrl: string;
  apiKey?: string | undefined;
}

type ControlAction = "next" | "prev" | "gotoStep" | "gotoItem" | "play" | "pause" | "stop" | "restart";

const USAGE = `Usage: piprogram <command>

  creators erase (--uuid <uuid> | --sub <tunnus-sub> | --canva-user-id <id>)
  pipelines list
  pipelines show <PiPGM1|PiPGM2|PiPGM3>
  pipelines frame <pipelineId> --out <file.png> [--width n] [--height n] [--alpha]
  pipelines control <pipelineId> <next|prev|play|pause|stop|restart|gotoStep|gotoItem> [--step n] [--item id]
  pipelines sync <pipelineId>
  pipelines ftb <pipelineId> <on|off|toggle>
  pipelines audio <pipelineId> <on|off|toggle> [--seconds n]   (on = arm sound for n seconds, default from the server)
  pipelines audio-play <pipelineId> <itemId> [--loop] [--volume n | --level whisper|normal|loud|shout]
  pipelines audio-stop <pipelineId>
  pipelines basic-image <pipelineId> <itemId|none>
  tts prepare <text> [--voice name]   (render a phrase to a WAV ahead of time; prints the audio item id)
  audio kill   (silence and disarm every pipeline)
  audio levels (volumes behind whisper, normal, loud, shout)
  publish [status|on <rtspBase>|off|audio on|off|feed <id> on|off]   (publish PiPGM1-3 to MediaMTX; runtime setting)
  local-audio [status|on|off|device <hdmi0|hdmi1> <alsa-device|none>]
  speak <itemId> [--level whisper|normal|loud|shout | --volume n] [--dry-run]
  speak stop
  feeders   (state of the feed publishers to MediaMTX)
  pipelines orientation <pipelineId> <landscape|portrait>
  pipelines key <pipelineId> <#rrggbb|green|blue|off>   (chroma key colour for ATEM feeds; off = normal background)
  pipelines playlist add <pipelineId> <itemId> [--cue]
  pipelines playlist remove <pipelineId> <itemId>
  pipelines playlist steps <pipelineId>   (every step of the playlist in order)
  pipelines playlist order <pipelineId> <itemId>...   (replace or reorder the playlist; no ids clears it)
  playlists list
  playlists get <playlistId>
  playlists save <pipelineId> <name> [--id <playlistId>]   (save a feed's playlist; --id replaces a saved one)
  playlists load <pipelineId> <playlistId> [--append] [--strict]   (what is on air is not touched)
  playlists export <playlistId> [--out <file.json>]
  playlists import <file.json> [--name <name>]
  playlists generate <YYYY-MM-DD> [--name <name>] [--out <file.json>]   (a draft from the items' useAt dates; not saved)
  playlists delete <playlistId>
  items list [--type t[,t]] [--q words] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--unscheduled] [--sort newest|oldest|title|used]
  items upload-sound <file> [--title t] [--type sound|jingle|...] [--use-at date] [--recorded]   (any audio format; converted to mp3)
  items upload-slides <file> [--title t] [--type t] [--use-at date]   (pptx, ppsx, ppt, pps, odp or pdf; one picture per slide is made in the background)
  items convert-slides <itemId>   (make the slide pictures again)
  usage [--item <itemId>] [--q words] [--type t[,t]] [--feed PiPGM1|PiPGM2|PiPGM3|speaker] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--min-seconds n] [--limit n] [--totals]   (when items were used)
  items set <itemId> [--title t] [--type t|none] [--font id|upload:<id>|none] [--heading-font id|upload:<id>|none] [--size 50-200] [--weight 300|400|500|600|700] [--line-height 1-2]
  fonts list
  fonts upload <file> [--name n]
  fonts delete <fontId>
  library active [--date YYYY-MM-DD]   (the active folder: items for the day plus hand-picked ones)
  library active-add <itemId>
  library active-remove <itemId>
  library active-clear
  library active-playlist <name> [--date YYYY-MM-DD] [--audio]   (save a playlist from the active folder)
  items show <itemId>
  items youtube <urlOrId> [--target <pipelineId>] [--cue]
  items hymn <title> --file <stanzas.txt> [--number n] [--target <pipelineId>] [--cue]
`;

const PIPELINES = Object.values(PipelineId) as PipelineId[];
const CONTROL_ACTIONS: ControlAction[] = ["next", "prev", "play", "pause", "stop", "restart", "gotoStep", "gotoItem"];

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function tristate(value: string | undefined): boolean | "toggle" {
  if (value === "on") return true;
  if (value === "off") return false;
  if (value === "toggle") return "toggle";
  throw new Error("expected on, off or toggle");
}

function pipelineArg(value: string | undefined): PipelineId {
  if (!value || !(PIPELINES as string[]).includes(value)) {
    throw new Error(`pipeline must be one of ${PIPELINES.join(", ")}`);
  }
  return value as PipelineId;
}

function controlArg(value: string | undefined): ControlAction {
  if (!value || !(CONTROL_ACTIONS as string[]).includes(value)) {
    throw new Error(`action must be one of ${CONTROL_ACTIONS.join(", ")}`);
  }
  return value as ControlAction;
}

function optionalSide(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(`${name} must be a whole number`);
  return parsed;
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  OpenAPI.BASE = io.baseUrl.replace(/\/$/, "");
  OpenAPI.TOKEN = io.apiKey;

  const [group, action, ...rest] = argv;
  if (!group || group === "help" || group === "--help") {
    io.out(USAGE);
    return 0;
  }
  try {
    if (group === "creators" && action === "erase") {
      // Erases the link between a creator UUID and a Tunnus subject or Canva user id. Items keep their UUID.
      const selector = {
        ...(flag(rest, "--uuid") ? { uuid: flag(rest, "--uuid") } : {}),
        ...(flag(rest, "--sub") ? { sub: flag(rest, "--sub") } : {}),
        ...(flag(rest, "--canva-user-id") ? { canvaUserId: flag(rest, "--canva-user-id") } : {})
      };
      if (Object.keys(selector).length === 0) throw new Error("give one of --uuid, --sub or --canva-user-id");
      const res = await fetch(`${OpenAPI.BASE}/api/v1/pipgm/creators/erase`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(io.apiKey ? { Authorization: `Bearer ${io.apiKey}` } : {}) },
        body: JSON.stringify(selector)
      });
      if (!res.ok) throw new Error(`erase failed (${res.status}): ${await res.text()}`);
      io.out(await res.text());
      return 0;
    }
    if (group === "pipelines" && action === "list") {
      const data = await PipelinesService.listPipelines();
      for (const pipeline of data.items) io.out(JSON.stringify(pipeline));
      return 0;
    }
    if (group === "pipelines" && action === "show") {
      io.out(JSON.stringify(await PipelinesService.getPipeline(pipelineArg(rest[0])), null, 2));
      return 0;
    }
    if (group === "pipelines" && action === "frame") {
      const id = pipelineArg(rest[0]);
      const out = flag(rest, "--out");
      if (!out) throw new Error("--out <file.png> is required");
      const width = optionalSide(flag(rest, "--width"), "--width");
      const height = optionalSide(flag(rest, "--height"), "--height");
      // The generated client reads every non-JSON body as text, which would corrupt the PNG,
      // so the binary route is fetched directly with the same query parameters.
      const query = new URLSearchParams();
      if (width !== undefined) query.set("width", String(width));
      if (height !== undefined) query.set("height", String(height));
      if (hasFlag(rest, "--alpha")) query.set("alpha", "1");
      const response = await fetch(`${OpenAPI.BASE}/api/v1/pipgm/pipelines/${encodeURIComponent(id)}/frame.png?${query}`);
      if (!response.ok) throw new Error(`frame request failed (${response.status}): ${await response.text()}`);
      await writeFile(out, Buffer.from(await response.arrayBuffer()));
      io.out(`wrote ${out}`);
      return 0;
    }
    if (group === "pipelines" && action === "control") {
      const id = pipelineArg(rest[0]);
      const name = controlArg(rest[1]);
      const step = flag(rest, "--step");
      const item = flag(rest, "--item");
      await PipelinesService.controlPipeline(id, {
        action: name,
        ...(step !== undefined ? { stepIndex: Number(step) } : {}),
        ...(item !== undefined ? { itemId: item } : {})
      });
      io.out(`${id}: ${name} sent`);
      return 0;
    }
    if (group === "pipelines" && (action === "sync-piswitch" || action === "sync")) {
      const id = pipelineArg(rest[0]);
      const res = await fetch(`${OpenAPI.BASE}/api/v1/pipgm/pipelines/${encodeURIComponent(id)}/sync-piswitch`, {
        method: "POST",
        headers: io.apiKey ? { Authorization: `Bearer ${io.apiKey}` } : {}
      });
      if (!res.ok) {
        throw new Error(`sync failed (${res.status}): ${await res.text()}`);
      }
      io.out(JSON.stringify(await res.json(), null, 2));
      return 0;
    }
    if (group === "pipelines" && action === "ftb") {
      const id = pipelineArg(rest[0]);
      const v = tristate(rest[1]);
      await PipelinesService.setFadeToBlack(id, v === "toggle" ? { toggle: true } : { fadeToBlack: v });
      io.out(`${id}: fade to black ${rest[1]}`);
      return 0;
    }
    if (group === "pipelines" && action === "audio") {
      const id = pipelineArg(rest[0]);
      const v = tristate(rest[1]);
      const seconds = flag(rest, "--seconds");
      const armSeconds = seconds !== undefined ? { armSeconds: Number(seconds) } : {};
      await PipelinesService.setPipelineAudio(id, v === "toggle" ? { toggle: true, ...armSeconds } : { audioEnabled: v, ...armSeconds });
      io.out(`${id}: audio ${rest[1]}`);
      return 0;
    }
    if (group === "pipelines" && action === "audio-play") {
      const id = pipelineArg(rest[0]);
      if (!rest[1]) throw new Error("itemId is required");
      const volume = flag(rest, "--volume");
      const level = flag(rest, "--level");
      if (volume !== undefined && level !== undefined) throw new Error("give --volume or --level, not both");
      if (level !== undefined && !["whisper", "normal", "loud", "shout"].includes(level)) throw new Error("level must be whisper, normal, loud or shout");
      await PipelinesService.playPipelineAudio(id, {
        itemId: rest[1],
        ...(hasFlag(rest, "--loop") ? { loop: true } : {}),
        ...(volume !== undefined ? { volume: Number(volume) } : {}),
        ...(level !== undefined ? { level: level as "whisper" | "normal" | "loud" | "shout" } : {})
      });
      io.out(`${id}: playing ${rest[1]}`);
      return 0;
    }
    if (group === "pipelines" && action === "audio-stop") {
      const id = pipelineArg(rest[0]);
      await PipelinesService.stopPipelineAudio(id);
      io.out(`${id}: audio stopped`);
      return 0;
    }
    if (group === "pipelines" && action === "basic-image") {
      const id = pipelineArg(rest[0]);
      if (!rest[1]) throw new Error("itemId (or none) is required");
      await PipelinesService.setPipelineBasicImage(id, { itemId: rest[1] === "none" ? null : rest[1] });
      io.out(`${id}: basic image ${rest[1]}`);
      return 0;
    }
    if (group === "tts" && action === "prepare") {
      const text = rest.filter((a, i) => !a.startsWith("--") && rest[i - 1] !== "--voice").join(" ");
      if (!text) throw new Error("text is required");
      const voice = flag(rest, "--voice");
      const res = await fetch(`${OpenAPI.BASE}/api/v1/pipgm/tts/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(io.apiKey ? { Authorization: `Bearer ${io.apiKey}` } : {}) },
        body: JSON.stringify({ text, ...(voice ? { voice } : {}) })
      });
      const body = (await res.json()) as { item?: { id: string }; cached?: boolean; error?: { code: string; message: string } };
      if (!res.ok) throw new Error(`prepare failed (${res.status}): ${body.error?.code ?? ""} ${body.error?.message ?? ""}`.trim());
      io.out(`${body.item?.id}${body.cached ? " (cached)" : ""}`);
      return 0;
    }
    if (group === "feeders" && !action) {
      const state = await PipelinesService.getFeeders();
      if (!state.enabled) {
        io.out("publishing is off (set PIPGM_PUBLISH_RTSP_BASE)");
        return 0;
      }
      for (const [id, feed] of Object.entries(state.feeds ?? {})) {
        io.out(`${id}: ${feed.running ? "running" : "down"} ${feed.width ?? "-"}x${feed.height ?? "-"} restarts ${feed.restarts ?? 0}${feed.lastError ? ` (${feed.lastError})` : ""}`);
      }
      return 0;
    }
    if (group === "publish") {
      const sub = action ?? "status";
      if (sub === "status") {
        const state = await PipelinesService.getPublish();
        io.out(`publishing ${state.enabled ? "on" : "off"} (${state.running ? "running" : "not running"}), ${state.rtspBase ?? "no address"}, sound ${state.audio ? "on" : "off"}, from ${state.source}`);
        return 0;
      }
      if (sub === "on") {
        const base = rest[0];
        await PipelinesService.setPublish({ enabled: true, ...(base ? { rtspBase: base } : {}) });
        io.out("publishing on");
        return 0;
      }
      if (sub === "off") {
        await PipelinesService.setPublish({ enabled: false });
        io.out("publishing off");
        return 0;
      }
      if (sub === "audio" && (rest[0] === "on" || rest[0] === "off")) {
        await PipelinesService.setPublish({ audio: rest[0] === "on" });
        io.out(`feed sound ${rest[0]}`);
        return 0;
      }
      if (sub === "feed" && /^PiPGM[123]$/.test(rest[0] ?? "") && (rest[1] === "on" || rest[1] === "off")) {
        await PipelinesService.setPublish({ feeds: { [rest[0] as string]: rest[1] === "on" } } as never);
        io.out(`${rest[0]} publishing ${rest[1]}`);
        return 0;
      }
      throw new Error("usage: publish [status|on <rtspBase>|off|audio on|off|feed <PiPGM1-3> on|off]");
    }
    if (group === "local-audio") {
      const sub = action ?? "status";
      if (sub === "status") {
        const state = await PipelinesService.getLocalAudio();
        io.out(`local audio ${state.enabled ? "on" : "off"}, devices ${JSON.stringify(state.devices ?? {})}${state.playing ? `, playing on ${state.output}` : ""}`);
        return 0;
      }
      if (sub === "on" || sub === "off") {
        await PipelinesService.setLocalAudio({ enabled: sub === "on" });
        io.out(`local audio ${sub}`);
        return 0;
      }
      if (sub === "device" && (rest[0] === "hdmi0" || rest[0] === "hdmi1") && rest[1]) {
        await PipelinesService.setLocalAudio({ devices: { [rest[0]]: rest[1] === "none" ? null : rest[1] } });
        io.out(`${rest[0]} device ${rest[1]}`);
        return 0;
      }
      throw new Error("usage: local-audio [status|on|off|device <hdmi0|hdmi1> <alsa-device|none>]");
    }
    if (group === "speak") {
      if (action === "stop") {
        await PipelinesService.stopSpeakAudio();
        io.out("stopped");
        return 0;
      }
      if (!action) throw new Error("itemId is required");
      const volume = flag(rest, "--volume");
      const level = flag(rest, "--level");
      if (volume !== undefined && level !== undefined) throw new Error("give --volume or --level, not both");
      if (level !== undefined && !["whisper", "normal", "loud", "shout"].includes(level)) throw new Error("level must be whisper, normal, loud or shout");
      const result = await PipelinesService.speakAudio({
        itemId: action,
        ...(volume !== undefined ? { volume: Number(volume) } : {}),
        ...(level !== undefined ? { level: level as "whisper" | "normal" | "loud" | "shout" } : {}),
        ...(hasFlag(rest, "--dry-run") ? { dryRun: true } : {})
      });
      io.out(`${result.played ? "playing" : "would play"} on ${result.output} (${result.device}) at volume ${result.volume}`);
      return 0;
    }
    if (group === "audio" && action === "levels") {
      const { levels, maxVolume } = await PipelinesService.getAudioLevels();
      io.out(`${Object.entries(levels ?? {}).map(([name, volume]) => `${name} ${volume}`).join(", ")} (cap ${maxVolume})`);
      return 0;
    }
    if (group === "audio" && action === "kill") {
      await PipelinesService.killAudio();
      io.out("audio killed on all pipelines");
      return 0;
    }
    if (group === "pipelines" && action === "orientation") {
      const id = pipelineArg(rest[0]);
      const value = rest[1];
      if (value !== "landscape" && value !== "portrait") throw new Error("orientation must be landscape or portrait");
      await PipelinesService.updatePipelineConfig(id, { orientation: value });
      io.out(`${id}: orientation ${value}`);
      return 0;
    }
    if (group === "pipelines" && action === "key") {
      const id = pipelineArg(rest[0]);
      const named: Record<string, string | null> = { green: "#00b140", blue: "#0047bb", off: null };
      const raw = rest[1];
      if (!raw) throw new Error("key colour is required (#rrggbb, green, blue or off)");
      const value = raw in named ? named[raw]! : raw;
      if (value !== null && !/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error("key colour must be #rrggbb, green, blue or off");
      await PipelinesService.updatePipelineConfig(id, { keyColor: value });
      io.out(`${id}: key colour ${value ?? "off"}`);
      return 0;
    }
    if (group === "pipelines" && action === "playlist" && rest[0] === "add") {
      const id = pipelineArg(rest[1]);
      if (!rest[2]) throw new Error("itemId is required");
      await PipelinesService.addPlaylistItem(id, { itemId: rest[2], cueImmediately: hasFlag(rest, "--cue") });
      io.out(`${id}: added ${rest[2]}`);
      return 0;
    }
    if (group === "pipelines" && action === "playlist" && rest[0] === "remove") {
      const id = pipelineArg(rest[1]);
      if (!rest[2]) throw new Error("itemId is required");
      await PipelinesService.removePlaylistItem(id, rest[2]);
      io.out(`${id}: removed ${rest[2]}`);
      return 0;
    }
    if (group === "pipelines" && action === "playlist" && rest[0] === "steps") {
      const list = await PipelinesService.listPlaylistSteps(pipelineArg(rest[1]));
      for (const step of list.steps) {
        io.out(`${step.isActive ? "*" : " "} ${step.itemIndex}.${step.stepIndex} ${step.itemId} ${step.itemKind} ${step.itemTitle} - ${step.label}${step.thumbnailUrl ? "" : " (no thumbnail)"}`);
      }
      return 0;
    }
    if (group === "pipelines" && action === "playlist" && rest[0] === "order") {
      const id = pipelineArg(rest[1]);
      await PipelinesService.setPlaylistOrder(id, { itemIds: rest.slice(2) });
      io.out(`${id}: playlist set to ${rest.length - 2} item(s)`);
      return 0;
    }
    if (group === "playlists" && action === "list") {
      for (const p of (await PlaylistsService.listSavedPlaylists()).items) {
        io.out(`${p.id}  ${p.savedAt}  ${p.itemCount} item(s)  ${p.name}`);
      }
      return 0;
    }
    if (group === "playlists" && action === "get") {
      if (!rest[0]) throw new Error("playlistId is required");
      io.out(JSON.stringify(await PlaylistsService.getSavedPlaylist(rest[0]), null, 2));
      return 0;
    }
    if (group === "playlists" && action === "save") {
      const id = pipelineArg(rest[0]);
      const name = rest[1];
      if (!name || name.startsWith("--")) throw new Error("usage: playlists save <pipelineId> <name> [--id <playlistId>]");
      const playlistId = flag(rest, "--id");
      const saved = await PlaylistsService.savePipelinePlaylist(id, { name, ...(playlistId !== undefined ? { playlistId } : {}) });
      io.out(`${saved.id} (${saved.items.length} item(s))`);
      return 0;
    }
    if (group === "playlists" && action === "load") {
      const id = pipelineArg(rest[0]);
      if (!rest[1] || rest[1].startsWith("--")) throw new Error("playlistId is required");
      const { pipeline, report } = await PlaylistsService.loadSavedPlaylist(id, {
        playlistId: rest[1],
        mode: hasFlag(rest, "--append") ? "append" : "replace",
        ...(hasFlag(rest, "--strict") ? { strict: true } : {})
      });
      io.out(`${id}: ${report.mode}, ${report.resolved.length} found, ${report.missing.length} missing, ${report.duplicates.length} already listed`);
      for (const m of report.missing) io.out(`  missing: ${m.itemId}${m.title ? ` "${m.title}"` : ""}`);
      if (report.keptActiveItemId) {
        io.out(`  on air: ${report.keptActiveItemId} stays${report.carriedActiveItem ? " (not in the new list; carried until the feed moves on)" : ""}`);
      }
      io.out(`  playlist: ${pipeline.playlist.map((i: { id: string }) => i.id).join(", ") || "(empty)"}`);
      return 0;
    }
    if (group === "playlists" && action === "export") {
      if (!rest[0]) throw new Error("playlistId is required");
      const { id: _id, ...document } = await PlaylistsService.getSavedPlaylist(rest[0]);
      const text = JSON.stringify(document, null, 2) + "\n";
      const out = flag(rest, "--out");
      if (out) {
        await writeFile(out, text);
        io.out(`wrote ${out}`);
      } else io.out(text.trimEnd());
      return 0;
    }
    if (group === "playlists" && action === "import") {
      const file = rest[0];
      if (!file || file.startsWith("--")) throw new Error("usage: playlists import <file.json> [--name <name>]");
      let document: Record<string, unknown>;
      try {
        document = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      } catch (error) {
        throw new Error(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const name = flag(rest, "--name");
      const saved = await PlaylistsService.createSavedPlaylist({ ...document, ...(name ? { name } : {}) } as never);
      io.out(`${saved.id} (${saved.items.length} item(s))`);
      return 0;
    }
    if (group === "playlists" && action === "generate") {
      const date = rest[0];
      if (!date || date.startsWith("--")) throw new Error("usage: playlists generate <YYYY-MM-DD> [--name <name>] [--out <file.json>]");
      const name = flag(rest, "--name");
      const { draft } = await PlaylistsService.generatePlaylistDraft({ date, ...(name ? { name } : {}) });
      const out = flag(rest, "--out");
      if (out) {
        await writeFile(out, JSON.stringify(draft, null, 2) + "\n");
        io.out(`wrote ${out} (${draft.items.length} item(s))`);
      } else io.out(JSON.stringify(draft, null, 2));
      return 0;
    }
    if (group === "playlists" && action === "delete") {
      if (!rest[0]) throw new Error("playlistId is required");
      await PlaylistsService.deleteSavedPlaylist(rest[0]);
      io.out(`deleted ${rest[0]}`);
      return 0;
    }
    if (group === "items" && action === "list") {
      const sort = flag(rest, "--sort") as "newest" | "oldest" | "title" | "used" | undefined;
      const data = await ItemsService.listItems(flag(rest, "--type"), undefined, flag(rest, "--q"), flag(rest, "--from"), flag(rest, "--to"), rest.includes("--unscheduled") ? true : undefined, sort, undefined, undefined, flag(rest, "--hymnal"));
      for (const item of data.items) io.out(JSON.stringify(item));
      io.err(`${data.total} item(s); types: ${data.types.map((t) => `${t.type} ${t.count}`).join(", ") || "none"}`);
      return 0;
    }
    if (group === "items" && action === "upload-sound") {
      const file = rest[0];
      if (!file || file.startsWith("--")) throw new Error("usage: items upload-sound <file> [--title t] [--type t] [--use-at date] [--recorded]");
      const bytes = await readFile(file);
      const filename = file.split(/[\\/]/).pop() ?? file;
      const item = await ItemsService.createMediaItem({
        kind: "audio",
        filename,
        dataBase64: bytes.toString("base64"),
        ...(flag(rest, "--title") ? { title: flag(rest, "--title") } : {}),
        ...(flag(rest, "--type") ? { type: flag(rest, "--type") } : {}),
        ...(flag(rest, "--use-at") ? { useAt: flag(rest, "--use-at") } : {}),
        ...(rest.includes("--recorded") ? { recorded: true } : {})
      });
      io.out(JSON.stringify(item, null, 2));
      return 0;
    }
    if (group === "items" && action === "upload-slides") {
      const file = rest[0];
      if (!file || file.startsWith("--")) throw new Error("usage: items upload-slides <file> [--title t] [--type t] [--use-at date]");
      const item = await ItemsService.createPptxItem({
        filename: file.split(/[\\/]/).pop() ?? file,
        dataBase64: (await readFile(file)).toString("base64"),
        ...(flag(rest, "--title") ? { title: flag(rest, "--title") } : {}),
        ...(flag(rest, "--type") ? { type: flag(rest, "--type") } : {}),
        ...(flag(rest, "--use-at") ? { useAt: flag(rest, "--use-at") } : {})
      });
      io.out(JSON.stringify(item, null, 2));
      return 0;
    }
    if (group === "items" && action === "convert-slides") {
      if (!rest[0]) throw new Error("usage: items convert-slides <itemId>");
      io.out(JSON.stringify(await ItemsService.convertSlides(rest[0]), null, 2));
      return 0;
    }
    if (group === "usage") {
      const args = action === undefined ? [] : [action, ...rest];
      const whole = (name: string): number | undefined => (flag(args, name) === undefined ? undefined : Number(flag(args, name)));
      const data = await LibraryService.listUsage(
        flag(args, "--item"), flag(args, "--q"), flag(args, "--type"), flag(args, "--feed"), flag(args, "--from"), flag(args, "--to"),
        whole("--min-seconds"), whole("--limit")
      );
      if (args.includes("--totals")) {
        for (const t of data.items) io.out(`${String(t.days).padStart(4)} day(s) ${String(t.count).padStart(4)} time(s)  ${t.lastAt.slice(0, 10)}  ${t.itemId}  ${t.title}`);
      } else {
        for (const e of data.entries) io.out(JSON.stringify(e));
      }
      io.err(`${data.total} entr${data.total === 1 ? "y" : "ies"}, ${data.items.length} item(s)`);
      return 0;
    }
    if (group === "items" && action === "set") {
      if (!rest[0]) throw new Error("usage: items set <itemId> [--title t] [--type t|none]");
      const type = flag(rest, "--type");
      const textFlags = ["--font", "--heading-font", "--size", "--weight", "--line-height"].filter((name) => flag(rest, name) !== undefined);
      let textStyle: Record<string, unknown> | null | undefined;
      if (textFlags.length > 0) {
        // The server replaces the whole text style, so the flags merge into the item's current one.
        const current = (await ItemsService.getItem(rest[0])).textStyle ?? {};
        const font = flag(rest, "--font");
        const headingFont = flag(rest, "--heading-font");
        const size = flag(rest, "--size");
        const weight = flag(rest, "--weight");
        const lineHeight = flag(rest, "--line-height");
        textStyle = {
          ...current,
          ...(font !== undefined ? { font: font === "none" ? undefined : font } : {}),
          ...(headingFont !== undefined ? { headingFont: headingFont === "none" ? undefined : headingFont } : {}),
          ...(size !== undefined ? { sizePercent: Number(size) } : {}),
          ...(weight !== undefined ? { weight: Number(weight) } : {}),
          ...(lineHeight !== undefined ? { lineHeight: Number(lineHeight) } : {})
        };
      }
      io.out(JSON.stringify(await ItemsService.updateItem(rest[0], { ...(flag(rest, "--title") ? { title: flag(rest, "--title") } : {}), ...(type !== undefined ? { type: type === "none" ? null : type } : {}), ...(textStyle !== undefined ? { textStyle } : {}) }), null, 2));
      return 0;
    }
    if (group === "fonts" && action === "list") {
      const data = await FontsService.listFonts();
      for (const font of data.builtIn ?? []) io.out(`built-in  ${String(font.id).padEnd(8)} ${font.name}`);
      for (const font of data.uploaded ?? []) io.out(`uploaded  upload:${font.id}  ${font.name} (${font.format}, ${font.bytes} bytes)`);
      for (const font of data.curated ?? []) io.out(`suggested ${font.name} (${font.licence}, not bundled): ${font.source}`);
      return 0;
    }
    if (group === "fonts" && action === "upload") {
      const file = rest[0];
      if (!file || file.startsWith("--")) throw new Error("usage: fonts upload <file> [--name n]");
      const bytes = await readFile(file);
      const filename = file.split(/[\\/]/).pop() ?? file;
      const name = flag(rest, "--name") ?? filename.replace(/\.(ttf|otf|woff2?)$/i, "");
      const result = await FontsService.uploadFont({ name, filename, dataBase64: bytes.toString("base64") });
      io.out(`upload:${result.font.id}  ${result.font.name}${result.reused ? " (already stored)" : ""}`);
      return 0;
    }
    if (group === "fonts" && action === "delete") {
      if (!rest[0]) throw new Error("usage: fonts delete <fontId>");
      await FontsService.deleteFont(rest[0]);
      io.out(`deleted upload:${rest[0]}`);
      return 0;
    }
    if (group === "library" && action === "active") {
      const view = await LibraryService.getActiveFolder(flag(rest, "--date"));
      for (const e of view.items) io.out(`${e.reason.padEnd(6)} ${JSON.stringify(e.item)}`);
      io.err(`${view.date}: ${view.dateCount} by date, ${view.manualCount} by hand`);
      return 0;
    }
    if (group === "library" && (action === "active-add" || action === "active-remove")) {
      if (!rest[0]) throw new Error(`usage: library ${action} <itemId>`);
      const view = action === "active-add" ? await LibraryService.addToActiveFolder(rest[0]) : await LibraryService.removeFromActiveFolder(rest[0]);
      io.out(`${view.items.length} item(s) in the active folder`);
      return 0;
    }
    if (group === "library" && action === "active-clear") {
      await LibraryService.clearActiveFolder();
      io.out("cleared the hand-picked items");
      return 0;
    }
    if (group === "library" && action === "active-playlist") {
      if (!rest[0] || rest[0].startsWith("--")) throw new Error("usage: library active-playlist <name> [--date YYYY-MM-DD] [--audio]");
      const date = flag(rest, "--date");
      const out = (await LibraryService.createPlaylistFromActiveFolder({ name: rest[0], ...(date ? { date } : {}), ...(rest.includes("--audio") ? { includeAudio: true } : {}) })) as { playlist: { id: string; name: string; items: unknown[] }; skippedAudio: number };
      io.out(`saved ${out.playlist.id} "${out.playlist.name}" with ${out.playlist.items.length} item(s)${out.skippedAudio ? `; ${out.skippedAudio} sound item(s) left out` : ""}`);
      return 0;
    }
    if (group === "items" && action === "show") {
      if (!rest[0]) throw new Error("itemId is required");
      io.out(JSON.stringify(await ItemsService.getItem(rest[0]), null, 2));
      return 0;
    }
    if (group === "items" && action === "youtube") {
      if (!rest[0]) throw new Error("urlOrId is required");
      const target = flag(rest, "--target");
      const item = await ItemsService.createYouTubeItem({
        urlOrId: rest[0],
        cueImmediately: hasFlag(rest, "--cue"),
        ...(target !== undefined ? { targetPipelineId: pipelineArg(target) } : {})
      });
      io.out(JSON.stringify(item, null, 2));
      return 0;
    }
    if (group === "items" && action === "hymn") {
      const title = rest[0];
      const file = flag(rest, "--file");
      if (!title || !file) throw new Error("usage: items hymn <title> --file <stanzas.txt>");
      const raw = await readFile(file, "utf8");
      const stanzas = raw
        .split(/\n\s*\n/)
        .map((block) => block.split("\n").map((line) => line.trim()).filter(Boolean))
        .filter((lines) => lines.length > 0)
        .map((lines, index) => ({ stanzaNumber: index + 1, lines }));
      const number = flag(rest, "--number");
      const target = flag(rest, "--target");
      const item = await ItemsService.createHymnItem({
        title,
        stanzas,
        ...(number !== undefined ? { hymnNumber: number } : {}),
        cueImmediately: hasFlag(rest, "--cue"),
        ...(target !== undefined ? { targetPipelineId: pipelineArg(target) } : {})
      });
      io.out(JSON.stringify(item, null, 2));
      return 0;
    }
    io.err(USAGE);
    return 2;
  } catch (error) {
    const body = error instanceof ApiError ? (error.body as { error?: { message?: string } } | undefined) : undefined;
    const message = body?.error?.message ?? (error instanceof Error ? error.message : String(error));
    io.err(`piprogram: ${message}`);
    return 1;
  }
}
