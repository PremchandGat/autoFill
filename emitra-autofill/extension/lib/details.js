// Matches form fields to the other details read from the documents (marks per
// subject, totals, certificate numbers ...), which are not profile keys.
// A label is boiled down to what it is about: the document it belongs to (10th,
// 12th, caste certificate ...), the kind of mark (max, min, obtained, grade, in
// words), the part (theory, practical, sessional) and the words left over (the
// subject). A field takes a detail only if all of these are the same and every
// document that has it agrees on the value; else it stays empty.
// Pure functions, like matcher.js.

import { DOC_TYPES } from './profile-keys.js';
import { normLabel, formatDate, parseDate } from './matcher.js';

const TYPE = Object.fromEntries(DOC_TYPES.map((d) => [d.id, d]));
export const isDetailKey = (key) => String(key).startsWith('detail:');

// [what to find, the word to put in its place]; longer names before the words inside them
const SAME = [
  [/सामाजिक विज्ञान|\bsocial (studies|sciences?)\b|\bs ?st\b/g, 'socialscience'],
  [/राजनीति (विज्ञान|शास्त्र)|\bpolitical science\b/g, 'politicalscience'],
  [/गृह विज्ञान|\bhome science\b/g, 'homescience'], [/कं?म्?प्यूटर विज्ञान|\bcomputer science\b/g, 'computerscience'],
  [/भौतिक विज्ञान|भौतिक शास्त्र|भौतिकी/g, 'physics'], [/रसायन (विज्ञान|शास्त्र)|रसायन/g, 'chemistry'], [/जीव विज्ञान/g, 'biology'],
  [/विज्ञान|\bsciences\b/g, 'science'], [/गणित|\bmaths?\b/g, 'mathematics'], [/हिंदी|हिन्दी/g, 'hindi'], [/अंग्रेज\u093c?ी/g, 'english'],
  [/संस्कृत/g, 'sanskrit'], [/इतिहास/g, 'history'], [/भूगोल/g, 'geography'], [/अर्थशास्त्र/g, 'economics'],
  [/\b(year of passing|passing year|exam(ination)? year|year of exam(ination)?|passing out year)\b|उत्तीर्ण वर्ष|परीक्षा वर्ष/g, 'examyear'],
  [/अनुक्रमांक|रोल/g, 'roll'], [/नामांकन|\benrollment\b/g, 'enrolment'], [/विद्यालय/g, 'school'], [/\bcenter\b|केंद्र|केन्द्र/g, 'centre'],
  [/परिणाम/g, 'result'], [/श्रेणी/g, 'division'], [/प्रतिशत|%|\bpercent\b/g, 'percentage'], [/प्रमाण पत्र/g, 'certificate'], [/दिनांक|तिथि/g, 'date'],
  [/\b(no|num|code)\b|संख्या|क्रमांक|नंबर|कोड/g, 'number'],
];
const KINDS = [ // the first that is there decides
  ['words', /\bwords?\b|शब्दों/g], ['grade', /\bgrade\b|ग्रेड/g],
  ['max', /\b(max|maximum|full marks)\b|पूर्णांक|अधिकतम/g], ['min', /\b(min|minimum|pass(ing)? marks?)\b|न्यूनतम|उत्तीर्णांक/g],
  ['obt', /\b(obt|obtd|obtained|secured|scored)\b|प्राप्तांक|प्राप्त/g], ['total', /\b(grand|total|aggregate)\b|कुल|योग/g], ['marks', /\bmarks?\b|अंकों|अंक/g],
];
const PARTS = [['theory', /\b(theory|written|external|th)\b|सैद्धांतिक|सैद्धान्तिक|लिखित/g], ['practical', /\b(practicals?|pract?|pr)\b|प्रायोगिक/g], ['sessional', /\b(sessionals?|internal|assessment)\b|सत्रांक|आंतरिक/g]];
const NOISE = new Set('subject subjects marksheet mark sheet name of the in and or for as per details class dd mm yyyy enter विषय का की के में नाम कक्षा'.split(' '));
const VAGUE = new Set('number date issue issued issuing authority certificate serial remarks result year type status'.split(' ')); // alone, these could be of any document

// What kind of document it is. College mark sheets are sometimes read as 12th.
export function typeOf(doc) {
  if (doc.doc_type === 'marksheet_12' && (doc.details || []).some((d) => /\b(credits?|semester|sgpa|cgpa|university)\b/i.test(d.label))) return 'marksheet_college';
  return doc.doc_type || 'other';
}

function typeNamed(text) { // the longest document word in a text wins
  let best = '', len = 0;
  for (const d of DOC_TYPES) for (const w of d.words || []) if (w.length > len && text.includes(` ${w} `)) { best = d.id; len = w.length; }
  return best;
}

