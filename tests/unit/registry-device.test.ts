import { describe, expect, it } from 'vitest';
import { chooseTranscribeTier, chooseVariant, detectPlatform, type DeviceInfo } from '../../src/lib/models/device.ts';
import { formatBytes, getModel, MODELS, TIERS, variantBytes } from '../../src/lib/models/registry.ts';

const base: DeviceInfo = {
  platform: 'desktop',
  webgpu: false,
  shaderF16: false,
  deviceMemoryGB: null,
  cores: 8,
  crossOriginIsolated: true,
  gpuDescription: null,
};

describe('registry', () => {
  it('has unique ids, a license, and positive sizes for every file', () => {
    const ids = MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of MODELS) {
      expect(m.license.id).toMatch(/^(MIT|Apache-2\.0)$/);
      expect(m.variants.length).toBeGreaterThan(0);
      for (const v of m.variants) {
        const paths = v.files.map((f) => f.path);
        expect(new Set(paths).size).toBe(paths.length);
        for (const f of v.files) expect(f.bytes).toBeGreaterThan(0);
      }
    }
  });

  it('includes the ONNX file named by each dtype (transformers.js suffix rules)', () => {
    const suffix: Record<string, string> = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', q4f16: '_q4f16' };
    for (const m of MODELS.filter((x) => x.task === 'automatic-speech-recognition')) {
      for (const v of m.variants) {
        const d = v.dtype as Record<string, string>;
        for (const [part, dtype] of Object.entries(d)) {
          expect(v.files.map((f) => f.path)).toContain(`onnx/${part}${suffix[dtype]}.onnx`);
        }
      }
    }
  });

  it('offers only the tiny Whisper model', () => {
    expect(Object.keys(TIERS)).toEqual(['fast']);
    expect(TIERS.fast.modelId).toBe('whisper-tiny');
    expect(MODELS.map((m) => m.id).sort()).toEqual(['kokoro-82m', 'silero-vad', 'whisper-tiny']);
  });

  it('never offers a GPU variant or a download over 100 MB', () => {
    for (const m of MODELS) {
      for (const v of m.variants) {
        expect(v.device).toBe('wasm');
        expect(variantBytes(v)).toBeLessThan(100_000_000);
      }
    }
  });

  it('formats sizes in decimal units', () => {
    expect(formatBytes(522_240)).toBe('522 KB');
    expect(formatBytes(2_243_022)).toBe('2.2 MB');
    expect(formatBytes(92_364_770)).toBe('92 MB');
    expect(formatBytes(1_250_000_000)).toBe('1.25 GB');
  });

  it('keeps known download sizes (guards against accidental edits)', () => {
    expect(variantBytes(getModel('kokoro-82m').variants.find((v) => v.id === 'wasm')!)).toBe(3654 + 92_361_116 + 522_240);
    expect(variantBytes(getModel('whisper-tiny').variants.find((v) => v.id === 'wasm')!)).toBe(2_769_503 + 10_097_109 + 30_730_264);
  });
});

describe('device detection', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', 0, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari', 5, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari', 0, 'desktop'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 7a) AppleWebKit/537.36 Chrome/131 Mobile', 5, 'android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131', 0, 'desktop'],
  ])('%s → %s', (userAgent, maxTouchPoints, expected) => {
    expect(detectPlatform({ userAgent, maxTouchPoints })).toBe(expected);
  });

  it('always picks the tiny model and says why', () => {
    expect(chooseTranscribeTier({ ...base, webgpu: true }).tier).toBe('fast');
    expect(chooseTranscribeTier({ ...base, platform: 'android' }).reason).toMatch(/phone/);
    expect(chooseTranscribeTier({ ...base, deviceMemoryGB: 2 }).reason).toMatch(/limited memory/);
    expect(chooseTranscribeTier(base).reason).toMatch(/^Using Tiny/);
  });

  it('always runs on the processor, even when a GPU is reported', () => {
    for (const id of ['whisper-tiny', 'kokoro-82m']) {
      const m = getModel(id);
      expect(chooseVariant(m, { ...base, webgpu: true, shaderF16: true }).id).toBe('wasm');
      expect(chooseVariant(m, { ...base, platform: 'android', webgpu: true }).id).toBe('wasm');
      expect(chooseVariant(m, base).id).toBe('wasm');
    }
  });
});
