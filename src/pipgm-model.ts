import type { ManagedStreamSnapshot } from "./types/external.js";
import { splitHymnNumber } from "./hymnals.js";

export const pipgmPipelineDefinitions = [
  { id: "PiPGM1", label: "Pi Programme 1", defaultOrientation: "portrait" as const, defaultHidden: false },
  { id: "PiPGM2", label: "Pi Programme 2", defaultOrientation: "landscape" as const, defaultHidden: false },
  { id: "PiPGM3", label: "Pi Programme 3", defaultOrientation: "landscape" as const, defaultHidden: true }
] as const;

export type PiPgmPipelineId = typeof pipgmPipelineDefinitions[number]["id"];
export type PiPgmOrientation = "landscape" | "portrait";
export type PiPgmPipelineState = "idle" | "live" | "blackout" | "starting" | "degraded" | "failed";
export type PiPgmPlaybackState = "playing" | "paused" | "stopped";

export type PiPgmItemKind =
  | "pptx"
  | "canva"
  | "youtube"
  | "video"
  | "image"
  | "hymn"
  | "audio";

export interface PiPgmResolution {
  width: number;
  height: number;
}

export function getResolutionForOrientation(orientation: PiPgmOrientation): PiPgmResolution {
  return orientation === "portrait"
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

/**
 * The shape of a pipeline's picture. `16:9` is landscape, `9:16` is the portrait default, and `10:16`
 * is the projectors' portrait preset (1200x1920). Orientation is derived from it.
 */
export const PIPGM_ASPECTS = ["16:9", "9:16", "10:16"] as const;
export type PiPgmAspect = typeof PIPGM_ASPECTS[number];

export function isPiPgmAspect(value: unknown): value is PiPgmAspect {
  return typeof value === "string" && (PIPGM_ASPECTS as readonly string[]).includes(value);
}

export function getResolutionForAspect(aspect: PiPgmAspect): PiPgmResolution {
  if (aspect === "16:9") return { width: 1920, height: 1080 };
  if (aspect === "10:16") return { width: 1200, height: 1920 };
  return { width: 1080, height: 1920 };
}

export function orientationForAspect(aspect: PiPgmAspect): PiPgmOrientation {
  return aspect === "16:9" ? "landscape" : "portrait";
}

/** The aspect a pipeline gets when its orientation is set without one: 10:16 is kept while portrait. */
export function aspectForOrientation(orientation: PiPgmOrientation, current: PiPgmAspect): PiPgmAspect {
  if (orientation === "landscape") return "16:9";
  return current === "10:16" ? "10:16" : "9:16";
}

/**
 * Where the current slide can be read as a PNG (the frame route), and its real size.
 * `aspect` is reduced from the real frame size, so a portrait pipeline is "9:16" (1080x1920),
 * not the projectors' 10:16 preset.
 */
export interface PiPgmSlideFeed {
  framePath: string;
  width: number;
  height: number;
  aspect: string;
  hasSlide: boolean;
}

export function aspectRatioLabel(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

export function buildSlideFeed(
  pipelineId: PiPgmPipelineId,
  resolution: PiPgmResolution,
  hasSlide: boolean
): PiPgmSlideFeed {
  return {
    framePath: `/api/v1/pipgm/pipelines/${encodeURIComponent(pipelineId)}/frame.png`,
    width: resolution.width,
    height: resolution.height,
    aspect: aspectRatioLabel(resolution.width, resolution.height),
    hasSlide
  };
}

export type PptxAnimationEffect =
  | "initial"
  | "appear"
  | "fade"
  | "wipe"
  | "fly"
  | "zoom"
  | "morph";

export interface PptxAnimationBuild {
  buildIndex: number;
  effect: PptxAnimationEffect;
  targetText?: string;
  durationMs: number;
}

export interface PptxSlide {
  slideNumber: number;
  title: string;
  bullets: string[];
  notes?: string;
  backgroundUrl?: string;
  builds: PptxAnimationBuild[];
}

export interface PptxItemData {
  assetId: string;
  filename: string;
  slideCount: number;
  slides: PptxSlide[];
  /** One picture per slide (src/slide-convert.ts). Without them the feed shows only the text of the slides. */
  pages?: PptxPage[];
  conversion?: PptxConversion;
}

export interface PptxPage {
  pageNumber: number;
  assetId: string;
  assetUrl: string;
}

export interface PptxConversion {
  /** `unavailable`: a program that is needed is not installed on this machine. */
  state: "queued" | "converting" | "done" | "failed" | "unavailable";
  error?: string;
  updatedAt: string;
}

export type CanvaRenderMode = "embed" | "exported_mp4" | "exported_slides";
export type CanvaExportStatus = "idle" | "pending" | "in_progress" | "completed" | "failed";

export interface CanvaExportJob {
  jobId: string | null;
  status: CanvaExportStatus;
  format: "mp4" | "png";
  quality: "1080p" | "1080p_vertical";
  downloadUrls: string[];
  localAssetUrls: string[];
  updatedAt: string;
  error?: string | null;
}

export interface CanvaPage {
  pageNumber: number;
  title?: string;
  durationMs?: number;
  assetUrl?: string;
  /** The library asset holding this page's exported image, when it was delivered as a package. */
  assetId?: string;
}

export interface CanvaItemData {
  designId: string;
  title: string;
  mode: CanvaRenderMode;
  embedUrl: string;
  editUrl?: string;
  pageCount: number;
  pages: CanvaPage[];
  pushedFromCanvaApp: boolean;
  exportJob: CanvaExportJob;
}

export interface YouTubeItemData {
  videoId: string;
  url: string;
  embedUrl: string;
  startSeconds: number;
  endSeconds?: number;
  autoplay: boolean;
  loop: boolean;
}

export interface VideoItemData {
  assetId: string;
  filename: string;
  mimeType: string;
  assetUrl: string;
  durationMs?: number;
  autoplay: boolean;
  loop: boolean;
}

export interface ImageItemData {
  assetId: string;
  filename: string;
  mimeType: string;
  assetUrl: string;
  fit: "contain" | "cover";
  caption?: string;
}

export interface AudioItemData {
  assetId: string;
  filename: string;
  mimeType: string;
  assetUrl: string;
  durationMs?: number;
  loop: boolean;
  /** How the file came to the library: a file upload, a recording made in the browser, or prepared speech. */
  origin?: "upload" | "recording" | "tts";
}

export interface HymnStanza {
  stanzaNumber: string;
  lines: string[];
  refrain?: boolean;
}

export interface HymnItemData {
  hymnNumber: string;
  title: string;
  includeTitleSlide: boolean;
  stanzas: HymnStanza[];
}

export interface PiPgmStepDescriptor {
  stepIndex: number;
  totalSteps: number;
  label: string;
  subLabel?: string;
  slideNumber?: number;
  buildIndex?: number;
  effect?: string;
  previewText?: string[];
  assetUrl?: string;
}

import type { ResolvedTextStyle, TextStyle } from "./fonts.js";

export interface PiPgmItem {
  id: string;
  /** Set on a playlist entry (never on a library item): the same item can be in a playlist several times, each with its own entry id. */
  entryId?: string;
  title: string;
  kind: PiPgmItemKind;
  createdAt: string;
  steps: PiPgmStepDescriptor[];
  pptx?: PptxItemData;
  canva?: CanvaItemData;
  youtube?: YouTubeItemData;
  video?: VideoItemData;
  image?: ImageItemData;
  hymn?: HymnItemData;
  audio?: AudioItemData;
  /** When the item is meant to be used (see use-at.ts): days, hours, moments, ranges. */
  useAt?: string[];
  /** Days the item was used (src/used-on.ts): a record of past use, several allowed. Missing = never recorded. */
  usedOn?: string[];
  /**
   * The library type the user filters by (src/library-query.ts): a short lowercase name such as sound, tts, hymn,
   * song, jingle. Not set = the default for the item's kind.
   */
  type?: string;
  /** Font, size, weight and line height of the text on this item (src/fonts.ts). Not set = the default. */
  textStyle?: TextStyle;
  /** Optional free-form labels for organizing and filtering library items. */
  tags?: string[];
  /** Optional identity (e.g. OIDC email or display name) of the user who created/saved the item. */
  creator?: string;
}

export type PiPgmMobileSignCode =
  | "NORMAL"
  | "FADED_TO_BLACK"
  | "SOUND_ON_AIR"
  | "FTB_AND_SOUND_ON";

export interface PiPgmMobileAlert {
  fadeToBlackActive: boolean;
  audioArmed: boolean;
  signCode: PiPgmMobileSignCode;
  bannerText: string | null;
  ghostPreviewAvailable: boolean;
  cuedSummary: string | null;
}

/**
 * The audio content of a feed. It is separate from the visual content (the active item):
 * a feed can show a slide while this plays. A video item carries its own sound and is not a track.
 * `playId` changes on every play, so the stage page restarts the sound only for a new play.
 */
export interface PiPgmAudioTrack {
  playId: string;
  itemId: string;
  title: string;
  assetUrl: string;
  loop: boolean;
  startedAt: string;
}

export interface PiPgmPipelineSnapshot {
  id: PiPgmPipelineId;
  label: string;
  hidden: boolean;
  orientation: PiPgmOrientation;
  aspect: PiPgmAspect;
  resolution: PiPgmResolution;
  state: PiPgmPipelineState;
  fadeToBlack: boolean;
  fadeDurationMs: number;
  /** Chroma key colour (#rrggbb) for ATEM feeds; null = the normal stage background (projectors). */
  keyColor: string | null;
  /** The text style of the item on air (or the default): what the stage page applies to hymn and slide text. */
  textStyle: ResolvedTextStyle;
  /** Sound is armed (allowed). Off by default; arming lasts until `audioArmedUntil`. */
  audioEnabled: boolean;
  audioArmedUntil: string | null;
  /** Requested volume 0-100; the stage plays `effectiveVolume`, which never exceeds `maxVolume`. */
  volume: number;
  maxVolume: number;
  effectiveVolume: number;
  audioTrack: PiPgmAudioTrack | null;
  /** Optional image item shown as the visual when nothing else is active; null = black. */
  basicImageItemId: string | null;
  basicImageUrl: string | null;
  linked: boolean;
  activeItemId: string | null;
  /** The playlist entry on air; the item may be in the playlist more than once, so this (not the item id) says which. */
  activeEntryId: string | null;
  activeItemIndex: number;
  currentStep: number;
  totalSteps: number;
  currentStepDetail: PiPgmStepDescriptor | null;
  nextStepDetail: PiPgmStepDescriptor | null;
  playbackState: PiPgmPlaybackState;
  stageUrl: string;
  slideFeed: PiPgmSlideFeed;
  mobileAlert: PiPgmMobileAlert;
  stream: ManagedStreamSnapshot;
  playlist: PiPgmItem[];
}

export type PiPgmControlAction =
  | "next"
  | "prev"
  | "gotoStep"
  | "gotoItem"
  | "play"
  | "pause"
  | "stop"
  | "restart";

export interface PiPgmControlRequest {
  action: PiPgmControlAction;
  stepIndex?: number;
  itemId?: string;
  /** Go to this playlist entry (wins over itemId and itemIndex). */
  entryId?: string;
  itemIndex?: number;
  advanceItemOnEnd?: boolean;
  sync?: boolean;
}

export interface PiPgmAsset {
  id: string;
  filename: string;
  mimeType: string;
  kind: "pptx" | "video" | "image" | "audio" | "canva_export" | "slide";
  sizeBytes: number;
  createdAt: string;
  url: string;
  data?: Buffer;
  /** File on disk (prepared speech cache); served by streaming instead of being held in memory. */
  filePath?: string;
  /** The bytes are in the library store (pistorage), fetched when served. */
  stored?: boolean;
}

export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname === "youtu.be") {
      const id = parsed.pathname.replace(/^\//, "").split("/")[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (parsed.hostname.endsWith("youtube.com") || parsed.hostname.endsWith("youtube-nocookie.com")) {
      const v = parsed.searchParams.get("v");
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if ((parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "live") && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    // Not a URL
  }
  return null;
}

export function parseHymnStanzasFromText(rawText: string): HymnStanza[] {
  const blocks = rawText
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  return blocks.map((block, idx) => {
    const rawLines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    let stanzaNumber = String(idx + 1);
    let lines = rawLines;

    // Detect leading stanza number like "1." or "1)" on its own line or prefixing first line
    if (rawLines.length > 1 && /^(\d+)[.)]?$/.test(rawLines[0]!)) {
      stanzaNumber = rawLines[0]!.replace(/[.)]$/, "");
      lines = rawLines.slice(1);
    } else if (rawLines[0]) {
      const prefixMatch = /^(\d+)[.)]\s+(.+)$/.exec(rawLines[0]);
      if (prefixMatch && prefixMatch[1] && prefixMatch[2]) {
        stanzaNumber = prefixMatch[1];
        lines = [prefixMatch[2], ...rawLines.slice(1)];
      }
    }

    return {
      stanzaNumber,
      lines
    };
  });
}

