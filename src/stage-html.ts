import type { PiPgmPipelineSnapshot } from "./pipgm-model.js";
import { activeFontFaceCss, resolveTextStyle, type ResolvedTextStyle } from "./fonts.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface PiPgmStageHtmlOptions {
  /** Leave the stage background out, so a screenshot of it keeps alpha (the frame route). */
  transparent?: boolean;
  /** Never play sound: not the audio track, and video items stay muted (frame screenshots, still renders, previews). */
  silent?: boolean;
  /**
   * Chroma key colour (#rrggbb). The stage background, and so every transparent area of the content
   * (alpha PNGs, letterbox bars), shows this colour. Used for ATEM feeds; projector feeds leave it out.
   */
  keyColor?: string | null;
}

function keyStyle(color: string | null | undefined): string {
  if (!color || !/^#[0-9a-fA-F]{6}$/.test(color)) return "";
  return `  <style>
    html, body, #stage-root, #stage-content, .stage-image, .stage-video { background: ${color} !important; }
  </style>
`;
}

const TRANSPARENT_STYLE = `  <style>
    html, body, #stage-root, #stage-content { background: transparent !important; }
  </style>
`;

/** The CSS custom properties the hymn and slide text reads (see the text rules below). */
export function textStyleVars(style: ResolvedTextStyle): string {
  return `--text-family: ${style.family}; --heading-family: ${style.headingFamily}; --text-scale: ${style.sizePercent / 100}; --text-weight: ${style.weight}; --text-line-height: ${style.lineHeight};`;
}

export function renderPiPgmStageHtml(pipeline: PiPgmPipelineSnapshot, options: PiPgmStageHtmlOptions = {}): string {
  const initialJson = JSON.stringify(pipeline).replace(/<\//g, "<\\/");
  const isPortrait = pipeline.orientation === "portrait";
  const text = pipeline.textStyle ?? resolveTextStyle(null);

  return `<!DOCTYPE html>
<html lang="fi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(pipeline.label)} (${escapeHtml(pipeline.id)}) — PiPGM Stage</title>
  <style>
    :root {
      --stage-w: ${pipeline.resolution.width}px;
      --stage-h: ${pipeline.resolution.height}px;
      --fade-ms: ${pipeline.fadeDurationMs}ms;
      ${textStyleVars(text)}
    }
${activeFontFaceCss()}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100vw;
      height: 100vh;
      background: #000;
      color: #f8fafc;
      font-family: "Georgia", "Times New Roman", serif;
      overflow: hidden;
      user-select: none;
      cursor: none;
    }
    #stage-root {
      position: relative;
      width: 100vw;
      height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #05070d;
      overflow: hidden;
    }
    #stage-content {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: ${isPortrait ? "10vh 7vw" : "8vh 8vw"};
      text-align: center;
      position: relative;
    }
    /* Hymn: title slide (number, then title) and stanza slides (the words only) */
    .hymn-slide {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3vh;
      width: 100%;
      max-width: 92%;
      animation: fadeSlideIn 320ms ease-out;
    }
    .hymn-number {
      font-family: var(--heading-family);
      font-size: calc(${isPortrait ? "5vw" : "3.2vw"} * var(--text-scale));
      letter-spacing: 0.08em;
      color: #fbbf24;
      font-weight: 700;
      text-shadow: 0 2px 12px rgba(0,0,0,0.85);
    }
    .hymn-title,
    .hymn-stanza-lines {
      display: flex;
      flex-direction: column;
      gap: 1.4vh;
      font-family: var(--text-family);
      font-weight: var(--text-weight);
      font-size: calc(${isPortrait ? "7vw" : "4.4vw"} * var(--text-scale));
      line-height: var(--text-line-height);
      color: #ffffff;
      text-shadow: 0 2px 12px rgba(0,0,0,0.85);
    }
    .hymn-title {
      font-family: var(--heading-family);
    }
    /* PowerPoint Slide + Step Animation Builds */
    .pptx-slide {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: flex-start;
      text-align: left;
      padding: 4vh 5vw;
      font-family: var(--text-family);
    }
    .pptx-title {
      font-family: var(--heading-family);
      font-size: calc(${isPortrait ? "5.5vw" : "3.6vw"} * var(--text-scale));
      font-weight: 700;
      color: #f8fafc;
      margin-bottom: 4vh;
      border-left: 6px solid #38bdf8;
      padding-left: 2vw;
    }
    .pptx-bullets {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 2.2vh;
      font-size: calc(${isPortrait ? "4.0vw" : "2.4vw"} * var(--text-scale));
      font-weight: var(--text-weight);
      color: #e2e8f0;
      padding-left: 2.4vw;
    }
    .pptx-bullet {
      opacity: 0;
      transform: translateY(16px);
      transition: opacity 380ms ease, transform 380ms ease;
    }
    .pptx-bullet.visible {
      opacity: 1;
      transform: translateY(0);
    }
    /* Media & Embeds */
    .stage-iframe, .stage-video, .stage-image {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      border: 0;
      background: #000;
    }
    .stage-image.contain, .stage-video { object-fit: contain; }
    .stage-image.cover { object-fit: cover; }

    /* Fade to Black Curtain */
    #ftb-curtain {
      position: fixed;
      inset: 0;
      background: #000000;
      z-index: 9999;
      pointer-events: none;
      opacity: ${pipeline.fadeToBlack ? "1" : "0"};
      transition: opacity var(--fade-ms) ease-in-out;
    }
    @keyframes fadeSlideIn {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }
  </style>
${options.transparent ? TRANSPARENT_STYLE : keyStyle(options.keyColor)}</head>
<body>
  <div id="stage-root" data-pipeline="${escapeHtml(pipeline.id)}" data-orientation="${escapeHtml(pipeline.orientation)}">
    <div id="stage-content"></div>
    <div id="ftb-curtain" data-ftb="${pipeline.fadeToBlack ? "true" : "false"}"></div>
  </div>

  <script>
    let currentPipeline = ${initialJson};
    const SILENT = ${options.silent ? "true" : "false"};

    // The audio track is separate from the visual content: it lives outside #stage-content,
    // so changing the picture never restarts the sound. A new playId starts it (with a fade-in);
    // no track, or sound not armed, stops it at once.
    let audioEl = null;
    let audioPlayId = null;
    let fadeTimer = null;

    function stopAudioEl() {
      if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
      if (audioEl) { audioEl.pause(); audioEl.removeAttribute("src"); audioEl.load(); audioEl = null; }
      audioPlayId = null;
    }

    function fadeAudioTo(target, ms) {
      if (!audioEl) return;
      if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
      if (target <= audioEl.volume || ms <= 0) { audioEl.volume = target; return; }
      const step = (target - audioEl.volume) / Math.max(1, Math.round(ms / 50));
      fadeTimer = setInterval(() => {
        if (!audioEl) { clearInterval(fadeTimer); fadeTimer = null; return; }
        audioEl.volume = Math.min(target, audioEl.volume + step);
        if (audioEl.volume >= target) { clearInterval(fadeTimer); fadeTimer = null; }
      }, 50);
    }

    function syncAudio(state) {
      if (SILENT) return;
      const track = state.audioTrack;
      if (!state.audioEnabled || !track) { stopAudioEl(); return; }
      const target = Math.max(0, Math.min(1, (state.effectiveVolume || 0) / 100));
      if (!audioEl || audioPlayId !== track.playId) {
        stopAudioEl();
        audioEl = new Audio(track.assetUrl);
        audioEl.loop = !!track.loop;
        audioEl.volume = 0;
        audioPlayId = track.playId;
        audioEl.play().catch((err) => console.warn("PiPGM audio could not start:", err));
        fadeAudioTo(target, 1500);
      } else {
        fadeAudioTo(target, 200);
      }
    }

    function escapeText(str) {
      const div = document.createElement("div");
      div.textContent = str ?? "";
      return div.innerHTML;
    }

    function applyTextStyle(text) {
      const root = document.documentElement.style;
      if (!text) return;
      root.setProperty("--text-family", text.family);
      root.setProperty("--text-scale", String(text.sizePercent / 100));
      root.setProperty("--text-weight", String(text.weight));
      root.setProperty("--text-line-height", String(text.lineHeight));
    }

    function renderStage(state) {
      applyTextStyle(state.textStyle);
      currentPipeline = state;
      const root = document.getElementById("stage-root");
      const content = document.getElementById("stage-content");
      const curtain = document.getElementById("ftb-curtain");

      root.dataset.orientation = state.orientation;
      document.documentElement.style.setProperty("--fade-ms", (state.fadeDurationMs || 500) + "ms");
      curtain.style.opacity = state.fadeToBlack ? "1" : "0";
      curtain.dataset.ftb = state.fadeToBlack ? "true" : "false";
      syncAudio(state);

      const activeItem = state.playlist.find((i) => i.id === state.activeItemId) || null;
      if (!activeItem) {
        // Nothing active: the optional basic image, else black.
        content.innerHTML = state.basicImageUrl
          ? \`<img class="stage-image contain" src="\${escapeText(state.basicImageUrl)}" alt="" />\`
          : "";
        return;
      }

      const step = state.currentStepDetail || activeItem.steps[state.currentStep] || null;

      if (activeItem.kind === "hymn" && activeItem.hymn) {
        const lines = (step && step.previewText) ? step.previewText : [];
        // Title slide (slideNumber 0): the hymn number (when there is one), then the title. Stanza slides: the words only.
        content.innerHTML = step && step.slideNumber === 0
          ? \`
          <div class="hymn-slide">
            \${lines.length > 1 ? '<div class="hymn-number">' + escapeText(lines[0]) + '</div>' : ""}
            <div class="hymn-title">\${escapeText(lines[lines.length - 1] || "")}</div>
          </div>
        \`
          : \`
          <div class="hymn-slide">
            <div class="hymn-stanza-lines">
              \${lines.map((line) => \`<div>\${escapeText(line)}</div>\`).join("")}
            </div>
          </div>
        \`;
        return;
      }

      if (activeItem.kind === "pptx" && step && step.assetUrl) {
        content.innerHTML = \`
          <img class="stage-image contain" src="\${escapeText(step.assetUrl)}" alt="\${escapeText(activeItem.title)}" />
        \`;
        return;
      }

      if (activeItem.kind === "pptx" && activeItem.pptx) {
        const slideNum = (step && step.slideNumber) || 1;
        const buildIdx = (step && step.buildIndex !== undefined) ? step.buildIndex : 0;
        const slide = activeItem.pptx.slides.find((s) => s.slideNumber === slideNum) || activeItem.pptx.slides[0];
        if (!slide) {
          content.innerHTML = "";
          return;
        }
        content.innerHTML = \`
          <div class="pptx-slide">
            <div class="pptx-title">\${escapeText(slide.title)}</div>
            <ul class="pptx-bullets">
              \${slide.bullets.map((b, idx) => \`
                <li class="pptx-bullet \${idx < buildIdx || slide.builds.length <= 1 ? "visible" : ""}">• \${escapeText(b)}</li>
              \`).join("")}
            </ul>
          </div>
        \`;
        return;
      }

      if (activeItem.kind === "canva" && activeItem.canva) {
        if (activeItem.canva.mode === "exported_mp4" && step && step.assetUrl) {
          content.innerHTML = \`
            <video class="stage-video" src="\${escapeText(step.assetUrl)}" autoplay \${(SILENT || !state.audioEnabled) ? "muted" : ""} playsinline></video>
          \`;
        } else if (activeItem.canva.mode === "exported_slides" && step && step.assetUrl) {
          content.innerHTML = \`
            <img class="stage-image contain" src="\${escapeText(step.assetUrl)}" alt="\${escapeText(activeItem.title)}" />
          \`;
        } else {
          content.innerHTML = \`
            <iframe class="stage-iframe" src="\${escapeText(activeItem.canva.embedUrl)}" allow="autoplay; fullscreen"></iframe>
          \`;
        }
        return;
      }

      if (activeItem.kind === "youtube" && activeItem.youtube) {
        const muteParam = (SILENT || !state.audioEnabled) ? "1" : "0";
        const autoplayParam = state.playbackState === "playing" ? "1" : "0";
        const startParam = activeItem.youtube.startSeconds || 0;
        const src = \`\${activeItem.youtube.embedUrl}?enablejsapi=1&autoplay=\${autoplayParam}&mute=\${muteParam}&start=\${startParam}&rel=0\`;
        content.innerHTML = \`
          <iframe class="stage-iframe" src="\${escapeText(src)}" allow="autoplay; encrypted-media; fullscreen"></iframe>
        \`;
        return;
      }

      if (activeItem.kind === "video" && activeItem.video) {
        content.innerHTML = \`
          <video id="active-video" class="stage-video" src="\${escapeText(activeItem.video.assetUrl)}" \${state.playbackState === "playing" ? "autoplay" : ""} \${activeItem.video.loop ? "loop" : ""} \${(SILENT || !state.audioEnabled) ? "muted" : ""} playsinline></video>
        \`;
        const vid = document.getElementById("active-video");
        if (vid) {
          vid.muted = SILENT || !state.audioEnabled;
          vid.volume = Math.max(0, Math.min(1, (state.effectiveVolume ?? state.volume ?? 100) / 100));
        }
        return;
      }

      if (activeItem.kind === "image" && activeItem.image) {
        const fit = activeItem.image.fit || "contain";
        content.innerHTML = \`
          <img class="stage-image \${escapeText(fit)}" src="\${escapeText(activeItem.image.assetUrl)}" alt="\${escapeText(activeItem.title)}" />
        \`;
        return;
      }
    }

    renderStage(currentPipeline);

    // Listen for postMessage commands from Canva embed iframe or presenter window
    window.addEventListener("message", async (event) => {
      const data = event.data;
      if (!data || typeof data !== "object") return;

      if (
        data.type === "pipgm:control" ||
        data.type === "canva:control" ||
        data.canvaAction ||
        data.pipgmAction
      ) {
        const action = data.action || data.canvaAction || data.pipgmAction;
        try {
          await fetch("/api/v1/pipgm/canva/control", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              targetPipelineId: currentPipeline.id,
              action: action,
              pageNumber: data.pageNumber || data.page,
              stepIndex: data.stepIndex,
              fadeToBlack: data.fadeToBlack ?? data.ftb,
              ftbToggle: data.ftbToggle ?? data.toggleFtb,
              audioEnabled: data.audioEnabled,
              muteToggle: data.muteToggle ?? data.toggleMute,
              mode: data.mode
            })
          });
        } catch (err) {
          console.warn("Failed to forward postMessage control to PiPGM API:", err);
        }
      }
    });


    const sse = new EventSource("/api/v1/events");
    sse.addEventListener("pipgm", (e) => {
      try {
        const payload = JSON.parse(e.data);
        if (payload && payload.pipeline && payload.pipeline.id === currentPipeline.id) {
          renderStage(payload.pipeline);
        }
      } catch {}
    });
  </script>
</body>
</html>`;
}
