/// <reference lib="dom" />
/**
 * Motion videos with a voice-over (agent tool create_video).
 *
 * The agent writes the video as an HTML page (a 1280×720, 720×1280 or 1080×1080 stage animated
 * with CSS/Web Animations/JS) plus the narration as short segments. This function:
 *   1. speaks each segment with Amazon Polly (generative voice, neural as fallback) and lays them
 *      on a timeline;
 *   2. renders the page frame by frame in headless Chromium on a virtual clock (timers, rAF,
 *      Date/performance and every CSS/Web animation follow the frame time), so the result is
 *      smooth and exact however long each frame takes to capture;
 *   3. encodes H.264 + AAC with ffmpeg and stores the MP4 and a poster on the assets CDN.
 *
 * Event: VideoRequest. Result: VideoResult. Runs as its own x86_64 Lambda (Chromium + ffmpeg).
 * Nova Reel (Bedrock text-to-video) reached end of life on 30 Sep 2026; this needs no video model.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PollyClient, SynthesizeSpeechCommand, type Engine, type VoiceId } from "@aws-sdk/client-polly";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";
import { isBlockedDestination } from "../agent/browser-check.js";

export const VIDEO_FORMATS = { landscape: { width: 1280, height: 720 }, vertical: { width: 720, height: 1280 }, square: { width: 1080, height: 1080 } } as const;
export type VideoFormat = keyof typeof VIDEO_FORMATS;

/** Voices offered to the agent: [Polly voice, language, supports the generative engine]. */
export const VIDEO_VOICES = {
  ruth: ["Ruth", "en-US", true],
  matthew: ["Matthew", "en-US", true],
  danielle: ["Danielle", "en-US", true],
  stephen: ["Stephen", "en-US", true],
  amy: ["Amy", "en-GB", true],
  brian: ["Brian", "en-GB", false],
  olivia: ["Olivia", "en-AU", true],
  kajal: ["Kajal", "en-IN", true],
  ayanda: ["Ayanda", "en-ZA", true],
  lea: ["Lea", "fr-FR", true],
  camila: ["Camila", "pt-BR", false],
  lucia: ["Lucia", "es-ES", true],
} as const satisfies Record<string, readonly [string, string, boolean]>;
export type VideoVoice = keyof typeof VIDEO_VOICES;

export const VIDEO_LIMITS = { maxSeconds: 90, maxSegments: 24, maxSegmentChars: 600, fps: 24, maxHtml: 300_000 } as const;

export interface VideoRequest {
  projectId: string;
  title: string;
  html: string;
  format: VideoFormat;
  narration: { text: string }[];
  voice: VideoVoice;
  /** Minimum length; the video is at least as long as the narration. */
  durationSec?: number;
  /** Burned-in captions of the narration (on by default: most videos autoplay muted). */
  captions?: boolean;
}

export interface VideoResult {
  ok: boolean;
  error?: string;
  url?: string;
  posterUrl?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  segments?: { start: number; end: number; text: string }[];
  /** What it cost Codaq (Lambda time + Polly characters), in micro-USD. */
  rawMicro?: number;
  pageErrors?: string[];
}

/** Lambda x86 price per GB-second, and Polly per character (generative / neural). */
const LAMBDA_GBS_MICRO = 16.6667;
const POLLY_CHAR_MICRO = { generative: 30, neural: 16 } as const;
const GAP = 0.35;
const LEAD_IN = 0.5;
const TAIL = 0.8;

