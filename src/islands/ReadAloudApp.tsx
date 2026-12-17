import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { KOKORO_DEFAULT_VOICE, getModel } from '../lib/models/registry.ts';
import { ACCEPTED_FILES, pastedSource, readFile, UnsupportedFileError, type LoadedDocument } from '../lib/readers/index.ts';
import { getSetting, setSetting } from '../lib/storage/db.ts';
import { cleanPlainText, detectScript } from '../lib/text/normalize.ts';
import { BatchedDocument } from '../lib/text/batch.ts';
import { clampText, memoryLimitMB, messages } from '../lib/guard/limits.ts';
import { startMemoryWatchdog } from '../lib/guard/memory.ts';
import type { ReadDoc } from '../lib/text/segment.ts';
import { bindMediaSession, updateMediaSession } from '../lib/tts/media-session.ts';
import { KokoroPlayer, type Player, type PlayerState, type SentenceStore } from '../lib/tts/player.ts';
import { loadSentence, pruneOldAudio, recordGenTime, storeSentence } from '../lib/tts/audio-cache.ts';
import { BackgroundRenderer, watchCharging } from '../lib/tts/background.ts';
import { docIdFor, forgetPosition, loadPosition, resolvePosition, savePosition } from '../lib/tts/positions.ts';
import { deviceVoices, SpeechPlayer, whenVoicesReady } from '../lib/tts/speech-player.ts';
import { silentWavUrl } from '../lib/tts/wav.ts';
import { ModelConsent } from './ModelConsent.tsx';
import { ExportPanel } from './read-aloud/ExportPanel.tsx';
import { Reader } from './read-aloud/Reader.tsx';
import { useTtsWorker } from './read-aloud/useTtsWorker.ts';
import { VoicePanel } from './read-aloud/VoicePanel.tsx';
import { takeFrom } from '../lib/handoff.ts';
import { useDevice, useModel } from './useModel.ts';
import './islands.css';
import './composer.css';
import './read-aloud/read-aloud.css';

const kokoro = getModel('kokoro-82m');
const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

type Source = Omit<LoadedDocument, 'text'>;
type Lang = 'auto' | 'en' | 'hi';
type Engine = 'kokoro' | 'speech';

