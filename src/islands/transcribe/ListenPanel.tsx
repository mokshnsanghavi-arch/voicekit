import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { KOKORO_DEFAULT_VOICE, getModel } from '../../lib/models/registry.ts';
import { memoryLimitMB, messages } from '../../lib/guard/limits.ts';
import { startMemoryWatchdog } from '../../lib/guard/memory.ts';
import { getSetting, setSetting } from '../../lib/storage/db.ts';
import { detectScript } from '../../lib/text/normalize.ts';
import { buildDocument } from '../../lib/text/segment.ts';
import type { Segment } from '../../lib/stt/spec.ts';
import { pastedSource } from '../../lib/readers/index.ts';
import { loadSentence, pruneOldAudio, recordGenTime, storeSentence } from '../../lib/tts/audio-cache.ts';
import { BackgroundRenderer, watchCharging } from '../../lib/tts/background.ts';
import { bindMediaSession, updateMediaSession } from '../../lib/tts/media-session.ts';
import { KokoroPlayer, type Player, type PlayerState, type SentenceStore } from '../../lib/tts/player.ts';
import { docIdFor } from '../../lib/tts/positions.ts';
import { deviceVoices, SpeechPlayer, whenVoicesReady } from '../../lib/tts/speech-player.ts';
import { silentWavUrl } from '../../lib/tts/wav.ts';
import { ModelConsent } from '../ModelConsent.tsx';
import { ExportPanel } from '../read-aloud/ExportPanel.tsx';
import { Reader } from '../read-aloud/Reader.tsx';
import { VoicePanel } from '../read-aloud/VoicePanel.tsx';
import { useTtsWorker } from '../read-aloud/useTtsWorker.ts';
import { useDevice, useModel } from '../useModel.ts';
import '../islands.css';
import '../read-aloud/read-aloud.css';

const kokoro = getModel('kokoro-82m');
const SPEEDS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

interface Props {
  segments: readonly Segment[];
  /** The language chosen for transcribing ('auto' or a language code). */
  language: string;
  /** The transcript was translated into English. */
  translate: boolean;
  /** Called when the panel opens, so the page can free the transcription model's memory first. */
  onOpen: () => void;
}

/**
 * Listen to the transcript with the same voices as Read Aloud: natural voices
 * (Kokoro, English) with previews, or the voices built into this device.
 */