const polly = new PollyClient({});
const s3 = new S3Client({});
const ffmpegPath = () => (process.env.FFMPEG_PATH ?? (require("ffmpeg-static") as string));

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-20_000)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-800)}`))));
  });
}

/** Duration of an audio file in seconds (ffmpeg prints it while decoding to null). */
async function audioSeconds(file: string): Promise<number> {
  const log = await run(ffmpegPath(), ["-hide_banner", "-i", file, "-f", "null", "-"]);
  const times = [...log.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
  const last = times[times.length - 1];
  if (!last) return 0;
  return Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
}

async function speak(text: string, voice: VideoVoice, file: string): Promise<{ engine: Engine }> {
  const [voiceId, , generative] = VIDEO_VOICES[voice];
  const engines: Engine[] = generative ? ["generative", "neural"] : ["neural"];
  let last: unknown;
  for (const engine of engines) {
    try {
      const r = await polly.send(new SynthesizeSpeechCommand({ Text: text, VoiceId: voiceId as VoiceId, Engine: engine, OutputFormat: "mp3", SampleRate: "24000" }));
      writeFileSync(file, Buffer.from(await r.AudioStream!.transformToByteArray()));
      return { engine };
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** Virtual clock + timeline helpers, installed before any page script runs. */
function clockScript(timeline: { duration: number; segments: { start: number; end: number; text: string }[] }, captions: boolean) {
  return `(() => {
  const T = ${JSON.stringify(timeline)};
  let now = 0;
  const epoch = 1767225600000;
  const setTimeoutReal = window.setTimeout.bind(window);
  const timers = new Map(); let seq = 1; const rafs = new Map();
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { a.length ? super(...a) : super(epoch + now); } static now() { return epoch + now; } }
  window.Date = FakeDate;
  performance.now = () => now;
  window.setTimeout = (fn, ms, ...args) => { const id = seq++; timers.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, args }); return id; };
  window.setInterval = (fn, ms, ...args) => { const every = Math.max(1, Number(ms) || 0); const id = seq++; timers.set(id, { at: now + every, fn, args, every }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (fn) => { const id = seq++; rafs.set(id, fn); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };
  const born = new WeakMap();
  const listeners = [];

  window.codaq = {
    timeline: T,
    duration: T.duration,
    segments: T.segments,
    /** Runs fn when the video reaches 'seconds'. */
    at(seconds, fn) { window.setTimeout(fn, seconds * 1000); },
    /** Runs fn(segment, index) when each narration segment starts. */
    onSegment(fn) { T.segments.forEach((s, i) => window.setTimeout(() => fn(s, i), s.start * 1000)); },
    /** Called every frame with the current time in seconds. */
    onFrame(fn) { listeners.push(fn); },
    get time() { return now / 1000; },
  };
  let cap = null;
  window.__codaqAdvance = (t) => {
    for (;;) {
      let best = null;
      for (const [id, tm] of timers) if (tm.at <= t && (!best || tm.at < best[1].at)) best = [id, tm];
      if (!best) break;
      const [id, tm] = best;
      now = tm.at;
      if (tm.every) tm.at += tm.every; else timers.delete(id);
      try { typeof tm.fn === "function" && tm.fn(...tm.args); } catch (e) { console.error(String(e)); }
    }
    now = t;
    const cbs = [...rafs.values()]; rafs.clear();
    for (const cb of cbs) { try { cb(now); } catch (e) { console.error(String(e)); } }
    for (const fn of listeners) { try { fn(now / 1000); } catch (e) { console.error(String(e)); } }
    for (const a of document.getAnimations()) {
      if (!born.has(a)) born.set(a, now);
      try { a.pause(); a.currentTime = now - born.get(a); } catch (e) {}
    }
    // <video> elements (e.g. AI clips) follow the same clock: paused, seeked to this frame's time.
    const seeks = [];
    for (const v of document.querySelectorAll("video")) {
      if (!born.has(v)) { born.set(v, now); v.muted = true; v.pause(); }
      const d = v.duration;
      if (!d || !isFinite(d)) continue;
      let t = (now - born.get(v)) / 1000;
      // Past its end a clip loops if asked to, otherwise plays back and forth (a still frame for the
      // rest of the voice-over looks broken; slow cinematic shots read naturally in reverse).
      if (v.loop) t = t % d;
      else if (t > d - 0.04) { const span = d - 0.04; const k = Math.floor(t / span); const r = t - k * span; t = k % 2 ? span - r : r; }
      if (Math.abs(v.currentTime - t) < 0.001) continue;
      seeks.push(new Promise((res) => { const done = () => { v.removeEventListener("seeked", done); res(); }; v.addEventListener("seeked", done); setTimeoutReal(done, 3000); v.currentTime = t; }));
    }
    if (${captions}) {
      if (!cap && document.body) {
        cap = document.createElement("div");
        cap.setAttribute("style", "position:fixed;left:50%;bottom:6%;transform:translateX(-50%);max-width:86%;padding:10px 18px;border-radius:12px;background:rgba(0,0,0,.66);color:#fff;font:600 " + Math.round(Math.min(innerWidth, innerHeight) / 24) + "px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;z-index:2147483647;pointer-events:none");
        document.body.appendChild(cap);
      }
      if (cap) {
        const s = T.segments.find((x) => now / 1000 >= x.start && now / 1000 < x.end + 0.15);
        cap.textContent = s ? s.text : "";
        cap.style.display = s ? "block" : "none";
      }
    }
    return Promise.all(seeks);
  };
})();`;
}

export async function renderVideo(req: VideoRequest): Promise<VideoResult> {
  const started = Date.now();
  const fmt = VIDEO_FORMATS[req.format] ?? VIDEO_FORMATS.landscape;
  const voice: VideoVoice = req.voice in VIDEO_VOICES ? req.voice : "ruth";
  const segmentsIn = req.narration.map((s) => s.text.trim()).filter(Boolean).slice(0, VIDEO_LIMITS.maxSegments);
  if (!segmentsIn.length) return { ok: false, error: "The narration is empty." };
  if (req.html.length > VIDEO_LIMITS.maxHtml) return { ok: false, error: "The video page is too large (300 KB max)." };
  const dir = join("/tmp", `video-${createHash("sha1").update(`${Date.now()}${Math.random()}`).digest("hex").slice(0, 12)}`);
  mkdirSync(join(dir, "frames"), { recursive: true });
  let chars = 0;
  let generativeChars = 0;
  const pageErrors: string[] = [];
  try {
    // 1) Voice-over: one clip per segment, back to back with short pauses.
    const segments: { start: number; end: number; text: string; file: string }[] = [];
    let t = LEAD_IN;
    for (const [i, raw] of segmentsIn.entries()) {
      const text = raw.slice(0, VIDEO_LIMITS.maxSegmentChars);
      const file = join(dir, `seg${i}.mp3`);
      const { engine } = await speak(text, voice, file);
      chars += text.length;
      if (engine === "generative") generativeChars += text.length;
      const len = await audioSeconds(file);
      segments.push({ start: round(t), end: round(t + len), text, file });
      t += len + GAP;
    }
    const narrationEnd = segments[segments.length - 1]!.end;
    const duration = round(Math.min(VIDEO_LIMITS.maxSeconds, Math.max(req.durationSec ?? 0, narrationEnd + TAIL)));
    if (narrationEnd > VIDEO_LIMITS.maxSeconds) return { ok: false, error: `The narration runs ${Math.round(narrationEnd)} s; videos can be up to ${VIDEO_LIMITS.maxSeconds} s. Shorten it.` };

    const filter = segments.map((s, i) => `[${i}:a]adelay=${Math.round(s.start * 1000)}|${Math.round(s.start * 1000)}[a${i}]`).join(";");
    const mix = `${filter};${segments.map((_, i) => `[a${i}]`).join("")}amix=inputs=${segments.length}:normalize=0,apad,atrim=0:${duration}[out]`;
    await run(ffmpegPath(), ["-hide_banner", "-y", ...segments.flatMap((s) => ["-i", s.file]), "-filter_complex", mix, "-map", "[out]", "-ar", "48000", "-ac", "2", join(dir, "voice.wav")]);

    // 2) Frames on a virtual clock.
    const timeline = { duration, segments: segments.map(({ start, end, text }) => ({ start, end, text })) };
    const browser = await puppeteer.launch({
      args: (process.env.CHROMIUM_PATH ? ["--no-sandbox"] : [...chromium.args, "--disable-dev-shm-usage"]).filter((a) => !/disable-web-security|disable-site-isolation|IsolateOrigins|site-per-process/.test(a)),
      defaultViewport: { width: fmt.width, height: fmt.height, deviceScaleFactor: 1 },
      executablePath: process.env.CHROMIUM_PATH ?? (await chromium.executablePath()),
      headless: true,
    });
    const frames = Math.ceil(duration * VIDEO_LIMITS.fps);
    try {
      const page = await browser.newPage();
      page.on("pageerror", (e) => pageErrors.length < 10 && pageErrors.push(String((e as Error).message ?? e).slice(0, 300)));
      await page.setRequestInterception(true);
      let outbound = 0;
      const ORIGIN = "https://video.codaq.local/";
      page.on("request", (r) => {
        const url = r.url();
        if (url === ORIGIN) return void r.respond({ status: 200, contentType: "text/html; charset=utf-8", body: req.html });
        if (isBlockedDestination(url) || url.startsWith("https://video.codaq.local") || ++outbound > 200) return void r.abort("blockedbyclient").catch(() => undefined);
        void r.continue();
      });
      await page.evaluateOnNewDocument(clockScript(timeline, req.captions !== false));
      await page.goto(ORIGIN, { waitUntil: "load", timeout: 45_000 }).catch((e) => pageErrors.push(`Page did not finish loading: ${(e as Error).message}`));
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 20_000 }).catch(() => undefined);
      await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
      // Clips need their data before frame 0 (up to 30 s on a slow fetch).
      await page
        .evaluate(() => Promise.all(Array.from(document.querySelectorAll("video")).map((v) => (v.readyState >= 2 ? null : new Promise((r) => { v.preload = "auto"; v.addEventListener("loadeddata", r, { once: true }); v.addEventListener("error", r, { once: true }); v.load(); })))))
        .catch(() => undefined);
      for (let f = 0; f < frames; f++) {
        await page.evaluate((ms) => (window as unknown as { __codaqAdvance: (t: number) => Promise<unknown> }).__codaqAdvance(ms), (f * 1000) / VIDEO_LIMITS.fps);
        const shot = await page.screenshot({ type: "jpeg", quality: 88, optimizeForSpeed: true });
        writeFileSync(join(dir, "frames", `${String(f).padStart(5, "0")}.jpg`), shot);
      }
    } finally {
      await browser.close().catch(() => undefined);
    }

    // 3) Encode.
    const out = join(dir, "video.mp4");
    await run(ffmpegPath(), [
      "-hide_banner", "-y",
      "-framerate", String(VIDEO_LIMITS.fps), "-i", join(dir, "frames", "%05d.jpg"),
      "-i", join(dir, "voice.wav"),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      "-t", String(duration), "-movflags", "+faststart",
      out,
    ]);
    const video = readFileSync(out);
    const poster = readFileSync(join(dir, "frames", `${String(Math.min(frames - 1, Math.round(VIDEO_LIMITS.fps * 1.5))).padStart(5, "0")}.jpg`));
    const [url, posterUrl] = await Promise.all([store(req.projectId, video, "mp4", "video/mp4"), store(req.projectId, poster, "jpg", "image/jpeg")]);

    const gbSeconds = (Number(process.env.AWS_LAMBDA_FUNCTION_MEMORY_SIZE ?? 3008) / 1024) * ((Date.now() - started) / 1000);
    const rawMicro = Math.ceil(gbSeconds * LAMBDA_GBS_MICRO + generativeChars * POLLY_CHAR_MICRO.generative + (chars - generativeChars) * POLLY_CHAR_MICRO.neural);
    return { ok: true, url, posterUrl, durationSec: duration, width: fmt.width, height: fmt.height, segments: timeline.segments, rawMicro, pageErrors };
  } catch (e) {
    console.error("video render failed", e);
    return { ok: false, error: `The video couldn't be rendered: ${(e as Error).message.slice(0, 300)}`, pageErrors };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

async function store(projectId: string, bytes: Buffer, ext: string, contentType: string): Promise<string> {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  const key = `p/${projectId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64)}/${hash}.${ext}`;
  await s3.send(new PutObjectCommand({ Bucket: process.env.ASSETS_BUCKET!, Key: key, Body: bytes, ContentType: contentType, CacheControl: "public, max-age=31536000, immutable" }));
  return `${process.env.ASSETS_BASE_URL!.replace(/\/$/, "")}/${key}`;
}

export const main = async (event: VideoRequest): Promise<VideoResult> => renderVideo(event);
