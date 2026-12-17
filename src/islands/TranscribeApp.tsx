import { useEffect, useRef, useState } from 'preact/hooks';
import { LANGUAGES } from '../config/languages.ts';
import { chooseTranscribeTier, chooseVariant, tierModel } from '../lib/models/device.ts';
import { formatBytes, variantBytes, type TierId } from '../lib/models/registry.ts';
import { MAX_AUDIO_MINUTES, MAX_RECORDING_SECONDS, memoryLimitMB, messages } from '../lib/guard/limits.ts';
import { startMemoryWatchdog } from '../lib/guard/memory.ts';
import { decodeToMono16k, DecodeError } from '../lib/stt/decode.ts';
import { clock, normalizeSegments, toJson, toSrt, toText, toVtt } from '../lib/stt/format.ts';
import { toDocx } from '../lib/stt/docx.ts';
import { sendTo } from '../lib/handoff.ts';
import { PauseSplitter, startLiveCapture, type LiveCapture, type LivePiece } from '../lib/stt/live.ts';
import { toInt16, wavBlob } from '../lib/tts/wav.ts';
import { describeMicError, MicError, startRecording, type Recording } from '../lib/stt/recorder.ts';
import type { Segment } from '../lib/stt/spec.ts';
import { createWakeLock } from '../lib/wake-lock.ts';
import { JobCancelled, JobError, type Job } from '../lib/workers/client.ts';
import { ModelConsent } from './ModelConsent.tsx';
import { ListenPanel } from './transcribe/ListenPanel.tsx';
import { useSttWorker } from './useSttWorker.ts';
import { useDevice, useModel } from './useModel.ts';
import './islands.css';
import './transcribe.css';

const ACCEPT = '.mp3,.m4a,.wav,.ogg,.oga,.webm,.mp4,.mov,audio/*,video/*';

interface Source {
  blob: Blob;
  name: string;
  recorded: boolean;
}

type Mic =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'recording'; level: number; seconds: number }
  | { kind: 'error'; message: string; hint: string };

type Phase =
  | { kind: 'idle' }
  | { kind: 'decoding'; fraction: number }
  | { kind: 'working'; done: number; total: number }
  | { kind: 'stopping' }
  | { kind: 'done' }
  | { kind: 'stopped' }
  | { kind: 'error'; message: string; hint: string };

const busy = (p: Phase) => p.kind === 'decoding' || p.kind === 'working' || p.kind === 'stopping';

