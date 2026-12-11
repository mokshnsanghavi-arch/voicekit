/**
 * Kokoro voices available in kokoro-js 1.2.1 (copied from its voice table;
 * tests/unit/tts.test.ts checks this list still matches the library).
 * Grades are the voice author's overall quality grades.
 */
export interface KokoroVoice {
  id: string;
  name: string;
  accent: 'American' | 'British';
  gender: string;
  grade: string;
}

export const KOKORO_VOICES: KokoroVoice[] = [
  { id: 'af_heart', name: 'Heart', accent: 'American', gender: 'Female', grade: 'A' },
  { id: 'af_alloy', name: 'Alloy', accent: 'American', gender: 'Female', grade: 'C' },
  { id: 'af_aoede', name: 'Aoede', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_bella', name: 'Bella', accent: 'American', gender: 'Female', grade: 'A-' },
  { id: 'af_jessica', name: 'Jessica', accent: 'American', gender: 'Female', grade: 'D' },
  { id: 'af_kore', name: 'Kore', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_nicole', name: 'Nicole', accent: 'American', gender: 'Female', grade: 'B-' },
  { id: 'af_nova', name: 'Nova', accent: 'American', gender: 'Female', grade: 'C' },
  { id: 'af_river', name: 'River', accent: 'American', gender: 'Female', grade: 'D' },
  { id: 'af_sarah', name: 'Sarah', accent: 'American', gender: 'Female', grade: 'C+' },
  { id: 'af_sky', name: 'Sky', accent: 'American', gender: 'Female', grade: 'C-' },
  { id: 'am_adam', name: 'Adam', accent: 'American', gender: 'Male', grade: 'F+' },
  { id: 'am_echo', name: 'Echo', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_eric', name: 'Eric', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_liam', name: 'Liam', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_michael', name: 'Michael', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_onyx', name: 'Onyx', accent: 'American', gender: 'Male', grade: 'D' },
  { id: 'am_puck', name: 'Puck', accent: 'American', gender: 'Male', grade: 'C+' },
  { id: 'am_santa', name: 'Santa', accent: 'American', gender: 'Male', grade: 'D-' },
  { id: 'bf_emma', name: 'Emma', accent: 'British', gender: 'Female', grade: 'B-' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'British', gender: 'Female', grade: 'C' },
  { id: 'bm_george', name: 'George', accent: 'British', gender: 'Male', grade: 'C' },
  { id: 'bm_lewis', name: 'Lewis', accent: 'British', gender: 'Male', grade: 'D+' },
  { id: 'bf_alice', name: 'Alice', accent: 'British', gender: 'Female', grade: 'D' },
  { id: 'bf_lily', name: 'Lily', accent: 'British', gender: 'Female', grade: 'D' },
  { id: 'bm_daniel', name: 'Daniel', accent: 'British', gender: 'Male', grade: 'D' },
  { id: 'bm_fable', name: 'Fable', accent: 'British', gender: 'Male', grade: 'C' },
];

const GRADE_ORDER = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F+', 'F'];
/** Best voices first, within each accent. */
export const VOICES_BY_QUALITY: KokoroVoice[] = [...KOKORO_VOICES].sort(
  (a, b) => a.accent.localeCompare(b.accent) || GRADE_ORDER.indexOf(a.grade) - GRADE_ORDER.indexOf(b.grade) || a.name.localeCompare(b.name),
);