export default function ReadAloudApp() {
  const device = useDevice();

  // ---------------------------------------------------------------- input
  // The textarea is server-rendered, so someone may type before this island hydrates.
  const [text, setText] = useState(() =>
    typeof document === 'undefined' ? '' : ((document.getElementById('ra-text') as HTMLTextAreaElement | null)?.value ?? ''),
  );
  const [source, setSource] = useState<Source | null>(null);
  // Text sent from Transcribe or Summarise ("Read aloud").
  const [handedFrom, setHandedFrom] = useState('');
  useEffect(() => {
    const h = takeFrom('read-aloud');
    if (h) {
      setText(h.text);
      setHandedFrom(h.title || 'another tool');
    }
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [inputError, setInputError] = useState('');
  const [limitNotice, setLimitNotice] = useState('');
  const [lang, setLang] = useState<Lang>('auto');
  const [over, setOver] = useState(false);
  // Words and a rough listening time at normal speed (about 155 words a minute).
  const words = useMemo(() => (text.match(/\S+/g) ?? []).length, [text]);
  const listenMinutes = Math.max(1, Math.round(words / 155));
  // Memoised: a large paste would otherwise be scanned again on every render.
  const detected = useMemo(() => detectScript(text), [text]);
  const effectiveLang: 'en' | 'hi' = lang === 'auto' ? (detected === 'devanagari' ? 'hi' : 'en') : lang;

  // ---------------------------------------------------------------- listening
  const [stage, setStage] = useState<'edit' | 'listen'>('edit');
  const [doc, setDoc] = useState<ReadDoc | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  // Long text is prepared in the background in batches; `doc` fills in while it is being read.
  const [docVersion, setDocVersion] = useState(0);
  const [prep, setPrep] = useState({ fraction: 1, done: true });
  const batchRef = useRef<BatchedDocument | null>(null);
  const buildAbort = useRef<AbortController | null>(null);
  const uiPending = useRef(false);
  const uiLatest = useRef({ fraction: 1, done: true });
  const [docTitle, setDocTitle] = useState('');
  const [engine, setEngine] = useState<Engine | null>(null);
  const [current, setCurrent] = useState(0);
  const [pstate, setPState] = useState<PlayerState>('idle');
  const [pmsg, setPMsg] = useState('');
  const [rate, setRate] = useState(1);
  const [voice, setVoice] = useState(KOKORO_DEFAULT_VOICE);
  const [speechVoice, setSpeechVoice] = useState<string | null>(null);
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const [panel, setPanel] = useState<'none' | 'voice' | 'export'>('none');

  const audioRef = useRef<HTMLAudioElement>(null);
  const playerRef = useRef<Player | null>(null);
  const docIdRef = useRef<string | null>(null);
  docIdRef.current = docId;
  const [charging, setCharging] = useState<boolean | null>(null);
  useEffect(() => {
    void pruneOldAudio();
    return watchCharging(setCharging);
  }, []);
  /** Sentences the player makes are kept for "Save audio", and reused when listening again. */
  const store = useMemo<SentenceStore>(
    () => ({
      save: (seg, v, pcm) => {
        const id = docIdRef.current;
        if (id) void storeSentence(id, v, seg, pcm);
      },
      load: (seg, v) => {
        const id = docIdRef.current;
        return id ? loadSentence(id, v, seg) : Promise.resolve(null);
      },
      timed: recordGenTime,
    }),
    [],
  );
  const autoStart = useRef<number | null>(null);
  const lastSaved = useRef(0);

  // ---------------------------------------------------------------- model
  const [wantModel, setWantModel] = useState(false);
  const [forceWasm, setForceWasm] = useState(false);
  // The worker (and the ~100 MB model in memory) starts on the first Listen, not on page load.
  const [ttsWanted, setTtsWanted] = useState(false);
  const { variant, state: mstate, start: startDownload, cancel: cancelDownload } = useModel(wantModel ? kokoro : null, device, forceWasm ? 'wasm' : undefined);
  const tts = useTtsWorker(kokoro, ttsWanted && mstate.kind === 'ready' ? variant : null);
  const kokoroClient = tts.kind === 'ready' ? tts.client : null;

  // Find out (without downloading anything) whether Kokoro is already on this device.
  useEffect(() => {
    if (device) setWantModel(true);
  }, [device]);

  // Saved preferences
  useEffect(() => {
    void getSetting<number>('ra.rate').then((r) => r && setRate(r));
    void getSetting<string>('ra.voice').then((v) => v && setVoice(v));
  }, []);

  // ---------------------------------------------------------------- files

  async function onFile(file: File | undefined) {
    if (!file) return;
    setInputError('');
    setBusy(`Opening ${file.name}…`);
    try {
      const loaded = await readFile(file, (m) => setBusy(m));
      const { text: t, ...src } = loaded;
      stopListening();
      setText(t);
      setSource(src);
    } catch (err) {
      setInputError(
        err instanceof UnsupportedFileError
          ? err.message
          : `${file.name} couldn't be read. It may be damaged or protected. If it's a PDF or e-book with DRM, it can't be opened here.`,
      );
    } finally {
      setBusy(null);
    }
  }

  // ---------------------------------------------------------------- start / stop

  async function startListening() {
    // Unlock audio inside the tap: iPhones only allow sound that starts from a user action.
    const audio = audioRef.current;
    if (audio && effectiveLang === 'en') {
      audio.src = silentWavUrl();
      void audio.play().catch(() => {});
    }
    if (!/\S/.test(text)) {
      setInputError('There is nothing to read yet. Paste some text or open a file.');
      return;
    }
    // Prepare the text in the background, a batch at a time. The first batch is
    // small, so the first sentences are ready within milliseconds.
    buildAbort.current?.abort();
    const ac = new AbortController();
    buildAbort.current = ac;
    // Cap how much is prepared in one session; the rest can be pasted as a second part.
    const clamped = clampText(text);
    const raw = clamped.text;
    setLimitNotice(clamped.truncated ? messages.textCap(clamped.omitted) : '');
    const batched = new BatchedDocument(raw, {
      lang: effectiveLang,
      title: source?.title ?? 'Start',
      ...(!source && { clean: cleanPlainText }),
      signal: ac.signal,
      onBatch: (b) => {
        if (ac.signal.aborted) return;
        uiLatest.current = { fraction: b.fraction, done: b.done };
        playerRef.current?.appended();
        if (uiPending.current) return;
        uiPending.current = true;
        requestAnimationFrame(() => {
          uiPending.current = false;
          setDocVersion((v) => v + 1);
          setPrep(uiLatest.current);
        });
      },
    });
    batchRef.current = batched;
    batched.finished.catch(() => {
      if (ac.signal.aborted) return;
      setInputError("This text couldn't be prepared. Try a smaller piece of it.");
      stopListening();
    });
    await batched.whenSegments(1);
    if (ac.signal.aborted) return;
    const d = batched.doc;
    if (d.segments.length === 0) {
      setInputError('There is nothing to read yet. Paste some text or open a file.');
      batchRef.current = null;
      return;
    }
    setDoc(d);
    setDocVersion((v) => v + 1);
    setPrep({ fraction: batched.fraction, done: batched.done });
    setStage('listen');
    if (effectiveLang === 'en') setTtsWanted(true);
    setPanel('none');
    const title = source?.title ?? (d.segments[0]?.text.slice(0, 60) || 'Pasted text');
    setDocTitle(title);
    const id = await docIdFor(source?.sourceKey ?? (await pastedSource(raw)));
    if (ac.signal.aborted) return;
    setDocId(id);

    const saved = await loadPosition(id);
    if (ac.signal.aborted) return;
    // Resuming deep into a long text: wait (a few milliseconds) until that part has been prepared.
    if (saved) await batched.whenSegments(saved.sentenceIndex + 1);
    if (ac.signal.aborted) return;
    const resumeIndex = saved ? resolvePosition(saved, d.segments) : 0;
    setCurrent(resumeIndex);
    if (resumeIndex > 0) setResumeAt(resumeIndex);
    else autoStart.current = 0;

    if (effectiveLang === 'hi') setEngine('speech');
    else if (tts.kind === 'ready') setEngine('kokoro');
    else setEngine(null); // waits for the model, or for the user to choose Quick voice
  }

  function stopListening() {
    buildAbort.current?.abort();
    batchRef.current = null;
    playerRef.current?.destroy();
    playerRef.current = null;
    setStage('edit');
    setEngine(null);
    setDoc(null);
    setPState('idle');
    setResumeAt(null);
    setPanel('none');
  }

  // Memory watchdog: while listening, stop everything if this tab uses too much memory.
  useEffect(() => {
    if (stage !== 'listen') return;
    const limitMB = memoryLimitMB(device?.deviceMemoryGB ?? null);
    return startMemoryWatchdog({
      limitMB,
      onExceed: (usedMB) => {
        stopListening();
        setTtsWanted(false); // also stops the voice model's worker and frees its memory
        setInputError(`${messages.memory(usedMB, limitMB)} ${messages.memoryHint}`);
      },
    });
  }, [stage]);

  // When the model finishes loading after the user pressed Listen, switch to it.
  useEffect(() => {
    if (stage === 'listen' && engine === null && tts.kind === 'ready' && effectiveLang === 'en') {
      if (resumeAt === null) autoStart.current = current;
      setEngine('kokoro');
    }
  }, [tts.kind, stage, engine]);

  // ---------------------------------------------------------------- player lifecycle

  useEffect(() => {
    if (!doc || !engine) return;
    if (engine === 'kokoro' && !kokoroClient) return;
    const audio = audioRef.current;
    if (!audio) return;
    const events = {
      onSegment: (i: number) => setCurrent(i),
      onState: (s: PlayerState, m?: string) => {
        setPState(s);
        setPMsg(m ?? '');
      },
    };
    const start = playerRef.current?.current ?? current;
    const complete = () => batchRef.current?.done ?? true;
    const p: Player =
      engine === 'kokoro' && kokoroClient
        ? new KokoroPlayer(kokoroClient, doc.segments, audio, events, { voice, rate, start, complete, store })
        : new SpeechPlayer(doc.segments, effectiveLang === 'hi' ? 'hi-IN' : 'en-US', events, { voiceURI: speechVoice, rate, start, complete });
    playerRef.current = p;
    if (autoStart.current !== null) {
      p.play(autoStart.current);
      autoStart.current = null;
    }
    return () => p.destroy();
  }, [doc, engine, kokoroClient]);

  // While plugged in, make the rest of the document's audio in the background so "Save audio" has little left to do.
  useEffect(() => {
    if (!doc || !docId || engine !== 'kokoro' || !kokoroClient || !charging) return;
    const bg = new BackgroundRenderer(kokoroClient, {
      docId,
      voice,
      segments: () => doc.segments,
      complete: () => batchRef.current?.done ?? true,
      player: () => (playerRef.current instanceof KokoroPlayer ? playerRef.current : null),
      allowed: () => true,
    });
    bg.start();
    return () => bg.stop();
  }, [doc, docId, engine, kokoroClient, voice, charging]);

  useEffect(() => playerRef.current?.setRate(rate), [rate]);
  useEffect(() => {
    if (playerRef.current?.kind === 'kokoro') playerRef.current.setVoice(voice);
  }, [voice]);
  useEffect(() => {
    if (speechVoice && playerRef.current?.kind === 'speech') playerRef.current.setVoice(speechVoice);
  }, [speechVoice]);

  // Pick a sensible device voice for Quick voice / Hindi.
  useEffect(() => {
    if (engine !== 'speech') return;
    void whenVoicesReady().then(() => {
      const list = deviceVoices(effectiveLang === 'hi' ? 'hi' : 'en');
      if (!speechVoice || !list.some((v) => v.voiceURI === speechVoice)) setSpeechVoice(list[0]?.voiceURI ?? null);
    });
  }, [engine, effectiveLang]);

  // ---------------------------------------------------------------- position, media session

  const chapter = doc?.chapters.find((c) => current >= c.first && current <= c.last);

  useEffect(() => {
    if (!doc || !docId || stage !== 'listen') return;
    const now = Date.now();
    if (now - lastSaved.current < 1500 && pstate === 'playing') return;
    lastSaved.current = now;
    void savePosition({
      docId,
      title: docTitle,
      sentenceIndex: current,
      sentenceCount: doc.segments.length,
      sentenceText: doc.segments[current]?.text ?? '',
      voice,
      speed: rate,
    });
  }, [current, pstate, docId]);

  useEffect(() => {
    if (stage !== 'listen') return;
    return bindMediaSession(() => playerRef.current);
  }, [stage]);

  useEffect(() => {
    if (stage === 'listen' && docTitle) updateMediaSession({ title: docTitle, chapter: chapter?.title }, pstate);
  }, [docTitle, chapter?.title, pstate, stage]);

  // ---------------------------------------------------------------- controls

  const playing = pstate === 'playing' || pstate === 'buffering';
  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    setResumeAt(null);
    if (p.state === 'playing' || p.state === 'buffering') p.pause();
    else p.play(p.state === 'ended' ? 0 : undefined);
  }, []);
  const seek = useCallback((i: number) => {
    setResumeAt(null);
    const p = playerRef.current;
    if (p) p.seek(i, true);
    else setCurrent(i);
  }, []);
  const step = (d: number) => {
    const p = playerRef.current;
    if (p) p.seek(p.current + d);
  };

  const onReaderKey = useCallback(
    (e: KeyboardEvent) => {
      const p = playerRef.current;
      if (!p || !doc) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'j') p.seek(Math.min(doc.segments.length - 1, p.current + 1));
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'k') p.seek(Math.max(0, p.current - 1));
      else if (e.key === ' ' || e.key === 'Enter') toggle();
      else return;
      e.preventDefault();
    },
    [doc, toggle],
  );

  // Shortcuts anywhere on the page while listening, except when typing in a field.
  useEffect(() => {
    if (stage !== 'listen') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, button, a, [contenteditable], .reader')) return;
      const p = playerRef.current;
      if (!p || !doc) return;
      if (e.key === ' ' || e.key === 'k') toggle();
      else if (e.key === 'ArrowRight' || e.key === 'l') p.seek(Math.min(doc.segments.length - 1, p.current + 1));
      else if (e.key === 'ArrowLeft' || e.key === 'j') p.seek(Math.max(0, p.current - 1));
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [stage, doc, toggle]);

  void docVersion;
  const total = doc?.segments.length ?? 0;
  const modelNeeded = stage === 'listen' && effectiveLang === 'en' && tts.kind !== 'ready';
  const gpuFailed = tts.kind === 'error' && tts.device === 'webgpu';

  const statusText = useMemo(() => {
    if (pmsg) return pmsg;
    if (pstate === 'buffering') return engine === 'kokoro' ? 'Preparing the next sentence…' : 'Starting…';
    if (pstate === 'ended') return 'Finished.';
    return '';
  }, [pstate, pmsg, engine]);

  // ---------------------------------------------------------------- render

  return (
    <div class="tool">
      {/* One audio element for the whole session: lock-screen controls attach to it. */}
      <audio ref={audioRef} preload="auto" class="visually-hidden" />

      {stage === 'edit' && (
        <>
          <div
            class="composer"
            data-over={over ? 'true' : 'false'}
            onDragOver={(e) => {
              if (!e.dataTransfer?.types.includes('Files')) return;
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={(e) => {
              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(false);
            }}
            onDrop={(e) => {
              if (!e.dataTransfer?.files.length) return;
              e.preventDefault();
              setOver(false);
              void onFile(e.dataTransfer.files[0]);
            }}
          >
          <label for="ra-text" class="visually-hidden">
            Text to read aloud
          </label>
          <textarea
            id="ra-text"
            class="tool__input"
            placeholder="Paste or type text here…"
            value={text}
            onInput={(e) => {
              setText((e.currentTarget as HTMLTextAreaElement).value);
              setInputError('');
            }}
            lang={effectiveLang}
          />
          <div class="composer__foot small muted">
            <span>{words > 0 ? `${words.toLocaleString()} words · about ${listenMinutes} min to listen` : 'Tip: you can drop a file onto this box'}</span>
            <span class="composer__formats">PDF · EPUB · DOCX · TXT · MD</span>
          </div>
          <div class="composer__overlay" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 15V4m0 0L8 8m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" /></svg>
            Drop to open the file
          </div>
          </div>
          {source && (
            <p class="small muted source-note">
              From <strong>{source.title}</strong>. {source.note ? `${source.note} ` : ''}This is the cleaned-up text: fix anything that looks wrong, then press Listen.{' '}
              <button
                type="button"
                class="link-button"
                onClick={() => {
                  setSource(null);
                  setText('');
                }}
              >
                Clear
              </button>
            </p>
          )}
          {handedFrom && !source && (
            <p class="small source-note" role="status">
              Text from <strong>{handedFrom}</strong> is ready. Press Listen to hear it.
            </p>
          )}
          <div class="tool__bar">
            <button type="button" class="btn btn--primary btn--large" disabled={!/\S/.test(text) || busy !== null} onClick={startListening}>
              Listen
            </button>
            <label class="btn btn--large">
              Open a file
              <input
                type="file"
                class="visually-hidden"
                accept={ACCEPTED_FILES}
                onChange={(e) => {
                  const input = e.currentTarget as HTMLInputElement;
                  void onFile(input.files?.[0]);
                  input.value = '';
                }}
              />
            </label>
          </div>
          <div class="options-row">
            <label>
              Language
              <select value={lang} onChange={(e) => setLang((e.currentTarget as HTMLSelectElement).value as Lang)}>
                <option value="auto">Detect ({effectiveLang === 'hi' ? 'Hindi' : 'English'})</option>
                <option value="en">English (natural voices)</option>
                <option value="hi">Hindi (your device's voice)</option>
              </select>
            </label>
          </div>
          {busy && (
            <p class="small" role="status">
              {busy}
            </p>
          )}
          {inputError && (
            <p class="error-text" role="alert">
              {inputError}
            </p>
          )}
        </>
      )}

      {stage === 'listen' && doc && (
        <>
          <div class="listen-head">
            <h2 class="listen-head__title">{docTitle}</h2>
            <button type="button" class="btn btn--small" onClick={stopListening}>
              Edit text
            </button>
          </div>

          {modelNeeded && engine !== 'speech' && (
            <>
              {tts.kind === 'loading' && (
                <p class="tool__notice" role="status">
                  Starting the voice model…
                </p>
              )}
              {gpuFailed && !forceWasm && (
                <div class="tool__notice" role="alert">
                  <p>Your graphics chip couldn't run the voice model. The processor version is slower to start but works on any device.</p>
                  <button type="button" class="btn btn--primary" onClick={() => setForceWasm(true)}>
                    Use the processor version
                  </button>
                </div>
              )}
              {tts.kind === 'error' && (!gpuFailed || forceWasm) && (
                <p class="error-text" role="alert">
                  {tts.message} {tts.hint}
                </p>
              )}
              {tts.kind === 'idle' && (
                <ModelConsent model={kokoro} variant={variant} state={mstate} onStart={startDownload} onCancel={cancelDownload}>
                  <></>
                </ModelConsent>
              )}
              <p class="small">
                <button type="button" class="link-button" onClick={() => {
                  autoStart.current = resumeAt ?? current;
                  setResumeAt(null);
                  setEngine('speech');
                }}>
                  Start now with Quick voice
                </button>{' '}
                <span class="muted">uses your device's built-in voice while the natural voice downloads.</span>
              </p>
            </>
          )}

          {engine === 'speech' && effectiveLang === 'en' && tts.kind === 'ready' && (
            <p class="tool__notice">
              The natural voice is ready.{' '}
              <button type="button" class="link-button" onClick={() => {
                autoStart.current = playing ? playerRef.current?.current ?? current : null;
                setEngine('kokoro');
              }}>
                Switch to it
              </button>
            </p>
          )}

          {resumeAt !== null && engine && (
            <div class="resume" role="status">
              <span>
                You stopped at sentence {resumeAt + 1} of {total}.
              </span>
              <button type="button" class="btn btn--primary btn--small" onClick={() => { setResumeAt(null); playerRef.current?.play(resumeAt); }}>
                Continue
              </button>
              <button
                type="button"
                class="btn btn--small"
                onClick={() => {
                  setResumeAt(null);
                  if (docId) void forgetPosition(docId);
                  playerRef.current?.play(0);
                }}
              >
                Start from the beginning
              </button>
            </div>
          )}

          {panel === 'voice' && engine && (
            <VoicePanel
              engine={effectiveLang === 'hi' ? 'speech' : engine}
              kokoroClient={kokoroClient}
              kokoroAvailable={tts.kind === 'ready'}
              onEngine={(e) => {
                autoStart.current = playing ? playerRef.current?.current ?? current : null;
                setEngine(e);
              }}
              voice={voice}
              onVoice={(v) => {
                setVoice(v);
                void setSetting('ra.voice', v);
              }}
              speechVoice={speechVoice}
              onSpeechVoice={setSpeechVoice}
              lang={effectiveLang === 'hi' ? 'hi' : 'en'}
              hindi={effectiveLang === 'hi'}
              onClose={() => setPanel('none')}
            />
          )}
          {panel === 'export' && docId && prep.done && (
            <ExportPanel
              doc={doc}
              docId={docId}
              title={docTitle}
              voice={voice}
              client={kokoroClient}
              background={charging === null ? 'off' : charging ? 'charging' : 'battery'}
              onClose={() => setPanel('none')}
            />
          )}

          {limitNotice && (
            <p class="small muted" role="status">
              {limitNotice}
            </p>
          )}

          {!prep.done && (
            <p class="small muted prep-status" role="status">
              <progress max={1} value={prep.fraction} aria-label="Preparing the rest of the text" />
              Preparing the rest of the text in the background. You can already listen.
            </p>
          )}

          <Reader doc={doc} version={docVersion} current={current} onPick={seek} onKey={onReaderKey} lang={effectiveLang} />

          <div class="player" role="group" aria-label="Player">
            <div class="player__progress">
              <label class="visually-hidden" for="ra-pos">
                Position
              </label>
              <input
                id="ra-pos"
                type="range"
                min={0}
                max={Math.max(0, total - 1)}
                value={current}
                onChange={(e) => seek(Number((e.currentTarget as HTMLInputElement).value))}
                aria-valuetext={`Sentence ${current + 1} of ${total}`}
              />
              <span class="small player__where">
                {current + 1} / {total}
                {prep.done ? '' : '+'}                {chapter && doc.chapters.length > 1 ? ` · ${chapter.title}` : ''}
              </span>
            </div>
            <div class="player__controls">
              <button type="button" class="icon-btn" onClick={() => step(-1)} disabled={!engine} aria-label="Previous sentence">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5v14M19 5 9 12l10 7V5Z" /></svg>
              </button>
              <button type="button" class="icon-btn icon-btn--main" onClick={toggle} disabled={!engine} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" /></svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15L19.5 12 7 4.5Z" /></svg>
                )}
              </button>
              <button type="button" class="icon-btn" onClick={() => step(1)} disabled={!engine} aria-label="Next sentence">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 5v14M5 5l10 7-10 7V5Z" /></svg>
              </button>
              <label class="player__speed">
                <span class="visually-hidden">Speed</span>
                <select
                  value={String(rate)}
                  onChange={(e) => {
                    const r = Number((e.currentTarget as HTMLSelectElement).value);
                    setRate(r);
                    playerRef.current?.setRate(r);
                    void setSetting('ra.rate', r);
                  }}
                >
                  {SPEEDS.map((s) => (
                    <option value={String(s)} key={s}>
                      {s}×
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" class="btn btn--small" onClick={() => setPanel(panel === 'voice' ? 'none' : 'voice')} disabled={!engine} aria-expanded={panel === 'voice'}>
                Voice
              </button>
              {effectiveLang === 'en' && (
                <button type="button" class="btn btn--small" onClick={() => setPanel(panel === 'export' ? 'none' : 'export')} aria-expanded={panel === 'export'} disabled={!prep.done} title={prep.done ? undefined : 'Available once the text has been prepared'}>
                  Save audio
                </button>
              )}
              {doc.chapters.length > 1 && (
                <label class="player__chapter">
                  <span class="visually-hidden">Chapter</span>
                  <select value={String(chapter?.first ?? 0)} onChange={(e) => seek(Number((e.currentTarget as HTMLSelectElement).value))}>
                    {doc.chapters.map((c) => (
                      <option value={String(c.first)} key={c.first}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div class="player__foot">
              <p class="small player__status" role="status" aria-live="polite">
                {statusText}
              </p>
              <p class="small muted player__keys" aria-hidden="true">
                <kbd>Space</kbd> play/pause · <kbd>←</kbd> <kbd>→</kbd> sentence
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
