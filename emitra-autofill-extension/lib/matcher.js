// Matches scanned form fields to customer profile keys and turns profile values
// into what each field expects (date format, script, dropdown alternatives).
// Pure functions: used by the side panel and by the unit tests.

import { KEYS, KEY_MAP, RELATION_WORDS } from './profile-keys.js';

export function normLabel(s) {
  return ' ' + String(s || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[’‘'`]/g, ' ')
    .replace(/[\u0964\u0965.,;:()\[\]{}"“”*\-–—_/\\|?!#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() + ' ';
}

export function nameTokens(name) {
  return String(name || '')
    .replace(/^(ctl\d+[_$])?(ContentPlaceHolder\d*|MainContent|cph\w*)?[_$]?/i, '')
    .replace(/\b(txt|ddl|cmb|cbo|drp|rdo|rb|chk|lbl|tb|sel|inp)(?=[A-Z_])/g, '')
    .replace(/^(txt|ddl|cmb|cbo|drp|rdo|rb|chk|tb|sel|inp)/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_$\-.\[\]]+/g, ' ')
    .replace(/\d+/g, (d) => ` ${d} `)
    .toLowerCase();
}

const HAS_DEVANAGARI = /[\u0900-\u097F]/;

function patternHit(hay, pattern) {
  const p = normLabel(pattern);
  if (HAS_DEVANAGARI.test(pattern)) return hay.includes(p.trim()) ? p.trim().length : 0;
  return hay.includes(p) ? p.trim().length : 0;
}

// Returns {key, score, how} or null. `learned` is the shop's template for this
// form: { [fieldSignature]: key }.
export function matchField(field, learned = {}) {
  const sig = fieldSignature(field);
  if (learned[sig] !== undefined) {
    return learned[sig] ? { key: learned[sig], score: 100, how: 'template' } : null;
  }
  if (field.sensitive) return null;
  const label = normLabel([field.label, field.placeholder].filter(Boolean).join(' '));
  const byName = normLabel(nameTokens(field.name || field.id));
  if (field.grid?.many && !field.grid.row) return null; // a list (family members, exams): row 2's "Name" is not the applicant's
  const ofOther = /\b(father|mother|husband|wife|spouse|guardian|nominee)\b|पिता|माता|पति|पत्नी|अभिभावक|संरक्षक/.test(label);
  const hasRelation = RELATION_WORDS.some((w) => label.includes(HAS_DEVANAGARI.test(w) ? w : ` ${w}`));

  let best = null;
  for (const k of KEYS) {
    if (field.type === 'file' && !k.file) continue;
    if (field.type !== 'file' && k.file) continue;
    let score = 0;
    for (const p of k.patterns) {
      const a = patternHit(label, p);
      const b = patternHit(byName, p) * 0.8;
      score = Math.max(score, a, b);
    }
    if (!score) continue;
    // plain "name" must not win for "Father's Name", "Bank Name" ...
    if (k.key === 'full_name' && hasRelation && score <= 6) continue;
    if (ofOther && (['personal', 'contact', 'ids'].includes(k.group) || ['occupation', 'education'].includes(k.key))) continue; // the father's mobile, not the applicant's
    // number, date or office of a caste / income certificate, not the caste or income itself
    if (['caste', 'annual_income'].includes(k.key) && /(caste|income) certificate|(जाति|आय) प्रमाण/.test(label)) continue;
    if (k.key === 'aadhaar' && /jan aadhaa?r|जन ?आधार|bhamashah|भामाशाह/.test(label + byName)) continue;
    // dropdown/radio fields: prefer keys that have option lists or are places
    if ((field.type === 'select' || field.type === 'radio') && k.options) score += 1;
    if (!best || score > best.score) best = { key: k.key, score, how: 'rules' };
  }
  return best;
}

export function fieldSignature(field) {
  return [field.type, field.name || field.id || '', normLabel(field.label).trim().slice(0, 60)].join('|');
}

// ---------- values ----------

export function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
  if (m) return { y: +m[3], m: +m[2], d: +m[1] };
  return null;
}

const pad = (n) => String(n).padStart(2, '0');

export function formatDate(v, field) {
  const d = parseDate(v);
  if (!d) return String(v || '');
  if (field.type === 'date') return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  const hint = (field.placeholder + ' ' + field.label + ' ' + (field.pattern || '')).toLowerCase();
  if (/yyyy[-\/.]mm[-\/.]dd/.test(hint)) return `${d.y}-${pad(d.m)}-${pad(d.d)}`;
  if (/mm[\/.\-]dd[\/.\-]yyyy/.test(hint)) return `${pad(d.m)}/${pad(d.d)}/${d.y}`;
  if (/dd-mm-yyyy/.test(hint)) return `${pad(d.d)}-${pad(d.m)}-${d.y}`;
  if (/dd\.mm\.yyyy/.test(hint)) return `${pad(d.d)}.${pad(d.m)}.${d.y}`;
  return `${pad(d.d)}/${pad(d.m)}/${d.y}`;
}

export function ageFrom(dob, today = new Date()) {
  const d = parseDate(dob);
  if (!d) return '';
  let a = today.getFullYear() - d.y;
  if (today.getMonth() + 1 < d.m || (today.getMonth() + 1 === d.m && today.getDate() < d.d)) a--;
  return String(a);
}

function splitName(full) {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] || '', middle: '', last: '' };
  if (parts.length === 2) return { first: parts[0], middle: '', last: parts[1] };
  return { first: parts[0], middle: parts.slice(1, -1).join(' '), last: parts[parts.length - 1] };
}