function download(name: string, text: string | Blob, type: string) {
  const url = URL.createObjectURL(typeof text === 'string' ? new Blob([text], { type }) : text);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function TranscribeApp() {
  const device = useDevice();
  const [tier, setTier] = useState<TierId | null>(null);
  const [language, setLanguage] = useState('auto');
  const [translate, setTranslate] = useState(false);
  // A file may have been chosen before this island hydrated.
  const [source, setSource] = useState<Source | null>(() => {
    const f = typeof document === 'undefined' ? null : ((document.getElementById('tr-file') as HTMLInputElement | null)?.files?.[0] ?? null);
    return f ? { blob: f, name: f.name, recorded: false } : null;
  });
  const [over, setOver] = useState(false);
  const [wantsModel, setWantsModel] = useState(false);
  const [mic, setMic] = useState<Mic>({ kind: 'idle' });
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [segments, setSegments] = useState<Segment[]>([]);
  const [query, setQuery] = useState('');
  const [hit, setHit] = useState(0);
  const workStart = useRef(0);
  const [copied, setCopied] = useState<'plain' | 'times' | null>(null);
  const [notice, setNotice] = useState('');
  // Playback linked to the transcript: click a time to jump there; the line being heard is highlighted.
  const mediaRef = useRef<HTMLAudioElement>(null);
  const [active, setActive] = useState(-1);

  const recording = useRef<Recording | null>(null);
  const recStart = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const job = useRef<Job<unknown> | null>(null);
  const pendingRun = useRef(false);
  const memoryTrip = useRef<number | null>(null);

  const choice = device ? chooseTranscribeTier(device) : null;
  useEffect(() => {
    if (choice && tier === null) setTier(choice.tier);
  }, [choice?.tier]);

  const model = tier ? tierModel(tier) : null;
  const { variant, state, start, cancel } = useModel(wantsModel ? model : null, device);
  const stt = useSttWorker(wantsModel && state.kind === 'ready' ? model : null, wantsModel && state.kind === 'ready' ? variant : null);
  const reason = choice && tier === choice.tier ? choice.reason : undefined;
  const shownVariant = model && device ? chooseVariant(model, device) : null;
  const working = busy(phase);

  // Preview URL for the source, so a recording can be played back to check the mic worked.
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!source) return setPreviewUrl(null);
    const url = URL.createObjectURL(source.blob);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [source]);

  // Stop a recording or job if the page goes away.
  useEffect(
    () => () => {
      recording.current?.cancel();
      abort.current?.abort();
      job.current?.cancel();
    },
    [],
  );

  function pick(f: File | undefined | null) {
    if (!f || working) return;
    setSource({ blob: f, name: f.name, recorded: false });
    setSegments([]);
    setPhase({ kind: 'idle' });
  }

  // A recording stops by itself at the cap, so a forgotten recording can't grow without end.
  useEffect(() => {
    if (mic.kind === 'recording' && mic.seconds >= MAX_RECORDING_SECONDS) {
      void toggleRecording();
      setNotice(messages.recordingCap);
    }
  }, [mic.kind === 'recording' ? mic.seconds : -1]);

  // ---------------------------------------------------------------- microphone
  async function toggleRecording() {
    if (mic.kind === 'recording') {
      const rec = recording.current;
      recording.current = null;
      setMic({ kind: 'idle' });
      if (!rec) return;
      try {
        const blob = await rec.stop();
        if (blob.size === 0) throw new MicError('other', 'Nothing was recorded.', 'Check that the right microphone is selected in your system settings, then try again.');
        const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
        setSource({ blob, name: `Recording ${stamp}.${ext}`, recorded: true });
        setSegments([]);
        setPhase({ kind: 'idle' });
      } catch (err) {
        const e = describeMicError(err);
        setMic({ kind: 'error', message: e.message, hint: e.hint });
      }
      return;
    }
    if (working || mic.kind === 'starting') return;
    setMic({ kind: 'starting' });
    try {
      recStart.current = Date.now();
      recording.current = await startRecording((level) =>
        setMic((m) => (m.kind === 'recording' ? { ...m, level, seconds: Math.floor((Date.now() - recStart.current) / 1000) } : m)),
      );
      setMic({ kind: 'recording', level: 0, seconds: 0 });
    } catch (err) {
      const e = describeMicError(err);
      setMic({ kind: 'error', message: e.message, hint: e.hint });
    }
  }

  // ---------------------------------------------------------------- live transcription
  // The microphone is cut into pieces at pauses; each piece is transcribed while the person keeps talking.
  const [live, setLive] = useState<{ on: boolean; seconds: number; level: number; behind: number } | null>(null);
  const liveCap = useRef<LiveCapture | null>(null);
  const liveQueue = useRef<LivePiece[]>([]);
  const liveBusy = useRef(false);
  const liveOn = useRef(false);
  const liveAudio = useRef<Int16Array[]>([]);
  const liveSamples = useRef(0);
  const sttRef = useRef(stt);
  sttRef.current = stt;
  const langRef = useRef({ language, translate });
  langRef.current = { language, translate };

  const queuedSeconds = () => liveQueue.current.reduce((n, p) => n + p.pcm.length / 16_000, 0);

  const [polishing, setPolishing] = useState(false);

  function finishLive() {
    const total = liveSamples.current;
    const chunks = liveAudio.current;
    setLive(null);
    liveAudio.current = [];
    liveSamples.current = 0;
    if (total === 0) return setPhase({ kind: 'done' });
    const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setSource({ blob: wavBlob(chunks, 16_000), name: `Live ${stamp}.wav`, recorded: true });
    // Second pass: the whole recording at once gives Whisper more context than the short live pieces.
    const pcm = new Float32Array(total);
    let o = 0;
    for (const c of chunks) {
      for (let i = 0; i < c.length; i++) pcm[o + i] = (c[i] ?? 0) / 32768;
      o += c.length;
    }
    void polishLive(pcm);
  }

  async function polishLive(pcm: Float32Array) {
    const client = sttRef.current;
    if (client.kind !== 'ready') return setPhase({ kind: 'done' });
    const seconds = pcm.length / 16_000;
    setPolishing(true);
    workStart.current = performance.now();
    setPhase({ kind: 'working', done: 0, total: seconds });
    try {
      const { language: lang, translate: tr } = langRef.current;
      const j = client.client.run(
        { pcm, language: lang === 'auto' ? null : lang, translate: tr },
        { onProgress: (p) => p.stage === 'transcribing' && setPhase({ kind: 'working', done: p.done ?? 0, total: p.total ?? seconds }) },
        [pcm.buffer],
      );
      job.current = j as Job<unknown>;
      const res = await j.promise;
      if (res.segments.length) setSegments(normalizeSegments(res.segments));
    } catch {
      // Stopped or failed: the live draft stays as it is.
    } finally {
      job.current = null;
      setPolishing(false);
      setPhase({ kind: 'done' });
    }
  }

  async function drainLive() {
    const client = sttRef.current;
    if (liveBusy.current || client.kind !== 'ready') return;
    const piece = liveQueue.current.shift();
    if (!piece) {
      if (!liveOn.current) finishLive();
      return;
    }
    liveBusy.current = true;
    setLive((l) => (l ? { ...l, behind: queuedSeconds() } : l));
    try {
      const { language: lang, translate: tr } = langRef.current;
      const pcm = piece.pcm;
      const res = await client.client.run({ pcm, language: lang === 'auto' ? null : lang, translate: tr }, {}, [pcm.buffer]).promise;
      const shifted = res.segments.map((x) => ({ ...x, start: x.start + piece.startSec, end: x.end + piece.startSec }));
      if (shifted.length) setSegments((all) => normalizeSegments([...all, ...shifted]));
    } catch (err) {
      if (!(err instanceof JobCancelled)) setNotice('A part of the live transcript could not be transcribed and was skipped.');
    } finally {
      liveBusy.current = false;
      setLive((l) => (l ? { ...l, behind: queuedSeconds() } : l));
      void drainLive();
    }
  }

  // Pieces waiting for the model start as soon as it is ready.
  useEffect(() => {
    if (stt.kind === 'ready') void drainLive();
  }, [stt.kind]);

  async function startLive() {
    if (live || working || mic.kind !== 'idle') return;
    setSegments([]);
    setNotice('');
    setSource(null);
    setPhase({ kind: 'idle' });
    setWantsModel(true);
    const splitter = new PauseSplitter();
    liveQueue.current = [];
    liveAudio.current = [];
    liveSamples.current = 0;
    const began = Date.now();
    setLive({ on: true, seconds: 0, level: 0, behind: 0 });
    try {
      liveCap.current = await startLiveCapture(
        (pcm) => {
          liveAudio.current.push(toInt16(pcm, 16_000, 0));
          liveSamples.current += pcm.length;
          const pieces = splitter.push(pcm);
          if (pieces.length) {
            liveQueue.current.push(...pieces);
            void drainLive();
          }
        },
        (level) => setLive((l) => (l ? { ...l, level, seconds: Math.floor((Date.now() - began) / 1000) } : l)),
      );
      liveOn.current = true;
      liveSplitter.current = splitter;
    } catch (err) {
      setLive(null);
      const e = describeMicError(err);
      setMic({ kind: 'error', message: e.message, hint: e.hint });
    }
  }
  const liveSplitter = useRef<PauseSplitter | null>(null);

  function stopLive() {
    liveCap.current?.stop();
    liveCap.current = null;
    liveOn.current = false;
    const last = liveSplitter.current?.flush();
    liveSplitter.current = null;
    if (last) liveQueue.current.push(last);
    setLive((l) => (l ? { ...l, on: false, level: 0, behind: queuedSeconds() } : l));
    void drainLive();
  }

  // Live listening stops by itself at the recording cap.
  useEffect(() => {
    if (live?.on && live.seconds >= MAX_RECORDING_SECONDS) {
      stopLive();
      setNotice(messages.recordingCap);
    }
  }, [live?.seconds]);

  useEffect(() => () => liveCap.current?.stop(), []);

  // ---------------------------------------------------------------- transcription
  function requestTranscribe() {
    if (!source || !model || working) return;
    pendingRun.current = true;
    setWantsModel(true);
    if (stt.kind === 'ready') void run();
  }

  // The model finished downloading / loading after the button was pressed.
  useEffect(() => {
    if (pendingRun.current && stt.kind === 'ready') void run();
  }, [stt.kind]);

  async function run() {
    if (!source || stt.kind !== 'ready' || !pendingRun.current) return;
    pendingRun.current = false;
    const controller = new AbortController();
    abort.current = controller;
    const wake = createWakeLock();
    void wake.acquire();
    setSegments([]);
    setNotice('');
    setPhase({ kind: 'decoding', fraction: 0 });
    memoryTrip.current = null;
    const limitMB = memoryLimitMB(device?.deviceMemoryGB ?? null);
    const stopWatch = startMemoryWatchdog({
      limitMB,
      onExceed: (usedMB) => {
        // Stop everything and throw the worker (and the memory it holds) away.
        memoryTrip.current = usedMB;
        controller.abort();
        job.current?.cancel();
        setWantsModel(false);
      },
    });
    try {
      const { pcm, seconds } = await decodeToMono16k(source.blob, {
        signal: controller.signal,
        onProgress: (fraction) => setPhase({ kind: 'decoding', fraction }),
      });
      controller.signal.throwIfAborted();
      if (seconds < 0.3) throw new DecodeError('That recording is too short.', 'Record or choose at least a second of speech.');
      workStart.current = performance.now();
      setPhase({ kind: 'working', done: 0, total: seconds });
      const j = stt.client.run(
        { pcm, language: language === 'auto' ? null : language, translate },
        {
          onProgress: (p) => p.stage === 'transcribing' && setPhase({ kind: 'working', done: p.done ?? 0, total: p.total ?? seconds }),
          onPartial: (d) => setSegments((s) => [...s, ...d.segments]),
        },
        [pcm.buffer],
      );
      job.current = j as Job<unknown>;
      const result = await j.promise;
      setSegments(normalizeSegments(result.segments));
      setPhase({ kind: 'done' });
    } catch (err) {
      if (memoryTrip.current !== null) {
        setPhase({ kind: 'error', message: messages.memory(memoryTrip.current, limitMB), hint: messages.memoryHint });
      } else if (err instanceof JobCancelled || controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        setPhase({ kind: 'stopped' });
      } else if (err instanceof DecodeError) {
        setPhase({ kind: 'error', message: err.message, hint: err.hint });
      } else if (err instanceof JobError) {
        setPhase({ kind: 'error', message: err.detail.message, hint: err.detail.hint });
      } else {
        setPhase({ kind: 'error', message: 'Something went wrong while transcribing.', hint: 'Reload the page and try again.' });
      }
    } finally {
      stopWatch();
      job.current = null;
      abort.current = null;
      wake.dispose();
    }
  }

  function stopTranscribing() {
    setPhase({ kind: 'stopping' });
    abort.current?.abort();
    job.current?.cancel();
  }

  // ---------------------------------------------------------------- results
  const baseName = (source?.name ?? 'transcript').replace(/\.[^.]+$/, '') || 'transcript';
  const edit = (i: number, text: string) => setSegments((s) => s.map((x, k) => (k === i ? { ...x, text } : x)));
  async function copyText(withTimes: boolean) {
    try {
      await navigator.clipboard.writeText(toText(segments, withTimes));
      setCopied(withTimes ? 'times' : 'plain');
      setTimeout(() => setCopied(null), 1800);
    } catch {
      /* clipboard blocked: the text is still selectable on the page */
    }
  }

  function playFrom(seconds: number) {
    const m = mediaRef.current;
    if (!m) return;
    m.currentTime = seconds;
    void m.play().catch(() => {});
  }
  function onTime() {
    const m = mediaRef.current;
    if (!m) return;
    const t = m.currentTime;
    let i = -1;
    for (let k = 0; k < segments.length; k++) {
      if ((segments[k]?.start ?? Infinity) <= t) i = k;
      else break;
    }
    if (i !== active) setActive(i);
  }

  // Time left, from how fast this device has been going so far.
  let eta = '';
  if (phase.kind === 'working' && phase.done > 0) {
    const elapsed = (performance.now() - workStart.current) / 1000;
    if (elapsed > 4) {
      const left = Math.max(0, (elapsed * (phase.total - phase.done)) / phase.done);
      eta = left < 60 ? ' Under a minute left.' : ` About ${Math.round(left / 60)} min left.`;
    }
  }

  // Find in the transcript.
  const q = query.trim().toLowerCase();
  const hits = q ? segments.flatMap((s, i) => (s.text.toLowerCase().includes(q) ? [i] : [])) : [];
  function goToHit(n: number) {
    if (hits.length === 0) return;
    const k = ((n % hits.length) + hits.length) % hits.length;
    setHit(k);
    const i = hits[k]!;
    const el = document.querySelectorAll<HTMLTextAreaElement>('.segment__text')[i];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const at = el.value.toLowerCase().indexOf(q);
    el.focus({ preventScroll: true });
    if (at >= 0) el.setSelectionRange(at, at + q.length);
  }

  async function saveWord(withTimes: boolean) {
    const blob = await toDocx(segments, source?.name ?? 'Transcript', withTimes);
    download(`${baseName}${withTimes ? ' (timestamps)' : ''}.docx`, blob, blob.type);
  }

  function summariseIt() {
    sendTo('summarise', toText(segments, false), source?.name ?? 'Transcript');
  }

  const pct = phase.kind === 'working' ? Math.min(100, Math.round((phase.done / Math.max(1, phase.total)) * 100)) : 0;

  return (
    <div class="tool">
      <div
        class="dropzone"
        data-over={over ? 'true' : 'false'}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer?.files[0]);
        }}
      >
        <span class="icon-tile" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M12 15V4m0 0L8 8m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
          </svg>
        </span>
        <p class="dropzone__title">{source ? source.name : 'Drop an audio or video file here'}</p>
        <p class="dropzone__hint small muted">
          {source ? `${formatBytes(source.blob.size)} · tap to choose a different file` : 'or tap to choose one · MP3, M4A, WAV, OGG, WebM, MP4, MOV'}
        </p>
        <label for="tr-file" class="visually-hidden">
          Choose an audio or video file
        </label>
        <input id="tr-file" type="file" accept={ACCEPT} disabled={working} onChange={(e) => pick((e.currentTarget as HTMLInputElement).files?.[0])} />
      </div>

      <div class="tool__bar">
        <button
          type="button"
          class={`btn btn--large${mic.kind === 'recording' ? ' btn--recording' : ''}`}
          disabled={working || mic.kind === 'starting' || live !== null}
          onClick={() => void toggleRecording()}
        >
          {mic.kind === 'recording' ? 'Stop recording' : mic.kind === 'starting' ? 'Waiting for the microphone…' : 'Record from microphone'}
        </button>
        <button
          type="button"
          class={`btn btn--large${live?.on ? ' btn--recording' : ''}`}
          disabled={working || mic.kind !== 'idle' || (live !== null && !live.on)}
          onClick={() => (live?.on ? stopLive() : void startLive())}
        >
          {live?.on ? 'Stop live' : live ? 'Finishing…' : 'Live transcribe'}
        </button>
        {mic.kind === 'recording' && (
          <div class="mic" role="status" aria-label="Recording">
            <span class="mic__dot" aria-hidden="true" />
            <span class="mic__time">{clock(mic.seconds)}</span>
            <span class="mic__meter" aria-hidden="true">
              <span class="mic__level" style={{ width: `${Math.round(mic.level * 100)}%` }} />
            </span>
          </div>
        )}
      </div>
      {live && (
        <div class="live" role="status" aria-live="polite">
          {live.on && (
            <div class="mic" aria-label="Listening">
              <span class="mic__dot" aria-hidden="true" />
              <span class="mic__time">{clock(live.seconds)}</span>
              <span class="mic__meter" aria-hidden="true">
                <span class="mic__level" style={{ width: `${Math.round(live.level * 100)}%` }} />
              </span>
            </div>
          )}
          <p class="small muted">
            {stt.kind !== 'ready'
              ? 'Listening. Your words will appear here as soon as the speech model is ready.'
              : !live.on
                ? 'Finishing the last words…'
                : live.behind > 6
                  ? `Catching up: about ${Math.round(live.behind)} s behind. Your device is slower than your speech; nothing is lost.`
                  : 'Listening. Text appears a moment after each pause.'}
          </p>
        </div>
      )}
      {mic.kind === 'error' && (
        <p class="tool__error" role="alert">
          <strong>{mic.message}</strong> {mic.hint}
        </p>
      )}
      {source?.recorded && previewUrl && segments.length === 0 && (
        <audio class="preview" controls src={previewUrl} aria-label="Play back your recording" />
      )}

      {model && (
        <p class="model-note small" data-testid="model-note">
          <strong>{model.name}</strong> · {shownVariant ? formatBytes(variantBytes(shownVariant)) : '…'} download · runs on your processor.{' '}
          {reason ? `${reason}. ` : ''}Keeps memory use low. Recordings up to {MAX_AUDIO_MINUTES} minutes.
        </p>
      )}

      <div class="options-row">
        <label>
          Language
          <select value={language} disabled={working} onChange={(e) => setLanguage((e.currentTarget as HTMLSelectElement).value)}>
            <option value="auto">Detect automatically</option>
            <optgroup label="Indian languages">
              {LANGUAGES.filter((l) => l.group === 'india').map((l) => (
                <option value={l.code} key={l.code}>
                  {l.name}
                  {l.native ? ` · ${l.native}` : ''}
                </option>
              ))}
            </optgroup>
            <optgroup label="Other languages">
              {LANGUAGES.filter((l) => l.group === 'other').map((l) => (
                <option value={l.code} key={l.code}>
                  {l.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <label class="check">
          <input type="checkbox" checked={translate} disabled={working} onChange={(e) => setTranslate((e.currentTarget as HTMLInputElement).checked)} />
          Translate into English
        </label>
      </div>
      <div class="tool__bar">
        {working ? (
          <button type="button" class="btn btn--large" disabled={phase.kind === 'stopping'} onClick={stopTranscribing}>
            {phase.kind === 'stopping' ? 'Stopping…' : 'Stop'}
          </button>
        ) : (
          <button
            type="button"
            class="btn btn--primary btn--large"
            disabled={!source || !model || mic.kind === 'recording' || live !== null || (wantsModel && stt.kind === 'loading')}
            onClick={requestTranscribe}
          >
            Transcribe
          </button>
        )}
      </div>

      {wantsModel && model && (
        <ModelConsent model={model} variant={variant} state={state} onStart={start} onCancel={cancel} reason={reason}>
          {stt.kind === 'loading' && (
            <p class="tool__notice" role="status">
              Starting {model.name}…
            </p>
          )}
          {stt.kind === 'error' && (
            <p class="tool__error" role="alert">
              <strong>{stt.message}</strong> {stt.hint}
            </p>
          )}
        </ModelConsent>
      )}

      {notice && (
        <p class="tool__notice" role="status">
          {notice}
        </p>
      )}

      <div aria-live="polite" class="status">
        {phase.kind === 'decoding' && (
          <div class="progress">
            <p class="small">Reading the audio… {Math.round(phase.fraction * 100)}%</p>
            <progress max={1} value={phase.fraction} aria-label="Reading the audio" />
          </div>
        )}
        {phase.kind === 'working' && (
          <div class="progress">
            <p class="small">
              {polishing
                ? `Improving the live transcript using the whole recording… ${pct}%. The draft below will be replaced when it is done.`
                : `Transcribing… ${clock(phase.done)} of ${clock(phase.total)} (${pct}%). Text appears below as it is ready.`}
              {eta}
            </p>
            <progress max={phase.total} value={phase.done} aria-label="Transcribing" />
          </div>
        )}
        {phase.kind === 'stopping' && <p class="small">Stopping after the current piece…</p>}
        {phase.kind === 'stopped' && <p class="small muted">Stopped. {segments.length > 0 ? 'What was transcribed so far is below.' : ''}</p>}
        {phase.kind === 'done' && segments.length === 0 && (
          <p class="tool__notice">No speech was found. Check that the right language is selected and that the file has clear speech.</p>
        )}
        {phase.kind === 'error' && (
          <p class="tool__error" role="alert">
            <strong>{phase.message}</strong> {phase.hint}
          </p>
        )}
      </div>

      {segments.length > 0 && (
        <section class="transcript card" aria-label="Transcript">
          <div class="transcript__bar">
            <div class="transcript__actions">
              <button type="button" class="btn btn--small btn--primary" onClick={() => void copyText(false)}>
                {copied === 'plain' ? 'Copied' : 'Copy all text'}
              </button>
              <button type="button" class="btn btn--small" onClick={() => void copyText(true)}>
                {copied === 'times' ? 'Copied' : 'Copy with timestamps'}
              </button>
            </div>
            <div class="transcript__actions">
              <button type="button" class="btn btn--small" onClick={summariseIt}>
                Summarise this transcript
              </button>
              <button type="button" class="btn btn--small" onClick={() => sendTo('read-aloud', toText(segments, false), source?.name ?? 'Transcript')} disabled={live !== null}>
                Open in Read Aloud
              </button>
            </div>
            <div class="transcript__actions" role="group" aria-label="Download">
              <button type="button" class="btn btn--small" onClick={() => void saveWord(false)}>
                Word
              </button>
              <button type="button" class="btn btn--small" onClick={() => void saveWord(true)}>
                Word with times
              </button>
              <button type="button" class="btn btn--small" onClick={() => download(`${baseName}.txt`, toText(segments, false), 'text/plain')}>
                TXT
              </button>
              <button type="button" class="btn btn--small" onClick={() => download(`${baseName}.srt`, toSrt(segments), 'application/x-subrip')}>
                SRT
              </button>
              <button type="button" class="btn btn--small" onClick={() => download(`${baseName}.vtt`, toVtt(segments), 'text/vtt')}>
                VTT
              </button>
              <button type="button" class="btn btn--small" onClick={() => download(`${baseName}.json`, toJson(segments), 'application/json')}>
                JSON
              </button>
            </div>
          </div>
          {previewUrl && (
            <audio
              ref={mediaRef}
              class="transcript__player"
              controls
              src={previewUrl}
              aria-label="Play the audio alongside the transcript"
              onTimeUpdate={onTime}
              onSeeked={onTime}
            />
          )}
          {(phase.kind === 'done' || phase.kind === 'stopped') && (
            <ListenPanel
              segments={segments}
              language={language}
              translate={translate}
              onOpen={() => {
                // The original recording stays the default; stop it while a voice reads the text.
                mediaRef.current?.pause();
                // Free the transcription model's memory before the voice model loads.
                setWantsModel(false);
              }}
            />
          )}
          <div class="transcript__find" role="search">
            <label class="visually-hidden" for="tr-find">
              Find in transcript
            </label>
            <input
              id="tr-find"
              type="search"
              placeholder="Find in transcript"
              value={query}
              onInput={(e) => {
                setQuery((e.currentTarget as HTMLInputElement).value);
                setHit(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  goToHit(e.shiftKey ? hit - 1 : hit + 1);
                }
              }}
            />
            {q && (
              <>
                <span class="small muted" aria-live="polite">
                  {hits.length === 0 ? 'No matches' : `${Math.min(hit + 1, hits.length)} of ${hits.length}`}
                </span>
                <button type="button" class="btn btn--small" onClick={() => goToHit(hit - 1)} disabled={hits.length === 0} aria-label="Previous match">
                  ↑
                </button>
                <button type="button" class="btn btn--small" onClick={() => goToHit(hit + 1)} disabled={hits.length === 0} aria-label="Next match">
                  ↓
                </button>
              </>
            )}
          </div>
          <ol class="transcript__list">
            {segments.map((s, i) => (
              <li key={`${i}-${s.start}`} class={`segment${i === active ? ' segment--active' : ''}${q && hits.includes(i) ? ' segment--match' : ''}`} aria-current={i === active ? 'true' : undefined}>
                <button type="button" class="segment__time" onClick={() => playFrom(s.start)} aria-label={`Play from ${clock(s.start)}`} disabled={!previewUrl}>
                  {clock(s.start)}
                </button>
                <textarea
                  class="segment__text"
                  rows={Math.max(1, Math.ceil(s.text.length / 70))}
                  value={s.text}
                  aria-label={`Text at ${clock(s.start)}`}
                  onInput={(e) => edit(i, (e.currentTarget as HTMLTextAreaElement).value)}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
