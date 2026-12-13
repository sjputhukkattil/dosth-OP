// Understanding what the elder said.
// Speech-to-text gives us Malayalam script, English, or Manglish (Malayalam in
// English letters). We look for simple keywords in all three. No AI model is
// needed for this step, so it works with no keys and costs nothing.

const DEPARTMENTS = {
  eye: ['കണ്ണ', 'നേത്ര', 'കാഴ്ച', 'eye', 'ophthal', 'kannu', 'kannin', 'cataract', 'തിമിര'],
  diabetes: ['ഷുഗർ', 'ഷുഗര്', 'പ്രമേഹ', 'sugar', 'diabet', 'shugar'],
  cardiology: ['ഹൃദയ', 'ഹാർട്ട', 'ഹാര്ട്ട', 'heart', 'cardio', 'bp', 'ബിപി', 'പ്രഷർ', 'pressure'],
  ortho: ['എല്ല', 'മുട്ട', 'നടുവേദന', 'ortho', 'knee', 'bone', 'joint', 'muttu', 'ellu', 'back pain'],
  general: ['പനി', 'ജനറൽ', 'ജനറല്', 'fever', 'general', 'cough', 'ചുമ', 'pani'],
};

const HOSPITALS = {
  kmch: ['മെഡിക്കൽ കോളേജ', 'മെഡിക്കല് കോളേജ', 'മെഡിക്കൽ കോളജ', 'medical college', 'mch', 'medical'],
  nilavu: ['നിലാവ', 'nilavu', 'nilav', 'മാവൂർ റോഡ', 'mavoor'],
  sahya: ['സഹ്യ', 'sahya', 'സഹ്യാ', 'കല്ലായി', 'kallai', 'multispeciality', 'മൾട്ടി'],
};

const WEEKDAYS = [
  ['ഞായർ', 'ഞായറ', 'sunday', 'njayar'],
  ['തിങ്കൾ', 'തിങ്കള', 'monday', 'thinkal'],
  ['ചൊവ്വ', 'tuesday', 'chovva'],
  ['ബുധൻ', 'ബുധന', 'wednesday', 'budhan'],
  ['വ്യാഴ', 'thursday', 'vyazham'],
  ['വെള്ളി', 'friday', 'velli'],
  ['ശനി', 'saturday', 'shani'],
];

const YES = ['അതെ', 'ശരി', 'ഓക്കെ', 'ഓക്കേ', 'ok', 'okay', 'yes', 'yeah', 'ഉം', 'മതി', 'ആയിക്കോട്ടെ', 'ആവാം', 'വേണം', 'sheri', 'shari', 'athe', 'mathi', 'correct', 'കറക്ട', 'അങ്ങനെ തന്നെ', 'ഉണ്ട്'];
const NO = ['വേണ്ട', 'ഇല്ല', 'അല്ല', 'പറ്റില്ല', 'no', 'nope', 'venda', 'illa', 'alla', 'pattilla', 'wrong', 'തെറ്റ'];
const MORNING = ['രാവിലെ', 'morning', 'ravile', 'early'];
const AFTERNOON = ['ഉച്ച', 'വൈകുന്നേര', 'വൈകിട്ട', 'afternoon', 'evening', 'ucha', 'vaikitt'];
const NEXT_WEEK = ['അടുത്ത ആഴ്ച', 'അടുത്ത ആഴ്ചയ', 'അടുത്താഴ്ച', 'next week', 'adutha azhcha'];
const TOMORROW = ['നാളെ', 'tomorrow', 'naale', 'nale'];
const REPEAT = ['വീണ്ടും', 'ഒന്നുകൂടി', 'മനസ്സിലായില്ല', 'repeat', 'again', 'what', 'enthaa', 'എന്താ'];
const MEDICAL_ADVICE = ['മരുന്ന', 'ഗുളിക', 'medicine', 'tablet', 'dose', 'ഡോസ', 'what should i take', 'kazhikkanam', 'കഴിക്കണോ', 'കഴിക്കണം'];
const EMERGENCY = ['നെഞ്ചുവേദന', 'ശ്വാസം കിട്ടുന്നില്ല', 'ബോധം', 'chest pain', 'cannot breathe', "can't breathe", 'unconscious', 'stroke', 'emergency', 'അത്യാവശ്യ'];