export function ListenPanel({ segments, language, translate, onOpen }: Props) {
  const device = useDevice();
  const [open, setOpen] = useState(false);
  const [engine, setEngine] = useState<'kokoro' | 'speech' | null>(null);
  const [voice, setVoice] = useState(KOKORO_DEFAULT_VOICE);
  const [speechVoice, setSpeechVoice] = useState<string | null>(null);
  const [rate, setRate] = useState(1);
  const [showVoices, setShowVoices] = useState(false);
  const [current, setCurrent] = useState(0);
  const [pstate, setPState] = useState<PlayerState>('idle');
  const [pmsg, setPMsg] = useState('');
  const [error, setError] = useState('');
  const [docId, setDocId] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [charging, setCharging] = useState<boolean | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);
  const playerRef = useRef<Player | null>(null);
  const autoStart = useRef<number | null>(null);

  // What will be read, and in which language.
  const text = useMemo(() => segments.map((s) => s.text).join(' '), [segments]);
  const script = useMemo(() => detectScript(text), [text]);
  const docLang: 'en' | 'hi' = script === 'devanagari' ? 'hi' : 'en';
  const english = script === 'latin';
  const speechLang = docLang === 'hi' ? 'hi-IN' : english ? 'en-US' : language !== 'auto' && !translate ? language : 'en-US';
  const doc = useMemo(() => buildDocument(text, docLang, 'Transcript'), [text, docLang]);
  const docIdRef = useRef<string | null>(null);
  docIdRef.current = docId;
  /** Sentences made while listening are kept, so "Save audio" only has the rest to make. */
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

  // ---------------------------------------------------------------- natural voice model
  const [wantModel, setWantModel] = useState(false);
  const { variant, state: mstate, start: startDownload, cancel: cancelDownload } = useModel(wantModel && english ? kokoro : null, device);
  const [ttsWanted, setTtsWanted] = useState(false);
  const tts = useTtsWorker(kokoro, ttsWanted && mstate.kind === 'ready' ? variant : null);
  const kokoroClient = tts.kind === 'ready' ? tts.client : null;

  useEffect(() => {
    void getSetting<number>('ra.rate').then((r) => r && setRate(r));
    void getSetting<string>('ra.voice').then((v) => v && setVoice(v));
    void pruneOldAudio();
    return watchCharging(setCharging);
  }, []);

  // A stable id for this text, so its audio can be reused and saved.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void pastedSource(text).then((k) => docIdFor(k)).then((id) => alive && setDocId(id));
    return () => {
      alive = false;
    };
  }, [open, text]);

  function openPanel() {
    onOpen();
    // Unlock audio inside the tap: iPhones only allow sound that starts from a user action.
    const audio = audioRef.current;
    if (audio && english) {
      audio.src = silentWavUrl();
      void audio.play().catch(() => {});
    }
    setError('');
    setOpen(true);
    setCurrent(0);
    autoStart.current = 0;
    if (english) {
      setWantModel(true);
      setTtsWanted(true);
      setEngine(null);
    } else {
      setEngine('speech');
    }
  }

  function closePanel() {
    playerRef.current?.destroy();
    playerRef.current = null;
    setOpen(false);
    setShowVoices(false);
    setShowExport(false);
    setEngine(null);
    setPState('idle');
    setTtsWanted(false);
  }

  // The natural voice finished loading: switch to it and start.
  useEffect(() => {
    if (open && engine === null && tts.kind === 'ready' && english) setEngine('kokoro');
  }, [tts.kind, open, engine]);

  // Pick a device voice for Quick voice / Hindi / other languages.
  useEffect(() => {
    if (engine !== 'speech') return;
    void whenVoicesReady().then(() => {
      const list = deviceVoices(speechLang);
      if (!speechVoice || !list.some((v) => v.voiceURI === speechVoice)) setSpeechVoice(list[0]?.voiceURI ?? null);
    });
  }, [engine, speechLang]);

  // Stop everything if this tab uses too much memory while listening.
  useEffect(() => {
    if (!open) return;
    const limitMB = memoryLimitMB(device?.deviceMemoryGB ?? null);
    return startMemoryWatchdog({
      limitMB,
      onExceed: (usedMB) => {
        closePanel();
        setError(`${messages.memory(usedMB, limitMB)} ${messages.memoryHint}`);
      },
    });
  }, [open]);

  // ---------------------------------------------------------------- player
  useEffect(() => {
    if (!open || !engine || doc.segments.length === 0) return;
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
    const start = Math.min(playerRef.current?.current ?? current, doc.segments.length - 1);
    const p: Player =
      engine === 'kokoro' && kokoroClient
        ? new KokoroPlayer(kokoroClient, doc.segments, audio, events, { voice, rate, start, store })
        : new SpeechPlayer(doc.segments, speechLang, events, { voiceURI: speechVoice, rate, start });
    playerRef.current = p;
    if (autoStart.current !== null) {
      p.play(autoStart.current);
      autoStart.current = null;
    }
    return () => p.destroy();
  }, [open, doc, engine, kokoroClient]);

  // While plugged in, make the rest of the audio in the background so "Save audio" has little left to do.
  useEffect(() => {
    if (!open || !docId || engine !== 'kokoro' || !kokoroClient || !charging) return;
    const bg = new BackgroundRenderer(kokoroClient, {
      docId,
      voice,
      segments: () => doc.segments,
      complete: () => true,
      player: () => (playerRef.current instanceof KokoroPlayer ? playerRef.current : null),
      allowed: () => true,
    });
    bg.start();
    return () => bg.stop();
  }, [open, doc, docId, engine, kokoroClient, voice, charging]);

  // Lock-screen / headset controls.
  useEffect(() => {
    if (!open) return;
    return bindMediaSession(() => playerRef.current);
  }, [open]);
  useEffect(() => {
    if (open) updateMediaSession({ title: 'Transcript' }, pstate);
  }, [open, pstate]);

  useEffect(() => playerRef.current?.setRate(rate), [rate]);
  useEffect(() => {
    if (playerRef.current?.kind === 'kokoro') playerRef.current.setVoice(voice);
  }, [voice]);
  useEffect(() => {
    if (speechVoice && playerRef.current?.kind === 'speech') playerRef.current.setVoice(speechVoice);
  }, [speechVoice]);

  // Stop when the page goes away.
  useEffect(() => () => playerRef.current?.destroy(), []);

  const playing = pstate === 'playing' || pstate === 'buffering';
  const total = doc.segments.length;
  const toggle = () => {
    const p = playerRef.current;
    if (!p) return;
    if (p.state === 'playing' || p.state === 'buffering') p.pause();
    else p.play(p.state === 'ended' ? 0 : undefined);
  };
  const step = (d: number) => {
    const p = playerRef.current;
    if (p) p.seek(Math.max(0, Math.min(total - 1, p.current + d)));
  };
  const seek = useCallback((i: number) => {
    const p = playerRef.current;
    if (p) p.seek(i, true);
    else setCurrent(i);
  }, []);
  const onReaderKey = useCallback(
    (e: KeyboardEvent) => {
      const p = playerRef.current;
      if (!p) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'j') p.seek(Math.min(doc.segments.length - 1, p.current + 1));
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'k') p.seek(Math.max(0, p.current - 1));
      else if (e.key === ' ' || e.key === 'Enter') toggle();
      else return;
      e.preventDefault();
    },
    [doc],
  );
  const status = pmsg || (pstate === 'buffering' ? (engine === 'kokoro' ? 'Preparing the next sentence…' : 'Starting…') : pstate === 'ended' ? 'Finished.' : '');
  const modelNeeded = open && english && tts.kind !== 'ready' && engine !== 'speech';

  return (
    <div class="listen">
      <audio ref={audioRef} preload="auto" class="visually-hidden" />
      {!open ? (
        <div class="listen__start">
          <button type="button" class="btn btn--small" onClick={openPanel} disabled={total === 0}>
            Read it aloud in a voice
          </button>
          <span class="small muted">The original recording plays above. This reads the written text in a natural voice instead.</span>
        </div>
      ) : (
        <div class="listen__panel card">
          <div class="panel__head">
            <h3 class="panel__title">Read the transcript aloud</h3>
            <button type="button" class="btn btn--small" onClick={closePanel}>
              Close
            </button>
          </div>

          {modelNeeded && (
            <>
              {tts.kind === 'loading' && (
                <p class="tool__notice" role="status">
                  Starting the voice model…
                </p>
              )}
              {tts.kind === 'error' && (
                <p class="error-text" role="alert">
                  {tts.message} {tts.hint}
                </p>
              )}
              {tts.kind === 'idle' && (
                <ModelConsent model={kokoro} variant={variant} state={mstate} onStart={startDownload} onCancel={cancelDownload}>
                  <></>
                </ModelConsent>
              )}
              <p class="small muted">The transcript is read in the natural voice. You can switch to your device's voice later, from the Voice button.</p>
            </>
          )}

          {!english && docLang !== 'hi' && (
            <p class="small muted">Natural voices are English only. This transcript is read with a voice from your device, if it has one for this language.</p>
          )}

          {showVoices && engine && (
            <VoicePanel
              engine={english ? engine : 'speech'}
              kokoroClient={kokoroClient}
              kokoroAvailable={english && tts.kind === 'ready'}
              onEngine={(e) => {
                autoStart.current = playing ? (playerRef.current?.current ?? current) : null;
                setEngine(e);
              }}
              voice={voice}
              onVoice={(v) => {
                setVoice(v);
                void setSetting('ra.voice', v);
              }}
              speechVoice={speechVoice}
              onSpeechVoice={setSpeechVoice}
              lang={speechLang.split('-')[0] ?? 'en'}
              hindi={docLang === 'hi'}
              onClose={() => setShowVoices(false)}
            />
          )}

          {showExport && docId && english && (
            <ExportPanel
              doc={doc}
              docId={docId}
              title="Transcript"
              voice={voice}
              client={kokoroClient}
              background={charging === null ? 'off' : charging ? 'charging' : 'battery'}
              onClose={() => setShowExport(false)}
            />
          )}

          <Reader doc={doc} version={0} current={current} onPick={seek} onKey={onReaderKey} lang={docLang} />

          <div class="player__progress">
            <label class="visually-hidden" for="tr-pos">
              Position
            </label>
            <input
              id="tr-pos"
              type="range"
              min={0}
              max={Math.max(0, total - 1)}
              value={current}
              onChange={(e) => seek(Number((e.currentTarget as HTMLInputElement).value))}
              aria-valuetext={`Sentence ${current + 1} of ${total}`}
            />
            <span class="small player__where">
              {Math.min(current + 1, Math.max(total, 1))} / {total}
            </span>
          </div>

          <div class="player__controls" role="group" aria-label="Transcript player">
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
            <button type="button" class="btn btn--small" onClick={() => setShowVoices((v) => !v)} disabled={!engine} aria-expanded={showVoices}>
              Voice
            </button>
            {english && (
              <button type="button" class="btn btn--small" onClick={() => setShowExport((v) => !v)} aria-expanded={showExport}>
                Save audio
              </button>
            )}
          </div>
          <p class="small" role="status" aria-live="polite">
            {status}
          </p>
        </div>
      )}
      {error && (
        <p class="error-text" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
