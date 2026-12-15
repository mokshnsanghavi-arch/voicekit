# VoiceKit

**Live: [getvoicekit.vercel.app](https://getvoicekit.vercel.app)**

![VoiceKit](public/og/default.png)

Free, private voice tools that run entirely in your browser. Nothing you type, open or record is uploaded.

- **Read Aloud**: paste text or open a PDF, EPUB or Word file and listen in a natural voice (Kokoro, 82M parameters). Save the audio as MP3 or WAV.
- **Transcribe**: turn recordings, voice notes and videos into editable text with timestamps (Whisper Tiny). Search the transcript, copy it with or without times, export TXT, SRT, VTT, JSON or Word, summarise it, or have it read aloud.
- **Summarise**: the key points of an article or transcript, instantly, with no model download.

Models download once from Hugging Face and stay in the browser. The site installs as an app and opens offline after the first visit.

## Why we built it

Inspired by jellykit.site, we wanted voice tools that are genuinely private and free: no accounts, no servers, no per-minute fees. The hard parts were keeping it fast on an ordinary laptop (small models on the processor, not big ones that could crash a machine) and making "Save audio" quick (it reuses the sentences you already listened to and prepares the rest in the background while charging).

Built by Moksh Sanghavi and Bhavya Sanghavi, with help from Claude.

## How it works

| Piece | Role |
|---|---|
| Astro + Preact + TypeScript | Static pages with small interactive parts |
| Kokoro, Whisper Tiny, Silero VAD | The AI models, run with ONNX Runtime (WebAssembly) in Web Workers |
| Cache Storage, IndexedDB | Models, reading positions and transcripts, kept on the device |
| Service worker + web app manifest | Offline use and "Install app" |
| Strict CSP, COOP/COEP headers | Security, and the cross-origin isolation the models need |
| GitHub + Vercel | Every push to `main` deploys the live site |

## Run it locally

Needs Node 22 or newer.

```sh
npm install
npm run dev        # http://localhost:4321, hot reload (no CSP headers in dev)
npm run build      # production build into dist/
npm run preview    # serves dist/ with the real _headers (CSP, COOP/COEP), like Cloudflare
```

`dev` and `build` first copy third-party runtime files from `node_modules` into `public/` (see `scripts/copy-vendor.mjs`): ONNX Runtime's WebAssembly into `public/ort/`, and pdf.js's character maps and standard fonts into `public/pdfjs/`. Those folders are generated, so they're in `.gitignore`.

### Test on your phone

`npm run build && npm run preview`, then open `http://<your-computer's-LAN-IP>:4321` on the phone (same Wi-Fi). Some features (service worker, wake lock, microphone) need HTTPS on anything other than `localhost`, so for full testing use a Cloudflare Pages preview deployment, or a tunnel such as `cloudflared tunnel --url http://localhost:4321`.

## Tests

```sh
npm test                 # unit tests (Vitest)
npx playwright install   # once: downloads Chromium and WebKit
npm run test:e2e         # end-to-end tests against the production build (run `npm run build` first)
npm run check            # TypeScript + Astro type check
npm run verify:models    # re-reads model sizes and download hosts from Hugging Face
```

End-to-end tests never contact Hugging Face by default. Chromium is pointed at `scripts/fake-hf.mjs`, a local HTTPS server that serves every model file at exactly its registry size. For Kokoro it serves a small stand-in model (`tests/fixtures/fake-hf/`, built by `scripts/make-fake-models.py`) with the same files, inputs and outputs as the real one, so kokoro-js, transformers.js and ONNX Runtime really load and run it under the real CSP. It outputs a tone instead of speech. Sample PDF, EPUB, DOCX, TXT and Markdown files are in `tests/fixtures/docs/` (built by `scripts/make-sample-docs.py`).

WebKit has no way to redirect a host name, so its download tests are skipped unless you run against the real thing:

```sh
E2E_REAL_MODELS=1 npm run test:e2e   # downloads real models from Hugging Face
```

Every e2e test records all requests (including from workers) and fails if any goes to a host outside the CSP allowlist, uses a method other than GET/HEAD, carries a body, or if the console shows any error (CSP violations show up there).

If Playwright can't download browsers on your network, point it at an installed Chrome: `PW_CHROMIUM_PATH=/path/to/chrome npm run test:e2e -- --project=chromium`.

## Deploy to Cloudflare Pages

1. Push the repo to GitHub and create a Pages project from it (Workers & Pages → Create → Pages → Connect to Git).
2. Build command: `npm run build`. Output directory: `dist`. Environment variable: `NODE_VERSION=22`.
3. Deploy. `public/_headers` is copied to `dist/_headers` and Cloudflare applies it: the CSP, cross-origin isolation, and long caching for hashed assets.

There are no functions, secrets or API keys. Cloudflare Pages rejects files over 25 MiB; the largest file we ship is ONNX Runtime's WASM at 20.6 MiB, and `scripts/copy-ort.mjs` fails the build if that ever grows past the limit. Model files are never in the repo or the build.

## Deploy to Vercel

`vercel.json` holds the same headers as `public/_headers` (CSP with build-time hashes, cross-origin isolation, caching). Vercel reads it before building, so it is generated locally and committed.

1. `npm run build && npm run vercel:config`, then commit `vercel.json`.
2. Push to GitHub and import the repo in Vercel (Add New → Project). The framework (Astro), build command and output directory (`dist`) come from `vercel.json`. Set Node.js to 22 or newer in Project Settings if it isn't already.
3. Deploy. Every build runs `postbuild`, which fails if `vercel.json` no longer matches `dist/_headers` (for example after an Astro update). If that happens, repeat step 1.

After deploying, open the browser console on the live site and check `crossOriginIsolated` is `true`.

The Hobby plan is for personal, non-commercial use and includes 100 GB of transfer a month. Model files come from Hugging Face, so they don't count toward it.

## How privacy is enforced

- **CSP** (`src/config/csp.ts`, mirrored in `public/_headers`, a unit test keeps them identical): scripts only from this site, network connections only to this site and the Hugging Face download hosts. At build time `integrations/csp-headers.ts` adds sha256 hashes for Astro's small inline island bootstrap script, and fails the build if a page gains an inline event handler or style attribute.
- **No third-party code at runtime**: ONNX Runtime is served from `/ort/`, not from jsDelivr (transformers.js's default). Fonts are system fonts.
- **Cross-origin isolation** (COOP `same-origin` + COEP `require-corp`) enables `SharedArrayBuffer`, which multi-threaded WASM needs. Hugging Face sends CORS headers, so model downloads still work. `npm run verify:models` checks this for every file.

## Read Aloud: how it works

- **Input** (`src/lib/readers/`): PDFs with pdf.js (text only, its worker and data files served from this site), EPUBs with JSZip and DOMParser (spine order, chapter titles from the table of contents, footnotes skipped, scripts never run), Word files with Mammoth, plus TXT and Markdown. Libraries load only when a file of that type is opened.
- **Clean-up** (`src/lib/text/`, unit tested): PDF page numbers and repeated headers/footers removed, hyphenated words and wrapped lines rejoined, paragraph breaks kept; quote marks, bullets, ligatures and whitespace tidied. `Intl.Segmenter` splits sentences (with fixes for "Mr.", initials and similar); sentences over 260 characters are split at semicolons, commas or dashes. `# ` lines mark chapters.
- **Speech** (`src/lib/tts/`): the worker generates one sentence at a time and stays 5 ahead of the one playing. Ready sentences are joined (with short fades and natural pauses) into one WAV and played as a block through a single `<audio>` element, so playback within a block is seamless and block changes fall on sentence pauses. One element means lock-screen controls (Media Session) work, audio keeps playing with the screen locked, and speed changes keep the pitch (`playbackRate` + `preservesPitch`).
- **Quick voice and Hindi** use the browser's `speechSynthesis`. kokoro-js 1.2.1 only pronounces English, so Hindi always uses the device's own Hindi voice.
- **Export**: every sentence is generated and saved to IndexedDB as it's made, so a reload resumes the export. Then it's assembled as WAV, or encoded to MP3 with Mediabunny's LAME encoder (which runs in its own worker). EPUBs and documents with chapters can be saved as one file per chapter.
- **Resume**: the listening position for each document is saved on the device and offered next time the same file (or the same pasted text) is opened.

## Models

Every model is listed in `src/lib/models/registry.ts` with its repo, per-device variants (dtype), every file it needs with its exact byte size, license and languages.

The model manager (`src/lib/models/manager.ts`) downloads files itself, straight into the Cache Storage buckets that transformers.js (`transformers-cache`) and kokoro-js (`kokoro-voices`) read from, using the same URL keys. That gives an exact MB-of-total progress bar and a real cancel button, and when a worker later loads the model, every file is a cache hit. A cancelled download resumes at the file it stopped on.

### Add a model

1. Find the ONNX repo on Hugging Face and list its files: `https://huggingface.co/api/models/<repo>/tree/main?recursive=true`.
2. Add an entry to `MODELS` in `registry.ts`: one variant per runtime (`wasm`, `webgpu`, optionally `webgpu-f16`), listing every file the library will request, with its `bytes`. For transformers.js, a dtype maps to a filename suffix: fp32 → none, fp16 → `_fp16`, q8 → `_quantized`, q4 → `_q4`, q4f16 → `_q4f16`.
3. Run `npm run verify:models`. It checks every size and follows every download redirect; if a new host appears, add it to `MODEL_HOSTS` in `src/config/csp.ts` (and `public/_headers`).
4. Add the model and its license to the credits page if it isn't picked up automatically (models are; libraries are listed by hand).

## Workers

Each tool has one worker. Messages are typed discriminated unions (`src/lib/workers/protocol.ts`), generic over a per-tool `ToolSpec` (what `load` and `run` take, what partial and final results look like), so a new tool declares one interface and gets a typed channel:

- page → worker: `load`, `run`, `cancel`
- worker → page: `progress`, `ready`, `partial`, `result`, `error`, `cancelled`

`WorkerClient` (page side) turns these into promises with progress callbacks; `serve()` (worker side) runs jobs one at a time and passes each an `AbortSignal` that `cancel` triggers. Errors always carry a plain-language message and a next step.

## Project layout

```
src/config/        site name, CSP + allowlist, tool copy (how-to, FAQ), languages
src/lib/models/    registry, device detection + tier choice, model manager
src/lib/workers/   message protocol, client, worker host, ONNX Runtime setup
src/lib/storage/   IndexedDB schema (downloads, positions, jobs, transcripts)
src/islands/       Preact islands (tool UIs, consent card, settings)
src/pages/         Astro pages, sitemap.xml, robots.txt
integrations/      build-time CSP hashing
src/lib/text/      clean-up, Markdown, sentence splitting, document model
src/lib/readers/   PDF, EPUB, DOCX, TXT, MD input
src/lib/tts/       Read Aloud worker, players (Kokoro, speechSynthesis), export, positions, Media Session
scripts/           vendor copy, local server with _headers, fake Hugging Face + stand-in models, sample docs, model verification
tests/fixtures/    stand-in models and sample documents
tests/unit/        Vitest
tests/e2e/         Playwright
```

## Transcribe: how it works

- **Input** (`src/lib/stt/decode.ts`): any audio or video file, or a microphone recording. Mediabunny reads the file in small slices and decodes one piece at a time, so a long video is never held in memory at full quality; the browser's own decoder is the fallback. Audio is mixed to mono and resampled to 16 kHz as it streams (`resample.ts`). Sound that starts late in a video is padded so timestamps match the picture.
- **Microphone** (`recorder.ts`): MediaRecorder (WebM/Opus, or MP4 in Safari) with a live level meter. Errors (blocked, no device, busy, insecure page) come with plain-language fixes.
- **Recognition** (`stt.worker.ts`): runs in a worker so the page never freezes. The audio is cut into pieces of at most 30 s at the quietest nearby moment (`chunks.ts`), silent pieces are skipped (Whisper invents text for silence), and each piece's text is sent back as soon as it is ready. Cancel stops within one piece.
- **Failure guards**: each piece has a token cap; if Whisper loops or emits broken characters (common when audio stops mid-sentence) the piece is retried once with repeats discouraged, then cleaned; very long lines are split into timed sentences (`format.ts`).
- **Output**: editable lines with timestamps; copy, or download TXT, SRT, VTT or JSON.

## Safety limits (keeping the computer healthy)

VoiceKit uses only tiny models (Whisper Tiny ~43 MB, Kokoro q8 ~92 MB), always on the processor, never the GPU. On top of that, `src/lib/guard/` enforces:

- **Memory watchdog**: while a job runs, the page's memory use is checked every 3 s. Over the limit (600 to 1500 MB depending on the device, 1200 MB if unknown) the job stops, the model worker is shut down, and a plain-language message explains why.
- **Transcribe**: media over 30 minutes is refused with advice to split it; recordings stop themselves at 20 minutes; the no-streaming fallback decoder only accepts files up to 100 MB; a short pause between audio chunks keeps the processor from pinning.
- **Read Aloud**: at most 250,000 characters (about 40,000 words) per session, cut at a paragraph or sentence end, with a visible note to paste the rest as a second part.
- **Threads**: ONNX Runtime uses at most 4 threads.