/** How a hymn number reads on screen: VK30 is "Virsi 30", other books keep their prefix ("LV 5"). */
export function hymnDisplayNumber(hymnNumber: string | undefined): string {
  const parts = splitHymnNumber(hymnNumber);
  if (!parts) return hymnNumber ?? "";
  return parts.prefix === "VK" ? `Virsi ${parts.number}` : `${parts.prefix} ${parts.number}`;
}

export function buildHymnSteps(data: HymnItemData): PiPgmStepDescriptor[] {
  const steps: PiPgmStepDescriptor[] = [];
  const totalSteps = data.stanzas.length + (data.includeTitleSlide ? 1 : 0);

  if (data.includeTitleSlide) {
    steps.push({
      stepIndex: 0,
      totalSteps,
      label: data.hymnNumber ? `${data.hymnNumber} — ${data.title}` : data.title,
      subLabel: "Title Slide",
      slideNumber: 0,
      // A hymn without a number shows its title alone.
      previewText: data.hymnNumber ? [hymnDisplayNumber(data.hymnNumber), data.title] : [data.title]
    });
  }

  data.stanzas.forEach((stanza, index) => {
    const stepIndex = steps.length;
    steps.push({
      stepIndex,
      totalSteps,
      label: `Stanza ${stanza.stanzaNumber} (${index + 1}/${data.stanzas.length})`,
      subLabel: `${data.hymnNumber} ${data.title}`.trim(),
      slideNumber: index + 1,
      previewText: stanza.lines
    });
  });

  return steps;
}
