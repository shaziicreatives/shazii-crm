import { describe, expect, it } from 'vitest';
import { cleanWhisperTranscript } from './voice-transcription';

describe('cleanWhisperTranscript', () => {
  it.each(['موسیقى', 'موسيقى', '[موسیقى]', '[music]', '(background noise)'])(
    'drops standalone non-speech labels: %s',
    (value) => {
      expect(cleanWhisperTranscript(value)).toBe('');
    }
  );

  it('removes bracketed tags without discarding spoken words', () => {
    expect(
      cleanWhisperTranscript('Hello, [music] I need an appointment.')
    ).toBe('Hello, I need an appointment.');
  });

  it('keeps speech that mentions music as part of the message', () => {
    expect(
      cleanWhisperTranscript('I like music and need an appointment.')
    ).toBe('I like music and need an appointment.');
  });

  it('returns an empty string for invalid input', () => {
    expect(cleanWhisperTranscript(null)).toBe('');
  });
});

it('spots Hindi script so it can be redone in Urdu', async () => {
  const { isDevanagari } = await import('./voice-transcription')
  expect(isDevanagari('कल के स्लॉट')).toBe(true)
  expect(isDevanagari('کل کے سلاٹ')).toBe(false)
})
