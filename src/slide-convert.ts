/**
 * Turns an uploaded slide file into one picture per slide, so a feed shows the slides as they were designed.
 * LibreOffice (`soffice`, headless) makes a PDF of a .pptx, .ppt, .ppsx, .pps or .odp; poppler's `pdftoppm` makes the
 * pictures. A PDF needs only pdftoppm. Both are separate programs that must be installed
 * (Debian: libreoffice-impress-nogui poppler-utils). Animations are not kept: each slide is shown in its finished
 * form, and hidden slides are left out. Fonts that are not installed on this machine are replaced by similar ones.
 */

import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const SLIDE_EXTENSIONS = ["pptx", "ppsx", "ppt", "pps", "odp", "pdf"] as const;
export type SlideExtension = (typeof SLIDE_EXTENSIONS)[number];

export function slideExtensionOf(filename: string): SlideExtension | null {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  return (SLIDE_EXTENSIONS as readonly string[]).includes(ext ?? "") ? (ext as SlideExtension) : null;
}

/** False when the bytes cannot be a file of that type (a renamed or cut-off file). */
export function looksLikeSlides(ext: SlideExtension, data: Buffer): boolean {
  if (ext === "pdf") return data.subarray(0, 1024).includes("%PDF-");
  if (ext === "ppt" || ext === "pps") return data.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
  return data.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
}

export interface SlidePicture {
  pageNumber: number;
  filename: string;
  mimeType: string;
  data: Buffer;
}

export type SlideConvert = (file: Buffer, ext: SlideExtension) => Promise<SlidePicture[]>;

/** The program that is needed is not installed. */
export class SlideConverterMissingError extends Error {
  constructor(readonly program: string) {
    super(`${program} is not installed on this machine`);
    this.name = "SlideConverterMissingError";
  }
}

export interface SlideConverterOptions {
  soffice?: string | undefined;
  pdftoppm?: string | undefined;
  /** Longest side of a picture in pixels (default 1920). */
  size?: number | undefined;
  maxSlides?: number | undefined;
  timeoutMs?: number | undefined;
}

function run(program: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    // Its own process group: soffice starts a child, and a timeout must end both.
    const child = spawn(program, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
    const err: Buffer[] = [];
    let timedOut = false;
    // The feeds matter more than a conversion.
    if (child.pid) {
      spawn("renice", ["-n", "19", "-g", String(child.pid)], { stdio: "ignore" }).on("error", () => undefined);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new SlideConverterMissingError(program) : error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`${program} did not finish in ${Math.round(timeoutMs / 1000)} s`));
      else if (code === 0) resolve();
      else reject(new Error(`${program} failed (exit ${code}): ${Buffer.concat(err).toString("utf8").trim().slice(0, 200)}`));
    });
  });
}

/** Converts with the installed programs. */
export function createSlideConverter(options: SlideConverterOptions = {}): SlideConvert {
  const soffice = options.soffice || process.env.PIPGM_SOFFICE?.trim() || "soffice";
  const pdftoppm = options.pdftoppm || process.env.PIPGM_PDFTOPPM?.trim() || "pdftoppm";
  const size = options.size ?? 1920;
  const maxSlides = options.maxSlides ?? 300;
  const timeoutMs = options.timeoutMs ?? 300_000;
  return async (file, ext) => {
    const dir = await mkdtemp(join(tmpdir(), "piprogram-slides-"));
    try {
      const source = join(dir, `slides.${ext}`);
      await writeFile(source, file);
      if (ext !== "pdf") {
        await run(
          soffice,
          [`-env:UserInstallation=${pathToFileURL(join(dir, "profile")).href}`, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", dir, source],
          timeoutMs
        );
      }
      const names = await readdir(dir);
      if (!names.includes("slides.pdf")) throw new Error("LibreOffice could not read the file");
      await run(pdftoppm, ["-jpeg", "-jpegopt", "quality=92", "-scale-to", String(size), "-l", String(maxSlides + 1), join(dir, "slides.pdf"), join(dir, "page")], timeoutMs);
      const pages = (await readdir(dir))
        .flatMap((name) => {
          const m = /^page-(\d+)\.jpg$/.exec(name);
          return m ? [{ name, page: Number(m[1]) }] : [];
        })
        .sort((a, b) => a.page - b.page);
      if (pages.length === 0) throw new Error("the file has no slides");
      if (pages.length > maxSlides) throw new Error(`the file has more than ${maxSlides} slides`);
      return await Promise.all(
        pages.map(async ({ name }, i) => ({ pageNumber: i + 1, filename: `slide-${i + 1}.jpg`, mimeType: "image/jpeg", data: await readFile(join(dir, name)) }))
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

/** Converts one file at a time, in order: a conversion takes a lot of the Pi's memory. */
export class SlideQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly waiting = new Set<string>();

  constructor(private readonly work: (itemId: string) => Promise<void>) {}

  /** False when the item is already waiting or being converted. */
  add(itemId: string): boolean {
    if (this.waiting.has(itemId)) return false;
    this.waiting.add(itemId);
    this.tail = this.tail
      .then(() => this.work(itemId))
      .catch(() => undefined)
      .finally(() => this.waiting.delete(itemId));
    return true;
  }

  /** Resolves when everything added so far is done (for tests). */
  async idle(): Promise<void> {
    await this.tail;
  }
}
