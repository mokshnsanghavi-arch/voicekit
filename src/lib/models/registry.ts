/**
 * Every model the site can download, with exact file sizes.
 *
 * Sizes are the byte counts the Hugging Face API reports for each file
 * (https://huggingface.co/api/models/<repo>/tree/main[/onnx]), read on
 * 2026-12-10. `npm run verify:models` re-reads them and fails on any drift.
 *
 * To add a model: add an entry here, run `npm run verify:models`, and (if it
 * downloads from a new host) add the host to src/config/csp.ts.
 */

export type Device = 'webgpu' | 'wasm';
export type Task = 'text-to-speech' | 'automatic-speech-recognition' | 'voice-activity-detection';
/** Only the tiny model is offered: bigger ones can exhaust memory and take a laptop down. */
export type TierId = 'fast';
export type VariantId = 'wasm' | 'webgpu' | 'webgpu-f16';
export type CacheName = 'transformers-cache' | 'kokoro-voices';

/** Cache Storage names used by the libraries; the model manager writes into them directly. */
export const CACHE_NAMES: readonly CacheName[] = ['transformers-cache', 'kokoro-voices'];

export interface ModelFile {
  /** Path inside the repo, e.g. "onnx/encoder_model_quantized.onnx". */
  path: string;
  bytes: number;
  /** Which Cache Storage bucket the library looks in. */
  cache: CacheName;
}

export interface ModelVariant {
  id: VariantId;
  device: Device;
  /** Passed straight to transformers.js / kokoro-js as `dtype`. */
  dtype: string | Record<string, string>;
  /** Only offered when the WebGPU adapter supports shader-f16. */
  requiresShaderF16?: boolean;
  files: ModelFile[];
}

export interface License {
  /** SPDX id. */
  id: string;
  url: string;
  note?: string;
}

export interface ModelEntry {
  id: string;
  repo: string;
  name: string;
  task: Task;
  tier?: TierId;
  /** What it is good for, in one line, shown on the consent card. */
  summary: string;
  license: License;
  /** ISO 639-1 codes, or ['multilingual'] for Whisper's ~99 languages. */
  languages: string[];
  variants: ModelVariant[];
}

const HF = 'https://huggingface.co';
export const resolveUrl = (repo: string, path: string): string => `${HF}/${repo}/resolve/main/${path}`;

const tf = (path: string, bytes: number): ModelFile => ({ path, bytes, cache: 'transformers-cache' });
const voice = (path: string, bytes: number): ModelFile => ({ path, bytes, cache: 'kokoro-voices' });

// ---------------------------------------------------------------- Whisper
// transformers.js loads these five config files for the ASR pipeline, plus
// encoder_model<suffix>.onnx and decoder_model_merged<suffix>.onnx.
// dtype suffixes (transformers.js 3.8.1, src/utils/dtypes.js):
//   fp32 -> "", fp16 -> "_fp16", q8 -> "_quantized", q4 -> "_q4", q4f16 -> "_q4f16"
// Only the tiny model, on the CPU with 8-bit weights, is offered. Larger Whisper
// models and the WebGPU variants were removed on purpose: they use hundreds of MB
// of GPU/CPU memory and could crash a laptop.

const WHISPER_LICENSE: License = {
  id: 'Apache-2.0',
  url: 'https://huggingface.co/openai/whisper-tiny',
  note: 'Weights are Apache-2.0 on the openai/whisper-* model cards; OpenAI\'s original code release is MIT. The onnx-community conversions carry no separate license tag.',
};

function whisperConfigs(sizes: { config: number; generation: number; tokenizerConfig: number }): ModelFile[] {
  return [
    tf('config.json', sizes.config),
    tf('generation_config.json', sizes.generation),
    tf('preprocessor_config.json', 339),
    tf('tokenizer.json', 2_480_466),
    tf('tokenizer_config.json', sizes.tokenizerConfig),
  ];
}

interface WhisperOnnxSizes {
  encoder: number;
  decoder_merged_quantized: number;
}

