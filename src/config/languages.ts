/**
 * Languages offered in the Transcribe picker. Codes are the ones Whisper uses.
 * Indian languages come first, then other widely spoken Whisper languages.
 */
export interface Language {
  code: string;
  name: string;
  /** Name in its own script, shown alongside. */
  native?: string;
  group: 'india' | 'other';
}

export const LANGUAGES: Language[] = [
  { code: 'en', name: 'English', group: 'india' },
  { code: 'hi', name: 'Hindi', native: 'हिन्दी', group: 'india' },
  { code: 'gu', name: 'Gujarati', native: 'ગુજરાતી', group: 'india' },
  { code: 'mr', name: 'Marathi', native: 'मराठी', group: 'india' },
  { code: 'ta', name: 'Tamil', native: 'தமிழ்', group: 'india' },
  { code: 'te', name: 'Telugu', native: 'తెలుగు', group: 'india' },
  { code: 'bn', name: 'Bengali', native: 'বাংলা', group: 'india' },
  { code: 'kn', name: 'Kannada', native: 'ಕನ್ನಡ', group: 'india' },
  { code: 'ml', name: 'Malayalam', native: 'മലയാളം', group: 'india' },
  { code: 'pa', name: 'Punjabi', native: 'ਪੰਜਾਬੀ', group: 'india' },
  { code: 'ur', name: 'Urdu', native: 'اردو', group: 'india' },
  { code: 'ne', name: 'Nepali', native: 'नेपाली', group: 'india' },
  { code: 'sa', name: 'Sanskrit', native: 'संस्कृतम्', group: 'india' },
  { code: 'as', name: 'Assamese', native: 'অসমীয়া', group: 'india' },
  { code: 'sd', name: 'Sindhi', group: 'india' },
  { code: 'ar', name: 'Arabic', group: 'other' },
  { code: 'zh', name: 'Chinese', group: 'other' },
  { code: 'nl', name: 'Dutch', group: 'other' },
  { code: 'fr', name: 'French', group: 'other' },
  { code: 'de', name: 'German', group: 'other' },
  { code: 'el', name: 'Greek', group: 'other' },
  { code: 'he', name: 'Hebrew', group: 'other' },
  { code: 'id', name: 'Indonesian', group: 'other' },
  { code: 'it', name: 'Italian', group: 'other' },
  { code: 'ja', name: 'Japanese', group: 'other' },
  { code: 'ko', name: 'Korean', group: 'other' },
  { code: 'ms', name: 'Malay', group: 'other' },
  { code: 'fa', name: 'Persian', group: 'other' },
  { code: 'pl', name: 'Polish', group: 'other' },
  { code: 'pt', name: 'Portuguese', group: 'other' },
  { code: 'ru', name: 'Russian', group: 'other' },
  { code: 'si', name: 'Sinhala', group: 'other' },
  { code: 'es', name: 'Spanish', group: 'other' },
  { code: 'sw', name: 'Swahili', group: 'other' },
  { code: 'tl', name: 'Tagalog', group: 'other' },
  { code: 'th', name: 'Thai', group: 'other' },
  { code: 'tr', name: 'Turkish', group: 'other' },
  { code: 'uk', name: 'Ukrainian', group: 'other' },
  { code: 'vi', name: 'Vietnamese', group: 'other' },
];
