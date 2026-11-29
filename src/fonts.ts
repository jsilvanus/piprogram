import { createHash } from "node:crypto";
import type { BlobStore } from "./library-store.js";

/**
 * Text fonts for hymn and slide pictures (src/stage-html.ts).
 *
 * Built-in faces are named families. Martti (the Evangelical Lutheran Church of Finland's face) and Aptos are
 * not bundled: they are used when the render machine has them installed, else the stack falls back to a serif or
 * sans face. Uploaded fonts (ttf, otf, woff, woff2) are stored in the font store and served by
 * `GET /api/v1/pipgm/fonts/:id/file`, so they work on any machine. Open-licence faces the operator may want are listed
 * in CURATED_OPEN_FONTS; they are not bundled here, download them and upload them.
 *
 * A text style is stored on a library item (`textStyle`); an item without one uses DEFAULT_TEXT_STYLE.
 */

/** Any font file the header check accepts (ttf, otf, woff, woff2) up to this size. */
export const FONT_UPLOAD_MAX_BYTES = 16 * 1024 * 1024;
export const FONT_UPLOAD_MAX_COUNT = 32;
export const TEXT_SIZE_MIN = 50;
export const TEXT_SIZE_MAX = 200;
export const TEXT_LINE_HEIGHT_MIN = 1;
export const TEXT_LINE_HEIGHT_MAX = 2;
export const TEXT_WEIGHTS = [300, 400, 500, 600, 700] as const;
export type TextWeight = (typeof TEXT_WEIGHTS)[number];

export interface BuiltInFont {
  id: string;
  name: string;
  /** CSS font-family list. */
  stack: string;
  note: string;
}

