// Sarvam AI speech: Malayalam speech-to-text and text-to-speech.
// Optional. With no SARVAM_API_KEY the app still runs and the browser's own
// free speech is used instead; these functions then answer "key not set".

const BASE = 'https://api.sarvam.ai';

export const sarvamReady = () => Boolean(process.env.SARVAM_API_KEY);

export class KeyNotSet extends Error {
  constructor(key) { super(`${key} not set`); this.key = key; }
}

export async function speechToText(audio, mime = 'audio/webm', lang = 'ml-IN') {
  if (!sarvamReady()) throw new KeyNotSet('SARVAM_API_KEY');
  const form = new FormData();
  const ext = mime.includes('wav') ? 'wav' : mime.includes('ogg') ? 'ogg' : 'webm';
  form.append('file', new Blob([audio], { type: mime.split(';')[0] }), `speech.${ext}`);
  form.append('model', process.env.SARVAM_STT_MODEL || 'saarika:v2.5');
  form.append('language_code', lang === 'en-IN' ? 'en-IN' : 'ml-IN');
  const res = await fetch(`${BASE}/speech-to-text`, {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
    body: form,
  });
  if (!res.ok) throw new Error(`Sarvam speech-to-text ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.transcript || '';
}

export async function textToSpeech(text) {
  if (!sarvamReady()) throw new KeyNotSet('SARVAM_API_KEY');
  const res = await fetch(`${BASE}/text-to-speech`, {
    method: 'POST',
    headers: { 'api-subscription-key': process.env.SARVAM_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      text: text.slice(0, 1500),
      target_language_code: 'ml-IN',
      model: process.env.SARVAM_TTS_MODEL || 'bulbul:v2',
      speaker: process.env.SARVAM_SPEAKER || 'anushka',
      pace: Number(process.env.SARVAM_PACE || 0.9), // a little slow, for elders
    }),
  });
  if (!res.ok) throw new Error(`Sarvam text-to-speech ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return (data.audios || [])[0] || null; // base64 WAV
}
