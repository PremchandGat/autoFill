// Checks that the filler's "type like a user" path updates a React-controlled
// form's state (React ignores a plain el.value = ... assignment).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const contentJs = readFileSync(path.resolve(here, '../../extension/content/content.js'), 'utf8');

const dom = new JSDOM('<!doctype html><div id="root"></div>', { runScripts: 'outside-only', url: 'https://spa.example.in/apply', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'InputEvent', 'KeyboardEvent', 'FocusEvent']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = false;

const React = (await import('react')).default;
const { createRoot } = await import('react-dom/client');

let state = {};
function Form() {
  const [name, setName] = React.useState('');
  const [district, setDistrict] = React.useState('');
  state = { name, district };
  return React.createElement('form', null,
    React.createElement('label', { htmlFor: 'n' }, 'Applicant Name'),
    React.createElement('input', { id: 'n', value: name, onChange: (e) => setName(e.target.value.toUpperCase()) }),
    React.createElement('label', { htmlFor: 'd' }, 'District'),
    React.createElement('select', { id: 'd', value: district, onChange: (e) => setDistrict(e.target.value) },
      React.createElement('option', { value: '' }, 'Select'),
      React.createElement('option', { value: 'JP' }, 'Jaipur'),
      React.createElement('option', { value: 'JD' }, 'Jodhpur')));
}

createRoot(document.getElementById('root')).render(React.createElement(Form));
await new Promise((r) => setTimeout(r, 50));
window.eval(contentJs);

const s = window.__eaf.scan();
const nameF = s.fields.find((f) => f.label === 'Applicant Name');
const distF = s.fields.find((f) => f.label === 'District');
// the page upper-cases names as the user types, so the filler must accept the page's version
const res = await window.__eaf.fill([{ fid: nameF.fid, value: 'RAMESH KUMAR' }, { fid: distF.fid, value: 'Jaipur' }], { speed: 'fast' });
await new Promise((r) => setTimeout(r, 50));
assert.equal(state.name, 'RAMESH KUMAR', 'React state got the typed name');
assert.equal(state.district, 'JP', 'React state got the dropdown value');
assert.equal(JSON.stringify(res.map((r) => r.status)), JSON.stringify(['filled', 'filled']));
console.log('ok   React-controlled input and select keep the filled values in state');
process.exit(0);
