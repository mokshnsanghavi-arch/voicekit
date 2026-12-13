import { SITE_NAME, SITE_URL } from './site.ts';

export interface Faq {
  q: string;
  a: string;
}

export interface ToolInfo {
  slug: 'read-aloud' | 'transcribe' | 'summarise';
  name: string;
  title: string;
  description: string;
  heading: string;
  lede: string;
  steps: string[];
  faqs: Faq[];
}

const commonFaqs: Faq[] = [
  {
    q: 'Is my file uploaded anywhere?',
    a: `No. ${SITE_NAME} has no server to upload to. Your text, audio and results stay in this browser tab and in your browser's own storage on this device. You can check this yourself in your browser's developer tools; the privacy page shows how.`,
  },
  {
    q: 'Why is there a download the first time?',
    a: 'The AI model has to be on your device to run there. It downloads once from Hugging Face, where the model is published, and is then stored by your browser. After that the tool works offline.',
  },
  {
    q: 'Does it cost anything?',
    a: 'No. There are no accounts, subscriptions or usage limits. Your own device does the work, so it costs us nothing to run.',
  },
];

export const READ_ALOUD: ToolInfo = {
  slug: 'read-aloud',
  name: 'Read Aloud',
  title: 'Read Aloud: free, private text to speech',
  description:
    'Turn text, PDFs, EPUBs and Word documents into natural-sounding speech, right in your browser. Nothing is uploaded, and it works offline after the first visit.',
  heading: 'Read Aloud',
  lede: 'Paste text or open a PDF, EPUB or Word file and listen to it in a natural voice. Everything runs on your device.',
  steps: [
    'Paste or type text, or open a PDF, EPUB, DOCX, TXT or Markdown file.',
    'Check the cleaned-up text and fix anything that looks wrong.',
    'Press Listen. The first time, agree to download the voice model (93 MB on most devices), or start straight away with your device\'s own voice.',
    'Tap any sentence to jump to it, change the speed or voice, or save the audio as an MP3 or WAV file.',
  ],
  faqs: [
    ...commonFaqs,
    {
      q: 'Which languages are supported?',
      a: 'The natural voices speak American and British English. For Hindi, the tool uses your device\'s own built-in voices when it has them.',
    },
    {
      q: 'Will it remember where I stopped?',
      a: 'Yes. Your listening position is saved on this device for each document, so you can pick up where you left off.',
    },
  ],
};

export const TRANSCRIBE: ToolInfo = {
  slug: 'transcribe',
  name: 'Transcribe',
  title: 'Transcribe: free, private audio and video to text',
  description:
    'Turn recordings, voice notes and videos into editable text with timestamps, in your browser. Supports Hindi and other Indian languages. Nothing is uploaded.',
  heading: 'Transcribe',
  lede: 'Open an audio or video file, or record from your microphone, and get editable text with timestamps. Everything runs on your device.',
  steps: [
    'Open an audio or video file (MP3, M4A, WAV, OGG, WebM, MP4 or MOV), or record from your microphone.',
    'Pick the language, or leave it on automatic. Choose whether to translate into English.',
    'The first time, agree to download the speech model. Its size is shown before anything downloads.',
    'Watch the text appear as it is transcribed, then edit it and export it as TXT, SRT, VTT or JSON.',
  ],
  faqs: [
    ...commonFaqs,
    {
      q: 'Which languages can it transcribe?',
      a: 'Around 100, including English, Hindi, Gujarati, Marathi, Tamil, Telugu, Bengali, Kannada, Malayalam, Punjabi and Urdu. The small model is least accurate for Indian languages, so check the text and fix any mistakes.',
    },
    {
      q: 'How long can a recording be?',
      a: 'It depends on your device\'s memory. Long files are processed in pieces of up to 30 seconds, and the text appears as each piece finishes. Keep the tab open until it is done.',
    },
  ],
};

export const SUMMARISE: ToolInfo = {
  slug: 'summarise',
  name: 'Summarise',
  title: 'Summarise: free, private text summaries',
  description:
    'Get the key points of an article, PDF, document or transcript in seconds, right in your browser. Works in English and Hindi. Nothing is uploaded and there is nothing to download.',
  heading: 'Summarise',
  lede: 'Paste text or open a PDF, EPUB or Word file and get the key points. Everything runs on your device, and there is no model to download.',
  steps: [
    'Paste or type text, or open a PDF, EPUB, DOCX, TXT or Markdown file. A transcript from the Transcribe tool works well too.',
    'Pick how long the summary should be: short, medium or long.',
    'Press Summarise. The key sentences appear straight away, with the main terms of the text.',
    'Copy the summary or save it as a text file. Switch between bullet points and a paragraph any time.',
  ],
  faqs: [
    {
      q: 'Is my text uploaded anywhere?',
      a: `No. ${SITE_NAME} has no server to upload to. The summary is worked out inside this browser tab, and your text is never sent anywhere. You can check this yourself in your browser's developer tools; the privacy page shows how.`,
    },
    {
      q: 'How does it summarise?',
      a: 'It scores every sentence by how many of the text\'s important terms it contains, picks the best ones while skipping near-repeats, and shows them in their original order. The sentences are your own words, copied as they are, so nothing is rewritten or made up.',
    },
    {
      q: 'Why is there no download?',
      a: 'Because it picks sentences instead of writing new ones, it needs no AI model. That makes it instant, it works offline from the first visit, and it handles long documents.',
    },
    {
      q: 'Which languages does it work in?',
      a: 'English and Hindi. It chooses the language by itself from the text.',
    },
    {
      q: 'Does it cost anything?',
      a: 'No. There are no accounts, subscriptions or usage limits.',
    },
  ],
};

export function softwareAppLd(tool: ToolInfo): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: `${tool.name} by ${SITE_NAME}`,
    url: `${SITE_URL}/${tool.slug}/`,
    applicationCategory: tool.slug === 'summarise' ? 'UtilitiesApplication' : 'MultimediaApplication',
    operatingSystem: 'Any (runs in a web browser)',
    description: tool.description,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    isAccessibleForFree: true,
  };
}

export function faqLd(faqs: Faq[]): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };
}