const RELATIONS = {
  son: ['മകൻ', 'മകന', 'മോൻ', 'son', 'makan', 'mon'],
  daughter: ['മകൾ', 'മകള', 'മോൾ', 'daughter', 'makal', 'mol'],
  wife: ['ഭാര്യ', 'wife', 'bharya'],
  husband: ['ഭർത്താവ', 'ഭര്ത്താവ', 'husband', 'bharthav'],
  grandchild: ['കൊച്ചുമക', 'പേരക്കുട്ടി', 'grandson', 'granddaughter', 'grandchild'],
  neighbour: ['അയൽ', 'അയല', 'neighbour', 'neighbor'],
};

const DIGIT_WORDS = {
  'പൂജ്യം': '0', 'സീറോ': '0', zero: '0', oh: '0',
  'ഒന്ന്': '1', 'ഒന്ന': '1', one: '1',
  'രണ്ട്': '2', 'രണ്ട': '2', two: '2',
  'മൂന്ന്': '3', 'മൂന്ന': '3', three: '3',
  'നാല്': '4', 'നാല': '4', four: '4',
  'അഞ്ച്': '5', 'അഞ്ച': '5', five: '5',
  'ആറ്': '6', 'ആറ': '6', six: '6',
  'ഏഴ്': '7', 'ഏഴ': '7', seven: '7',
  'എട്ട്': '8', 'എട്ട': '8', eight: '8',
  'ഒമ്പത്': '9', 'ഒൻപത്': '9', 'ഒമ്പത': '9', nine: '9',
};

// Malayalam tens for spoken ages: "എഴുപത്തിരണ്ട്" = 72.
const TENS = [['തൊണ്ണൂറ', 90], ['എൺപത', 80], ['എണ്പത', 80], ['എഴുപത', 70], ['അറുപത', 60], ['അമ്പത', 50], ['നാൽപത', 40], ['മുപ്പത', 30]];
// Units as they sound inside the compound word ("എൺപത്തിയഞ്ച്" = 85).
const UNITS = [['ഒന്ന', 1], ['രണ്ട', 2], ['മൂന്ന', 3], ['നാല', 4], ['ഞ്ച', 5], ['ആറ', 6], ['യാറ', 6], ['ഏഴ', 7], ['യേഴ', 7], ['ട്ട', 8], ['മ്പത', 9], ['ൻപത', 9]];

