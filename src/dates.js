// Dates are plain 'YYYY-MM-DD' strings in India time (IST), so a booking never
// shifts by a day because of the server's own time zone.

const IST_MS = 5.5 * 60 * 60 * 1000;

export function today() {
  if (process.env.DEMO_TODAY) return process.env.DEMO_TODAY;
  return new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
}

export function nowIST() {
  const t = new Date(Date.now() + IST_MS).toISOString().slice(0, 16).replace('T', ' ');
  // Same day as today() in a demo, so "booked today" agrees with it.
  return process.env.DEMO_TODAY ? `${process.env.DEMO_TODAY}${t.slice(10)}` : t;
}

const toUTC = (d) => new Date(`${d}T00:00:00Z`);

export function addDays(d, n) {
  const x = toUTC(d);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

export const weekday = (d) => toUTC(d).getUTCDay();

export function nextMonday(d) {
  const w = weekday(d);
  return addDays(d, ((8 - w) % 7) || 7);
}

const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAYS_ML = ['ഞായറാഴ്ച', 'തിങ്കളാഴ്ച', 'ചൊവ്വാഴ്ച', 'ബുധനാഴ്ച', 'വ്യാഴാഴ്ച', 'വെള്ളിയാഴ്ച', 'ശനിയാഴ്ച'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_ML = ['ജനുവരി', 'ഫെബ്രുവരി', 'മാർച്ച്', 'ഏപ്രിൽ', 'മേയ്', 'ജൂൺ', 'ജൂലൈ', 'ഓഗസ്റ്റ്', 'സെപ്റ്റംബർ', 'ഒക്ടോബർ', 'നവംബർ', 'ഡിസംബർ'];

export const dayNameEn = (i) => DAYS_EN[i];
export const dayNameMl = (i) => DAYS_ML[i];

export function dateEn(d) {
  const x = toUTC(d);
  return `${DAYS_EN[x.getUTCDay()]} ${x.getUTCDate()} ${MONTHS_EN[x.getUTCMonth()]}`;
}

export function dateMl(d) {
  const x = toUTC(d);
  return `${DAYS_ML[x.getUTCDay()]}, ${MONTHS_ML[x.getUTCMonth()]} ${x.getUTCDate()}`;
}

export function timeEn(t) {
  const [h, m] = t.split(':').map(Number);
  const h12 = ((h + 11) % 12) + 1;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
}

export function timeMl(t) {
  const [h, m] = t.split(':').map(Number);
  const h12 = ((h + 11) % 12) + 1;
  const part = h < 12 ? 'രാവിലെ' : h < 16 ? 'ഉച്ചയ്ക്ക്' : 'വൈകിട്ട്';
  return `${part} ${h12}${m ? '.' + String(m).padStart(2, '0') : ''} മണിക്ക്`;
}

// "9847012345" -> "9 8 4 7 0, 1 2 3 4 5" so the voice reads it digit by digit.
export const spellPhone = (p) => `${p.slice(0, 5).split('').join(' ')}, ${p.slice(5).split('').join(' ')}`;
