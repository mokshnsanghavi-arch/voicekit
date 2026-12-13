import { useState } from 'preact/hooks';
import './composer.css';

interface Props {
  id: string;
  /** Read by screen readers; the box has no visible label. */
  label: string;
  value: string;
  placeholder: string;
  lang?: string | undefined;
  /** Left side of the footer, e.g. a word count. */
  status: string;
  /** Right side of the footer. */
  formats: string;
  disabled?: boolean | undefined;
  onInput: (value: string) => void;
  onFile: (file: File) => void;
}

/** A text box that also takes a dropped file. Styles live in composer.css. */
export function TextComposer({ id, label, value, placeholder, lang, status, formats, disabled, onInput, onFile }: Props) {
  const [over, setOver] = useState(false);
  return (
    <div
      class="composer"
      data-over={over ? 'true' : 'false'}
      onDragOver={(e) => {
        if (disabled || !e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (disabled || !e.dataTransfer?.files.length) return;
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f) onFile(f);
      }}
    >
      <label for={id} class="visually-hidden">
        {label}
      </label>
      <textarea
        id={id}
        class="tool__input"
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        lang={lang}
        onInput={(e) => onInput((e.currentTarget as HTMLTextAreaElement).value)}
      />
      <div class="composer__foot small muted">
        <span>{status}</span>
        <span class="composer__formats">{formats}</span>
      </div>
      <div class="composer__overlay" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="M12 15V4m0 0L8 8m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
        </svg>
        Drop to open the file
      </div>
    </div>
  );
}
