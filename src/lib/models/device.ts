import type { ModelEntry, ModelVariant, TierId } from './registry.ts';
import { TIERS, getModel } from './registry.ts';

export type Platform = 'ios' | 'android' | 'desktop';

export interface DeviceInfo {
  platform: Platform;
  webgpu: boolean;
  shaderF16: boolean;
  /** navigator.deviceMemory (Chromium only; rounded GB). null when unknown. */
  deviceMemoryGB: number | null;
  cores: number;
  /** Needed for multi-threaded WASM (SharedArrayBuffer). */
  crossOriginIsolated: boolean;
  /** Short GPU description when the browser exposes it, for the settings page. */
  gpuDescription: string | null;
}

interface GpuAdapterLike {
  features: { has(name: string): boolean };
  info?: { vendor?: string; architecture?: string; description?: string };
}
interface NavigatorWithExtras {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  gpu?: { requestAdapter(opts?: { powerPreference?: string }): Promise<GpuAdapterLike | null> };
}

export function detectPlatform(nav: Pick<NavigatorWithExtras, 'userAgent' | 'platform' | 'maxTouchPoints'>): Platform {
  const ua = nav.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  // iPadOS 13+ reports itself as a Mac; touch support gives it away.
  if (/Macintosh/i.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

let cached: Promise<DeviceInfo> | null = null;

/** Probe the browser once per page load. */
export function detectDevice(): Promise<DeviceInfo> {
  cached ??= probe();
  return cached;
}

async function probe(): Promise<DeviceInfo> {
  const nav = navigator as unknown as NavigatorWithExtras;
  // The graphics chip is deliberately never probed or used: all models run on the
  // processor, with small, predictable memory use.
  return {
    platform: detectPlatform(nav),
    webgpu: false,
    shaderF16: false,
    deviceMemoryGB: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    cores: nav.hardwareConcurrency ?? 1,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    gpuDescription: null,
  };
}

export const isMobile = (d: DeviceInfo): boolean => d.platform !== 'desktop';
const isLowMemory = (d: DeviceInfo): boolean => d.deviceMemoryGB !== null && d.deviceMemoryGB <= 2;

/** Every model runs on the processor (WASM, 8-bit weights). */
export function chooseVariant(model: ModelEntry, _d?: DeviceInfo): ModelVariant {
  const wasm = model.variants.find((v) => v.id === 'wasm');
  if (wasm) return wasm;
  const first = model.variants[0];
  if (!first) throw new Error(`${model.id} has no variants`);
  return first;
}

export interface TierChoice {
  tier: TierId;
  /** Shown in the UI. */
  reason: string;
}

export function chooseTranscribeTier(d: DeviceInfo): TierChoice {
  const label = TIERS.fast.label;
  if (isLowMemory(d)) return { tier: 'fast', reason: `Using ${label} because this device has limited memory` };
  if (isMobile(d)) return { tier: 'fast', reason: `Using ${label} because you're on a phone` };
  return { tier: 'fast', reason: `Using ${label}, which runs on your processor and uses little memory` };
}

export function describeVariant(v: ModelVariant): string {
  if (v.device === 'webgpu') return v.requiresShaderF16 ? 'graphics chip, half precision' : 'graphics chip';
  return 'processor';
}

export function tierModel(tier: TierId): ModelEntry {
  return getModel(TIERS[tier].modelId);
}