function parse(text, type) {
  let t = normLabel(text);
  for (const w of [...(TYPE[type]?.words || [])].sort((a, b) => b.length - a.length)) t = t.replaceAll(` ${w} `, ' ');
  if (/_certificate$/.test(type)) t = t.replace(/ certificate | प्रमाण पत्र /g, ' ');
  for (const [re, word] of SAME) t = t.replace(re, ` ${word} `);
  let kind = '';
  for (const [k, re] of KINDS) { const cut = t.replace(re, ' '); if (cut !== t) { kind ||= k; t = cut; } }
  const parts = [];
  for (const [p, re] of PARTS) { const cut = t.replace(re, ' '); if (cut !== t) { parts.push(p); t = cut; } }
  if (kind === 'marks' || (!kind && parts.length)) kind = 'obt';
  let words = [...new Set(t.split(/\s+/).filter((w) => w && !NOISE.has(w)))];
  if (words.some((w) => ['roll', 'enrolment', 'serial'].includes(w))) words = words.filter((w) => w !== 'number');
  return { type, kind, parts, words, about: words.sort().join(' ') };
}

// "Total" beside a maximum is what was obtained; "Total" beside "Obtained" is the maximum.
function settleTotals(list, otherwise) {
  for (const x of list) {
    if (x.kind !== 'total') continue;
    const near = list.filter((y) => y !== x && y.f?.grid?.id === x.f?.grid?.id && y.type === x.type && y.about === x.about && !y.parts.length).map((y) => y.kind);
    x.settled = near.includes('max') ? 'obt' : near.includes('obt') ? 'max' : otherwise;
  }
  for (const x of list) if (x.settled) x.kind = x.settled;
}

const plain = (s) => String(s || '').replace(/\([^)]*\)/g, ' ');

function entriesOf(docs) {
  return docs.filter((doc) => doc.details?.length).flatMap((doc) => {
    const type = typeOf(doc);
    const list = doc.details.map((d) => ({ doc, d, ...parse(`${d.section} ${d.label}`, type), short: parse(`${plain(d.section)} ${plain(d.label)}`, type).about }));
    settleTotals(list, 'obt');
    return list;
  });
}

const sameParts = (field, entry) => (field.parts.length ? field.parts.some((p) => entry.parts.includes(p)) : !entry.parts.length);

// fields: one form's fields, in order. Returns a Map fid -> { doc, d } for the
// sure ones, or { note } where the operator has to look.
export function matchDetails(fields, docs) {
  const entries = entriesOf(docs), have = new Set(docs.map(typeOf)), out = new Map();
  const list = fields.filter((f) => !f.sensitive && !['file', 'checkbox'].includes(f.type)).map((f) => {
    const type = typeNamed(normLabel(f.label)) || typeNamed(normLabel(f.grid?.title)) || typeNamed(normLabel(f.section));
    return { f, ...parse(f.label, type), short: parse(plain(f.label), type).about };
  });
  settleTotals(list, '?');
  for (const x of list) {
    if (/^marksheet/.test(x.type) && !have.has(x.type)) { out.set(x.f.fid, { missing: true, note: `Needs the ${TYPE[x.type].label}` }); continue; }
    if (x.f.grid?.many && !x.f.grid.row) continue; // a row that does not say which subject or person it is for
    if (!x.words.length && (!x.kind || !x.type)) continue; // "Total marks", but of which exam?
    if (!x.type && !x.kind && x.words.every((w) => VAGUE.has(w))) continue;
    const near = entries.filter((e) => e.kind === x.kind && (!x.type || e.type === x.type));
    let same = near.filter((e) => e.about === x.about); // "English (Special)" is told apart from "English (General)" if the form does
    if (!same.length) same = near.filter((e) => e.short === x.short);
    const hits = same.filter((e) => sameParts(x, e));
    if (hits.length && new Set(hits.map((e) => e.d.value.toLowerCase())).size === 1) out.set(x.f.fid, { doc: hits[0].doc, d: hits[0].d });
    else if (same.length) out.set(x.f.fid, { note: 'On the document: ' + (hits.length ? hits : same).slice(0, 4).map((e) => `${e.d.label} ${e.d.value}`).join(', ') });
  }
  return out;
}

// A detail as a key that also fits the next customer's document (for learned forms).
export const detailKey = (doc, d) => 'detail:' + [typeOf(doc), d.section, d.label].join('|');
export function findDetail(key, docs) {
  for (const doc of docs) for (const d of doc.details || []) if (detailKey(doc, d) === key) return { doc, d };
  return null;
}

// The value as the field takes it ("490 / 600" and "80 D" in a number box: 490, 80).
export function detailValue(field, d) {
  if (field.type === 'number') return d.value.replace(/,(?=\d)/g, '').match(/^\s*(\d+(\.\d+)?)/)?.[1] || '';
  if (field.type === 'date') return parseDate(d.value) ? formatDate(d.value, field) : '';
  return d.value;
}
