const NON_SPEECH_LABELS =
  /^(?:music|musical|background music|sound of music|applause|clapping|laughter|laughing|sigh|sighing|noise|background noise|silence|موسیقى|موسيقى|موسیقی|موسيقى|موسيقى صاخبة|صوت موسيقى|تصفيق|ضحك|ضوضاء)$/iu;

const BRACKETED_NON_SPEECH_LABEL =
  /[\[({【]\s*(?:music|musical|background music|sound of music|applause|clapping|laughter|laughing|sigh|sighing|noise|background noise|silence|موسیقى|موسيقى|موسیقی|موسيقى|موسيقى صاخبة|صوت موسيقى|تصفيق|ضحك|ضوضاء)\s*[\])}】]/giu;

export function cleanWhisperTranscript(value: unknown): string {
  if (typeof value !== 'string') return '';

  const transcript = value
    .normalize('NFKC')
    .replace(BRACKETED_NON_SPEECH_LABEL, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  return NON_SPEECH_LABELS.test(transcript) ? '' : transcript;
}

export function isDevanagari(text: string): boolean {
  return /\p{Script=Devanagari}/u.test(text);
}