/**
 * CPU only, no GPU involved. The encoder runs at full precision: Whisper's 8-bit
 * encoder turns clear speech into invented sentences (measured on the live site:
 * an 18 s clip came back as one made-up line with q8, correct with fp32, and fp32
 * was faster too). The decoder stays 8-bit, which keeps the download small and
 * barely changes the text.
 */
function whisperVariants(configs: ModelFile[], s: WhisperOnnxSizes): ModelVariant[] {
  return [
    {
      id: 'wasm',
      device: 'wasm',
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
      files: [...configs, tf('onnx/encoder_model.onnx', s.encoder), tf('onnx/decoder_model_merged_quantized.onnx', s.decoder_merged_quantized)],
    },
  ];
}

const whisperTiny: ModelEntry = {
  id: 'whisper-tiny',
  repo: 'onnx-community/whisper-tiny_timestamped',
  name: 'Whisper Tiny',
  task: 'automatic-speech-recognition',
  tier: 'fast',
  summary: 'Smallest and quickest. Good for clear English speech.',
  license: WHISPER_LICENSE,
  languages: ['multilingual'],
  variants: whisperVariants(whisperConfigs({ config: 2243, generation: 3772, tokenizerConfig: 282_683 }), {
    encoder: 32_894_434,
    decoder_merged_quantized: 30_730_264,
  }),
};

// ---------------------------------------------------------------- Kokoro
// kokoro-js 1.2.1 README: dtype options fp32/fp16/q8/q4/q4f16; "If using
// webgpu, we recommend using dtype=fp32". Its own example uses q8 on wasm.
// Voices are fetched separately (522,240 bytes each) into the "kokoro-voices"
// cache; the default voice is included in the download size.

export const KOKORO_DEFAULT_VOICE = 'af_heart';
export const KOKORO_VOICE_BYTES = 522_240;

const kokoroConfigs: ModelFile[] = [tf('config.json', 44), tf('tokenizer.json', 3497), tf('tokenizer_config.json', 113)];
const kokoroVoice = voice(`voices/${KOKORO_DEFAULT_VOICE}.bin`, KOKORO_VOICE_BYTES);

const kokoro: ModelEntry = {
  id: 'kokoro-82m',
  repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
  name: 'Kokoro 82M',
  task: 'text-to-speech',
  summary: 'Natural-sounding English voices (American and British).',
  license: { id: 'Apache-2.0', url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX' },
  languages: ['en'],
  variants: [
    {
      id: 'wasm',
      device: 'wasm',
      dtype: 'q8',
      files: [...kokoroConfigs, tf('onnx/model_quantized.onnx', 92_361_116), kokoroVoice],
    },
  ],
};

// ---------------------------------------------------------------- Silero VAD
const sileroVad: ModelEntry = {
  id: 'silero-vad',
  repo: 'onnx-community/silero-vad',
  name: 'Silero VAD',
  task: 'voice-activity-detection',
  summary: 'Finds the parts of a recording that contain speech, so silence is skipped.',
  license: { id: 'MIT', url: 'https://huggingface.co/onnx-community/silero-vad' },
  languages: ['multilingual'],
  variants: [{ id: 'wasm', device: 'wasm', dtype: 'fp32', files: [tf('onnx/model.onnx', 2_243_022)] }],
};

export const MODELS: readonly ModelEntry[] = [kokoro, whisperTiny, sileroVad];

export const TIERS: Record<TierId, { label: string; modelId: string }> = {
  fast: { label: 'Tiny', modelId: whisperTiny.id },
};

export function getModel(id: string): ModelEntry {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`Unknown model: ${id}`);
  return m;
}

export function getVariant(model: ModelEntry, id: VariantId): ModelVariant {
  const v = model.variants.find((x) => x.id === id);
  if (!v) throw new Error(`${model.id} has no ${id} variant`);
  return v;
}

export function variantBytes(v: ModelVariant): number {
  return v.files.reduce((sum, f) => sum + f.bytes, 0);
}

/** "92.4 MB" — decimal megabytes, matching what Hugging Face and most OSes show. */
export function formatBytes(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}