export const BUILT_IN_FONTS: readonly BuiltInFont[] = [
  {
    id: "martti",
    name: "Martti",
    stack: `"Martti", Georgia, "Times New Roman", serif`,
    note: "Evangelical Lutheran Church of Finland face. Not bundled: install it on the render machine or upload it."
  },
  {
    id: "aptos",
    name: "Aptos",
    stack: `Aptos, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`,
    note: "Microsoft face. Not bundled: install it on the render machine or upload it."
  },
  {
    id: "georgia",
    name: "Georgia",
    stack: `Georgia, "Times New Roman", serif`,
    note: "Serif face that is usually installed; the picture used before font controls existed."
  },
  {
    id: "sans",
    name: "Sans-serif",
    stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`,
    note: "The system sans-serif face."
  }
];

/** Open-licence faces suggested for upload. Not bundled; the licence is the one the font ships with. */
export const CURATED_OPEN_FONTS: readonly { name: string; licence: string; source: string }[] = [
  { name: "Noto Serif", licence: "SIL Open Font License 1.1", source: "https://fonts.google.com/noto/specimen/Noto+Serif" },
  { name: "Atkinson Hyperlegible", licence: "SIL Open Font License 1.1", source: "https://fonts.google.com/specimen/Atkinson+Hyperlegible" }
];

/**
 * Defaults per role. Headings (hymn number and title, PowerPoint slide titles) use Martti; everything else (hymn
 * stanzas, PowerPoint bullets) uses Aptos. Both are uploaded faces in the font store, keyed by their content hash,
 * so the same file always gets the same id. If a face is not uploaded on a machine, the stack falls back to a serif.
 */
export const DEFAULT_BODY_FONT = "upload:01bbd2d3bd48"; // Aptos
export const DEFAULT_HEADING_FONT = "upload:54e69046ea0b"; // Martti Regular

export const DEFAULT_TEXT_STYLE: Required<TextStyle> = {
  font: DEFAULT_BODY_FONT,
  headingFont: DEFAULT_HEADING_FONT,
  sizePercent: 100,
  weight: 400,
  lineHeight: 1.32
};

/** Stored on a library item. Every field is optional; a missing field takes the default. */
export interface TextStyle {
  /** Body font: a built-in font id (martti, aptos, georgia, sans) or `upload:<id>` of an uploaded font. */
  font?: string;
  /** Heading font, same id format as `font`. */
  headingFont?: string;
  /** Size relative to the layout's size, 50-200. */
  sizePercent?: number;
  weight?: TextWeight;
  /** Line height as a multiple of the font size, 1-2. */
  lineHeight?: number;
}

/** What the stage page needs: the CSS family, size factor, weight and line height. */
export interface ResolvedTextStyle {
  font: string;
  family: string;
  headingFont: string;
  headingFamily: string;
  sizePercent: number;
  weight: TextWeight;
  lineHeight: number;
}

export type TextStyleParse = { ok: true; value: TextStyle | null } | { ok: false; message: string };

const UPLOAD_PREFIX = "upload:";
const KNOWN_KEYS = new Set(["font", "headingFont", "sizePercent", "weight", "lineHeight"]);

/** Checks a text style from a request. null clears it (the default applies). */
export function parseTextStyle(input: unknown): TextStyleParse {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object" || Array.isArray(input)) return { ok: false, message: "textStyle must be an object or null" };
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!KNOWN_KEYS.has(key)) return { ok: false, message: `textStyle.${key} is not a text style field` };
  }
  const value: TextStyle = {};
  if (body.font !== undefined) {
    if (typeof body.font !== "string" || !isFontId(body.font)) {
      return { ok: false, message: "textStyle.font must be a built-in font id or upload:<id>" };
    }
    value.font = body.font;
  }
  if (body.headingFont !== undefined) {
    if (typeof body.headingFont !== "string" || !isFontId(body.headingFont)) {
      return { ok: false, message: "textStyle.headingFont must be a built-in font id or upload:<id>" };
    }
    value.headingFont = body.headingFont;
  }
  if (body.sizePercent !== undefined) {
    if (!Number.isInteger(body.sizePercent) || (body.sizePercent as number) < TEXT_SIZE_MIN || (body.sizePercent as number) > TEXT_SIZE_MAX) {
      return { ok: false, message: `textStyle.sizePercent must be a whole number ${TEXT_SIZE_MIN}-${TEXT_SIZE_MAX}` };
    }
    value.sizePercent = body.sizePercent as number;
  }
  if (body.weight !== undefined) {
    if (!(TEXT_WEIGHTS as readonly unknown[]).includes(body.weight)) {
      return { ok: false, message: `textStyle.weight must be one of ${TEXT_WEIGHTS.join(", ")}` };
    }
    value.weight = body.weight as TextWeight;
  }
  if (body.lineHeight !== undefined) {
    if (typeof body.lineHeight !== "number" || !Number.isFinite(body.lineHeight) || body.lineHeight < TEXT_LINE_HEIGHT_MIN || body.lineHeight > TEXT_LINE_HEIGHT_MAX) {
      return { ok: false, message: `textStyle.lineHeight must be a number ${TEXT_LINE_HEIGHT_MIN}-${TEXT_LINE_HEIGHT_MAX}` };
    }
    value.lineHeight = Math.round(body.lineHeight * 100) / 100;
  }
  return { ok: true, value };
}

function isFontId(id: string): boolean {
  if (id.startsWith(UPLOAD_PREFIX)) return /^upload:[a-f0-9]{12}$/.test(id);
  return BUILT_IN_FONTS.some((font) => font.id === id);
}

/** The family name an uploaded font is registered under in the stage page. */
export function uploadFamilyName(id: string): string {
  return `PiPgmUpload${id}`;
}

/** Resolves a stored (or missing) text style to what the stage page applies. */
function familyOf(fontId: string): string {
  if (fontId.startsWith(UPLOAD_PREFIX)) {
    return `"${uploadFamilyName(fontId.slice(UPLOAD_PREFIX.length))}", Georgia, "Times New Roman", serif`;
  }
  return BUILT_IN_FONTS.find((font) => font.id === fontId)?.stack ?? BUILT_IN_FONTS[0]!.stack;
}

export function resolveTextStyle(style: TextStyle | null | undefined): ResolvedTextStyle {
  const merged = { ...DEFAULT_TEXT_STYLE, ...(style ?? {}) };
  return {
    font: merged.font,
    family: familyOf(merged.font),
    headingFont: merged.headingFont,
    headingFamily: familyOf(merged.headingFont),
    sizePercent: merged.sizePercent,
    weight: merged.weight,
    lineHeight: merged.lineHeight
  };
}

export interface UploadedFont {
  id: string;
  name: string;
  filename: string;
  format: "truetype" | "opentype" | "woff" | "woff2";
  bytes: number;
  createdAt: string;
}

export type FontUploadResult =
  | { ok: true; font: UploadedFont; reused: boolean }
  | { ok: false; code: string; message: string; status: number };

const FORMATS: Record<UploadedFont["format"], string> = {
  truetype: "font/ttf",
  opentype: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2"
};

/** Format from the file's first bytes (the extension is not trusted). */
export function sniffFontFormat(data: Buffer): UploadedFont["format"] | null {
  if (data.length < 4) return null;
  const tag = data.subarray(0, 4).toString("latin1");
  if (tag === "\x00\x01\x00\x00" || tag === "true") return "truetype";
  if (tag === "OTTO") return "opentype";
  if (tag === "wOFF") return "woff";
  if (tag === "wOF2") return "woff2";
  return null;
}

/**
 * Uploaded fonts. The bytes are kept in memory and written to the font store (a BlobStore), so they survive a
 * restart. `setActiveFontRegistry` makes the registry the one the stage page reads.
 */
export class FontRegistry {
  private readonly fonts = new Map<string, { meta: UploadedFont; data: Buffer }>();
  private loaded = false;

  constructor(private readonly store: BlobStore) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    for (const key of await this.store.list("fonts/")) {
      if (!key.endsWith(".json")) continue;
      const raw = await this.store.get(key);
      if (!raw) continue;
      try {
        const meta = JSON.parse(raw.toString("utf8")) as UploadedFont;
        const data = await this.store.get(`fonts/${meta.id}.bin`);
        if (data && meta.id) this.fonts.set(meta.id, { meta, data });
      } catch {
        // A damaged entry is skipped; it is not fatal to the stage.
      }
    }
  }

  list(): UploadedFont[] {
    return [...this.fonts.values()].map((entry) => ({ ...entry.meta })).sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): { meta: UploadedFont; data: Buffer } | undefined {
    const entry = this.fonts.get(id);
    return entry ? { meta: { ...entry.meta }, data: entry.data } : undefined;
  }

  mimeType(id: string): string | undefined {
    const entry = this.fonts.get(id);
    return entry ? FORMATS[entry.meta.format] : undefined;
  }

  async add(input: { name: string; filename: string; data: Buffer }): Promise<FontUploadResult> {
    const name = input.name.trim();
    if (!name || name.length > 60) return { ok: false, code: "INVALID_FONT_NAME", message: "name must be 1-60 characters", status: 422 };
    if (input.data.length === 0 || input.data.length > FONT_UPLOAD_MAX_BYTES) {
      return { ok: false, code: "FONT_TOO_LARGE", message: `a font file must be 1 byte to ${FONT_UPLOAD_MAX_BYTES} bytes`, status: 413 };
    }
    const format = sniffFontFormat(input.data);
    if (!format) return { ok: false, code: "INVALID_FONT_FILE", message: "the file is not a ttf, otf, woff or woff2 font", status: 422 };
    const id = createHash("sha256").update(input.data).digest("hex").slice(0, 12);
    const existing = this.fonts.get(id);
    if (existing) return { ok: true, font: { ...existing.meta }, reused: true };
    if (this.fonts.size >= FONT_UPLOAD_MAX_COUNT) {
      return { ok: false, code: "FONT_LIMIT_REACHED", message: `at most ${FONT_UPLOAD_MAX_COUNT} uploaded fonts`, status: 409 };
    }
    const meta: UploadedFont = {
      id,
      name,
      filename: input.filename.replace(/[\\/]/g, "_").slice(0, 120),
      format,
      bytes: input.data.length,
      createdAt: new Date().toISOString()
    };
    await this.store.put(`fonts/${id}.bin`, input.data, { contentType: FORMATS[format] });
    await this.store.put(`fonts/${id}.json`, Buffer.from(JSON.stringify(meta), "utf8"), { contentType: "application/json" });
    this.fonts.set(id, { meta, data: input.data });
    return { ok: true, font: { ...meta }, reused: false };
  }

  async remove(id: string): Promise<boolean> {
    if (!this.fonts.has(id)) return false;
    this.fonts.delete(id);
    await this.store.delete(`fonts/${id}.bin`);
    await this.store.delete(`fonts/${id}.json`);
    return true;
  }

  /** @font-face rules for every uploaded font, served by this server (the stage page and frame renders use its base URL). */
  faceCss(): string {
    return [...this.fonts.values()]
      .map(({ meta }) => `    @font-face { font-family: "${uploadFamilyName(meta.id)}"; src: url("/api/v1/pipgm/fonts/${meta.id}/file") format("${meta.format}"); font-weight: 100 900; font-style: normal; font-display: block; }`)
      .join("\n");
  }
}

let activeRegistry: FontRegistry | null = null;

/** The registry whose faces the stage page declares. The server sets it when it is built. */
export function setActiveFontRegistry(registry: FontRegistry | null): void {
  activeRegistry = registry;
}

export function activeFontFaceCss(): string {
  return activeRegistry ? activeRegistry.faceCss() : "";
}