export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[.,!?;:"'()\[\]{}।]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const has = (text, words) => words.some((w) => text.includes(w));
const findKey = (text, table) => Object.keys(table).find((k) => has(text, table[k])) || null;

export const findDepartment = (t) => findKey(t, DEPARTMENTS);
export const findHospital = (t) => findKey(t, HOSPITALS);
export const findRelation = (t) => findKey(t, RELATIONS);

export function findWeekday(t) {
  const i = WEEKDAYS.findIndex((words) => has(t, words));
  return i === -1 ? null : i;
}

// "no" is checked first: "വേണ്ട" (don't want) must never be read as "വേണം" (want).
export function yesOrNo(t) {
  const words = t.split(' ');
  const hit = (list) => list.some((w) => (w.length <= 3 && /^[a-z]+$/.test(w) ? words.includes(w) : t.includes(w)));
  if (hit(NO)) return 'no';
  if (hit(YES)) return 'yes';
  return null;
}

// The yes that makes a booking (2026-12-12): a plain yes or "book it", with no
// grunt-only answer ("ഉം", "ആ") and nothing that changes the booking ("10 മണിക്ക് okay").
const BOOK_IT = ['ബുക്ക് ചെയ്', 'book ചെയ്', 'book cheyy', 'book it', 'ചെയ്തോളൂ', 'ചെയ്തോ'];
const GRUNTS = ['ഉം', 'ഉണ്ട്', 'ആ', 'മ്മ്', 'ഹ്മ്', 'mm', 'hmm'];
export function clearYes(t) {
  const yn = yesOrNo(t);
  // "not" glued to a word: ശരിയല്ല, പറ്റില്ല, ചെയ്യണ്ട (but നല്ല = good).
  if (yn === 'no' || /ല്ല|ണ്ട(?!്)/.test(t.replace(/നല്ല/g, '')) && !/ഉണ്ട/.test(t)) return 'no';
  const words = t.split(' ').filter(Boolean);
  if (!words.length || words.every((w) => GRUNTS.includes(w))) return null;
  const changes = /\d/.test(t) || wantsMorning(t) || wantsAfternoon(t) || wantsNextWeek(t) || wantsTomorrow(t) || findWeekday(t) !== null;
  return (yn === 'yes' || has(t, BOOK_IT)) && !changes ? 'yes' : null;
}

export const wantsMorning = (t) => has(t, MORNING);
export const wantsAfternoon = (t) => has(t, AFTERNOON);
export const wantsNextWeek = (t) => has(t, NEXT_WEEK);
export const wantsTomorrow = (t) => has(t, TOMORROW);
export const wantsRepeat = (t) => t.split(' ').length <= 3 && has(t, REPEAT);
export const asksMedicalAdvice = (t) => has(t, MEDICAL_ADVICE);
export const isEmergency = (t) => has(t, EMERGENCY);

// Pull a phone number out of digits and spoken digit words ("ഒമ്പത് എട്ട് ...").
export function findPhone(t) {
  let digits = '';
  for (const token of t.split(' ')) {
    if (/^\+?\d[\d-]*$/.test(token)) digits += token.replace(/\D/g, '');
    else if (DIGIT_WORDS[token]) digits += DIGIT_WORDS[token];
    else if (token === 'double' || token === 'ഡബിൾ') digits += '*';
  }
  digits = digits.replace(/\*(\d)/g, '$1$1').replace(/\*/g, '');
  if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

export function findAge(t, asked = false) {
  const m = t.match(/(\d{2,3})\s*(വയസ്സ|വയസ|age|years|vayass)/)
    || t.match(/(?:വയസ്സ്?|വയസ്|age|vayass\w*)\s*(\d{2,3})/)
    || (asked ? t.match(/(?:^|\D)(\d{2,3})(?:\D|$)/) : null);
  if (m) {
    const n = Number(m[1]);
    if (n >= 18 && n <= 115) return n;
  }
  if (asked || has(t, ['വയസ്സ', 'വയസ'])) {
    for (const [word, tens] of TENS) {
      if (!t.includes(word)) continue;
      const rest = t.slice(t.indexOf(word) + word.length);
      const unit = UNITS.find(([u]) => rest.slice(0, 12).includes(u));
      return tens + (unit ? unit[1] : 0);
    }
  }
  return null;
}

const NAME_LEADS = ['എന്റെ പേര്', 'എൻ്റെ പേര്', 'പേര്', 'my name is', 'name is', 'ente peru', 'peru'];
const NAME_LEADS_ASKED = [...NAME_LEADS, 'i am', 'this is', 'ഞാൻ'];
const NAME_FILLERS = ['ആണ്', 'ആകുന്നു', 'aanu', 'anu', 'ആണേ', 'സാർ', 'sir', 'madam', 'മാഡം', 'name', 'is'];
const NAME_STOPS = ['എനിക്ക്', 'enikku', 'enikk', 'and', 'want', 'need', 'വയസ്സ്', 'വയസ്', 'age', 'എന്റെ', 'ente', 'my', 'from', 'നിന്ന്'];

export function findName(raw, asked = false) {
  let t = normalize(raw);
  let found = false;
  for (const lead of asked ? NAME_LEADS_ASKED : NAME_LEADS) {
    const i = t.indexOf(lead);
    if (i !== -1) { t = t.slice(i + lead.length).trim(); found = true; break; }
  }
  if (!found && !asked) return null;
  const words = [];
  for (const w of t.split(' ')) {
    if (NAME_STOPS.includes(w) || words.length >= (found || asked ? 3 : 1)) break;
    if (w && !NAME_FILLERS.includes(w) && !/\d/.test(w)) words.push(w);
  }
  if (!words.length) return null;
  const name = words.join(' ');
  // Capitalise names said in English letters; Malayalam script stays as it is.
  return name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