export function wantsHindi(field) {
  const t = (field.label + ' ' + (field.placeholder || '') + ' ' + (field.name || '')).toLowerCase();
  const hi = /hindi|हिंदी|हिन्दी|devanagari/.test(t);
  const en = /english|अंग्रेजी|अंग्रेज़ी|in capital|block letters/.test(t);
  return hi && !en;
}

const ALTS = {
  gender: {
    male: ['Male', 'M', 'पुरुष', 'Man'],
    female: ['Female', 'F', 'महिला', 'स्त्री', 'Woman'],
    transgender: ['Transgender', 'Third Gender', 'Other', 'T', 'O', 'अन्य', 'ट्रांसजेंडर'],
  },
  marital_status: {
    unmarried: ['Unmarried', 'Single', 'Never Married', 'अविवाहित'],
    married: ['Married', 'विवाहित'],
    widowed: ['Widowed', 'Widow', 'Widower', 'विधवा', 'विधुर'],
    divorced: ['Divorced', 'तलाकशुदा'],
  },
  category: {
    general: ['General', 'GEN', 'UR', 'Unreserved', 'सामान्य'],
    obc: ['OBC', 'Other Backward Class', 'अन्य पिछड़ा वर्ग'],
    mbc: ['MBC', 'More Backward Class', 'अति पिछड़ा वर्ग'],
    sc: ['SC', 'Scheduled Caste', 'अनुसूचित जाति'],
    st: ['ST', 'Scheduled Tribe', 'अनुसूचित जनजाति'],
    ews: ['EWS', 'Economically Weaker Section', 'आर्थिक रूप से कमजोर वर्ग'],
  },
};

function altsFor(key, value) {
  const table = ALTS[key];
  if (!table) return [];
  const v = String(value || '').toLowerCase().trim();
  for (const list of Object.values(table)) {
    if (list.some((x) => x.toLowerCase() === v)) return list;
  }
  return [];
}

export function profileValue(profile, key, lang = 'en') {
  const raw = profile[key];
  if (raw == null) return '';
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return (lang === 'hi' ? raw.hi || raw.en : raw.en || raw.hi) || '';
  }
  return String(raw);
}

// What to put into `field` for profile `key`.
// Returns { value, alts, lang } or null when the profile has nothing.
export function valueFor(field, key, profile) {
  const def = KEY_MAP[key];
  if (!def) return null;
  const lang = def.bilingual && wantsHindi(field) ? 'hi' : 'en';
  let value = '';
  let alts = [];
  switch (key) {
    case 'first_name':
    case 'middle_name':
    case 'last_name': {
      const n = splitName(profileValue(profile, 'full_name', lang));
      value = profileValue(profile, key, lang) || (key === 'first_name' ? n.first : key === 'middle_name' ? n.middle : n.last);
      break;
    }
    case 'age':
      value = profileValue(profile, 'age') || ageFrom(profileValue(profile, 'dob'));
      break;
    case 'dob':
      value = formatDate(profileValue(profile, 'dob'), field);
      break;
    case 'mobile':
      value = profileValue(profile, 'mobile').replace(/\D/g, '').slice(-10);
      break;
    case 'aadhaar':
      value = profileValue(profile, 'aadhaar').replace(/\D/g, '');
      break;
    case 'pan':
    case 'ifsc':
      value = profileValue(profile, key).toUpperCase().replace(/\s/g, '');
      break;
    case 'state':
      value = profileValue(profile, 'state') || 'Rajasthan';
      alts = ['Rajasthan', 'राजस्थान', 'RJ'];
      break;
    case 'guardian_name':
      value = profileValue(profile, 'guardian_name', lang) || profileValue(profile, 'father_name', lang) || profileValue(profile, 'husband_name', lang);
      break;
    case 'address_full': {
      value = profileValue(profile, 'address_full', lang);
      if (!value) {
        value = ['house_no', 'street', 'village_city', 'post_office', 'tehsil', 'district']
          .map((k) => profileValue(profile, k, lang)).filter(Boolean).join(', ');
        const pin = profileValue(profile, 'pincode');
        if (value && pin) value += ' - ' + pin;
      }
      break;
    }
    default:
      value = profileValue(profile, key, lang);
  }
  if (!value) return null;
  if (field.type === 'select' || field.type === 'radio') {
    alts = [...alts, ...altsFor(key, value)];
    if (def.bilingual) {
      const other = profileValue(profile, key, lang === 'hi' ? 'en' : 'hi');
      if (other) alts.push(other);
    }
  }
  if (field.maxlength && typeof value === 'string' && value.length > field.maxlength && key !== 'dob') {
    // keep the end of long numbers? no: keep the start, and flag it
    return { value: value.slice(0, field.maxlength), alts, lang, note: `Cut to ${field.maxlength} characters` };
  }
  return { value, alts, lang };
}

// Learn a template entry from a confirmed fill.
export function learn(template, field, key) {
  return { ...(template || {}), [fieldSignature(field)]: key || '' };
}
