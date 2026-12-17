import { useEffect, useState } from 'preact/hooks';
import { stripLinks } from '../lib/text/links.ts';
import { clampText, messages } from '../lib/guard/limits.ts';
import { ACCEPTED_FILES, readFile, UnsupportedFileError } from '../lib/readers/index.ts';
import { countWords, summarise, summaryAsText, type Summary, type SummaryLength } from '../lib/summarise/extractive.ts';
import { TextComposer } from './TextComposer.tsx';
import './islands.css';
import './summarise.css';

const LENGTHS: { id: SummaryLength; label: string; hint: string }[] = [
  { id: 'short', label: 'Short', hint: 'A few key sentences' },
  { id: 'medium', label: 'Medium', hint: 'The main points' },
  { id: 'long', label: 'Long', hint: 'More detail' },
];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function SummariseApp() {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [length, setLength] = useState<SummaryLength>('medium');
  const [bullets, setBullets] = useState(true);
  const [result, setResult] = useState<Summary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  const words = countWords(stripLinks(text));

  function run(forLength: SummaryLength = length) {
    setError('');
    setNotice('');
    if (!/\S/.test(text)) {
      setResult(null);
      return setError('There is nothing to summarise yet. Paste some text or open a file.');
    }
    const clamped = clampText(text);
    if (clamped.truncated) setNotice(messages.textCap(clamped.omitted).replace('being read', 'being summarised'));
    const s = summarise(clamped.text, forLength);
    if (s.totalSentences < 3) {
      setResult(null);
      return setError('That is too short to summarise. Add a few more sentences.');
    }
    setResult(s);
  }

  // Text handed over from the Transcribe tab ("Summarise this transcript").
  const [handoff, setHandoff] = useState(false);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('vk.handoff');
      if (!raw) return;
      sessionStorage.removeItem('vk.handoff');
      const h = JSON.parse(raw) as { text?: string; title?: string };
      if (typeof h.text === 'string' && h.text.trim()) {
        setText(h.text);
        setTitle(typeof h.title === 'string' ? h.title : '');
        setHandoff(true);
      }
    } catch {
      /* nothing handed over */
    }
  }, []);
  useEffect(() => {
    if (handoff && text) {
      setHandoff(false);
      run();
    }
  }, [handoff, text]);

  // Changing the length re-summarises straight away once there is a result.
  useEffect(() => {
    if (result) run(length);
  }, [length]);

  async function onFile(file: File) {
    setError('');
    setBusy(`Opening ${file.name}…`);
    try {
      const loaded = await readFile(file, (m) => setBusy(m));
      setText(loaded.text);
      setTitle(loaded.title);
      setResult(null);
    } catch (err) {
      setError(
        err instanceof UnsupportedFileError
          ? err.message
          : `${file.name} couldn't be read. It may be damaged or protected. If it's a PDF or e-book with DRM, it can't be opened here.`,
      );
    } finally {
      setBusy(null);
    }
  }

  const output = result ? summaryAsText(result, bullets) : '';
  async function copy() {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard blocked: the text is still selectable on the page */
    }
  }

  return (
    <div class="tool">
      <TextComposer
        id="su-text"
        label="Text to summarise"
        value={text}
        placeholder="Paste an article, notes or a transcript here…"
        status={words > 0 ? `${words.toLocaleString()} words` : 'Tip: you can drop a file onto this box'}
        formats="PDF · EPUB · DOCX · TXT · MD"
        onInput={(v) => {
          setText(v);
          setError('');
        }}
        onFile={(f) => void onFile(f)}
      />
      {title && (
        <p class="small muted source-note">
          From <strong>{title}</strong>.{' '}
          <button
            type="button"
            class="link-button"
            onClick={() => {
              setTitle('');
              setText('');
              setResult(null);
            }}
          >
            Clear
          </button>
        </p>
      )}

      <div class="tool__bar">
        <button type="button" class="btn btn--primary btn--large" disabled={!/\S/.test(text) || busy !== null} onClick={() => run()}>
          Summarise
        </button>
        <label class="btn btn--large">
          Open a file
          <input
            type="file"
            class="visually-hidden"
            accept={ACCEPTED_FILES}
            onChange={(e) => {
              const input = e.currentTarget as HTMLInputElement;
              const f = input.files?.[0];
              if (f) void onFile(f);
              input.value = '';
            }}
          />
        </label>
      </div>

      <fieldset class="fieldset">
        <legend>Length</legend>
        <div class="tiers">
          {LENGTHS.map((l) => (
            <label class="tier" key={l.id}>
              <input type="radio" name="su-length" value={l.id} checked={length === l.id} onChange={() => setLength(l.id)} />
              <span>
                <span class="tier__name">{l.label}</span>
                <span class="tier__meta">{l.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div aria-live="polite" class="status">
        {busy && <p class="small">{busy}</p>}
        {error && (
          <p class="tool__error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p class="tool__notice" role="status">
            {notice}
          </p>
        )}
      </div>

      {result && (
        <section class="summary card" aria-label="Summary">
          <div class="summary__bar">
            <p class="summary__stats small">
              <strong>{result.wordsOut.toLocaleString()}</strong> words from {result.wordsIn.toLocaleString()} ({Math.max(1, Math.round((result.wordsOut / Math.max(1, result.wordsIn)) * 100))}%) · {result.sentences.length} of{' '}
              {result.totalSentences} sentences
            </p>
            <div class="summary__actions">
              <label class="check">
                <input type="checkbox" checked={bullets} onChange={(e) => setBullets((e.currentTarget as HTMLInputElement).checked)} />
                Bullet points
              </label>
              <button type="button" class="btn btn--small" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button type="button" class="btn btn--small" onClick={() => download(`${title || 'summary'} - summary.txt`, output)}>
                TXT
              </button>
            </div>
          </div>

          {result.keywords.length > 0 && (
            <ul class="keychips summary__keys" role="list" aria-label="Key terms">
              {result.keywords.map((k) => (
                <li key={k}>{k}</li>
              ))}
            </ul>
          )}

          {bullets ? (
            <ul class="summary__list" lang={result.lang}>
              {result.sentences.map((s) => (
                <li key={s.index}>{s.text}</li>
              ))}
            </ul>
          ) : (
            <p class="summary__para" lang={result.lang}>
              {result.sentences.map((s) => s.text).join(' ')}
            </p>
          )}
          <p class="small muted summary__note">These are the most important sentences from your text, in their original wording and order. Nothing is rewritten, so nothing is made up.</p>
        </section>
      )}
    </div>
  );
}
