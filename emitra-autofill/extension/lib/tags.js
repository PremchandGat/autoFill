// Every detail read from a document, as tags: click one to copy its value, or
// drag it onto a field of the web page (content.js fills that field).

export const TAG_TYPE = 'text/x-emitra-tag'; // also in content/content.js

export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}

function tag(label, value, other, onCopy) {
  return el('button', {
    class: 'chip', draggable: 'true', title: 'Click to copy, or drag onto a field of the form',
    onclick: () => onCopy(value),
    ondragstart: (e) => {
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', value);
      e.dataTransfer.setData(TAG_TYPE, JSON.stringify({ value, alts: other ? [other] : [] })); // the other script helps with dropdowns
    },
  }, el('span', { class: 'chip-k' }, label), ' ', el('span', { class: 'chip-v' }, value));
}

// The tags of a document, or null if nothing was read from it.
export function docTags(doc, onCopy) {
  const main = (doc?.fields || []).flatMap((f) => {
    const { value_en: en, value_hi: hi } = f, label = f.label || f.key;
    return [en && tag(label, en, hi, onCopy), hi && hi !== en && tag(en ? label + ' (हिंदी)' : label, hi, en, onCopy)].filter(Boolean);
  });
  const sections = new Map(); // subject, table or person -> its tags, in document order
  for (const d of doc?.details || []) sections.set(d.section, [...(sections.get(d.section) || []), tag(d.label, d.value, '', onCopy)]);
  if (!main.length && !sections.size) return null;
  return el('div', { class: 'tags' },
    el('div', { class: 'muted small' }, 'Click a tag to copy it, or drag it onto a field of the form.'),
    main.length ? el('div', { class: 'chips' }, main) : null,
    [...sections].map(([name, tags]) => el('div', {}, el('div', { class: 'small tag-section' }, name || 'Other details'), el('div', { class: 'chips' }, tags))));
}
