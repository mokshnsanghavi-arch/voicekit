import { useEffect, useRef, useState } from 'preact/hooks';
import { VOICES_BY_QUALITY } from '../../config/kokoro-voices.ts';
import type { TtsSpec } from '../../lib/tts/spec.ts';
import { deviceVoices, whenVoicesReady } from '../../lib/tts/speech-player.ts';
import { setPreservesPitch } from '../../lib/tts/player.ts';
import { silence, toInt16, wavBlob } from '../../lib/tts/wav.ts';
import type { WorkerClient } from '../../lib/workers/client.ts';

interface Props {
  engine: 'kokoro' | 'speech';
  /** Kokoro can be chosen only once its model is loaded. */
  kokoroClient: WorkerClient<TtsSpec> | null;
  kokoroAvailable: boolean;
  onEngine: (e: 'kokoro' | 'speech') => void;
  voice: string;
  onVoice: (id: string) => void;
  speechVoice: string | null;
  onSpeechVoice: (uri: string) => void;
  /** BCP-47 language for the device's voices. */
  lang: string;
  hindi: boolean;
  onClose: () => void;
}

const PREVIEW = (name: string) => `Hello, I'm ${name}. I'll read your text aloud, right here on your device.`;

export function VoicePanel(p: Props) {
  const [devVoices, setDevVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    void whenVoicesReady().then(() => setDevVoices(deviceVoices(p.lang)));
    return () => {
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    };
  }, [p.lang]);

  async function previewKokoro(id: string, name: string) {
    if (!p.kokoroClient) return;
    setPreviewing(id);
    setError('');
    try {
      const { pcm } = await p.kokoroClient.run({ text: PREVIEW(name), voice: id, speed: 1 }).promise;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = URL.createObjectURL(wavBlob([toInt16(pcm), silence(100)]));
      audioRef.current ??= new Audio();
      setPreservesPitch(audioRef.current);
      audioRef.current.src = urlRef.current;
      await audioRef.current.play();
    } catch {
      setError("The preview couldn't be made. Check your connection: each voice downloads once (about 0.5 MB) the first time you use it.");
    } finally {
      setPreviewing(null);
    }
  }

  function previewDevice(v: SpeechSynthesisVoice) {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(p.hindi ? 'नमस्ते, मैं आपका पाठ पढ़कर सुनाऊँगा।' : PREVIEW(v.name.split(/[ (]/)[0] ?? 'your device'));
    u.voice = v;
    u.lang = v.lang;
    speechSynthesis.speak(u);
  }

  return (
    <section class="panel card" aria-labelledby="voice-h">
      <div class="panel__head">
        <h2 id="voice-h" class="panel__title">
          Voice
        </h2>
        <button type="button" class="btn btn--small" onClick={p.onClose}>
          Done
        </button>
      </div>

      {!p.hindi && (
        <fieldset class="fieldset">
          <legend class="visually-hidden">Voice type</legend>
          <div class="segmented">
            <label class="segmented__opt">
              <input type="radio" name="engine" checked={p.engine === 'kokoro'} disabled={!p.kokoroAvailable} onChange={() => p.onEngine('kokoro')} />
              <span>Natural voices</span>
            </label>
            <label class="segmented__opt">
              <input type="radio" name="engine" checked={p.engine === 'speech'} onChange={() => p.onEngine('speech')} />
              <span>Quick voice (this device)</span>
            </label>
          </div>
          {!p.kokoroAvailable && <p class="small muted">Natural voices need the Kokoro model, which you can download above.</p>}
        </fieldset>
      )}

      {p.engine === 'kokoro' && !p.hindi && (
        <div class="voice-groups">
          {(['American', 'British'] as const).map((accent) => (
            <fieldset class="fieldset" key={accent}>
              <legend>{accent} English</legend>
              <ul class="voice-list" role="list">
                {VOICES_BY_QUALITY.filter((v) => v.accent === accent).map((v) => (
                  <li key={v.id} class="voice-row">
                    <label class="voice-row__label">
                      <input type="radio" name="kokoro-voice" checked={p.voice === v.id} onChange={() => p.onVoice(v.id)} />
                      <span>
                        {v.name} <span class="small muted">· {v.gender.toLowerCase()} · grade {v.grade}</span>
                      </span>
                    </label>
                    <button
                      type="button"
                      class="btn btn--small"
                      disabled={!p.kokoroClient || previewing !== null}
                      onClick={() => previewKokoro(v.id, v.name)}
                      aria-label={`Preview ${v.name}`}
                    >
                      {previewing === v.id ? 'Making…' : 'Preview'}
                    </button>
                  </li>
                ))}
              </ul>
            </fieldset>
          ))}
        </div>
      )}

      {(p.engine === 'speech' || p.hindi) && (
        <div>
          {devVoices.length === 0 ? (
            <p class="small">
              {p.hindi
                ? "This device doesn't have a Hindi voice. You can add one in your phone or computer's text-to-speech settings (on Android: Settings → Accessibility → Text-to-speech; on iPhone: Settings → Accessibility → Spoken Content → Voices)."
                : "This browser doesn't list any voices of its own."}
            </p>
          ) : (
            <ul class="voice-list" role="list">
              {devVoices.map((v) => (
                <li key={v.voiceURI} class="voice-row">
                  <label class="voice-row__label">
                    <input type="radio" name="device-voice" checked={(p.speechVoice ?? devVoices[0]?.voiceURI) === v.voiceURI} onChange={() => p.onSpeechVoice(v.voiceURI)} />
                    <span>
                      {v.name} <span class="small muted">· {v.lang}</span>
                    </span>
                  </label>
                  <button type="button" class="btn btn--small" onClick={() => previewDevice(v)} aria-label={`Preview ${v.name}`}>
                    Preview
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <p class="small" role="status" aria-live="polite">
        {error}
      </p>
    </section>
  );
}
