/*
 * e-Mitra Autofill content script.
 *
 * Runs in every frame of every page. It never talks to the network. It:
 *   1. scans the live page for form fields (inputs, selects, radios, checkboxes,
 *      text areas, file inputs, contenteditable), including open shadow roots,
 *      and works out a human label for each one;
 *   2. watches the page for new steps (DOM changes, SPA route changes) and tells
 *      the extension when the set of visible fields changes;
 *   3. fills values the way a person would: focus, type, change, blur, with small
 *      delays, waiting for dependent dropdowns to load their options;
 *   4. never touches captcha, OTP, password or declaration fields, and never
 *      presses any submit button.
 *
 * The side panel drives it through chrome.scripting.executeScript, which calls
 * window.__eaf.scan() / window.__eaf.fill() in each frame.
 */
(() => {
  if (window.__eaf && window.__eaf.version) return;

  const VERSION = '0.1.0';
  const ATTR = 'data-eaf-id';
  let counter = 0;

  // ---------- helpers ----------
  const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\\]\[]/g, '\\$&'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
  const clean = (s) =>
    String(s || '')
      .replace(/[\u00a0\s]+/g, ' ')
      .replace(/\s*[*:：]+\s*$/g, '')
      .replace(/^\s*[*]+\s*/g, '')
      .trim()
      .slice(0, 160);

  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[\u0964\u0965.,;:()\[\]{}'"`’‘“”*\-_/\\|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  function isVisible(el) {
    if (!el.isConnected) return false;
    if (typeof el.checkVisibility === 'function') {
      try {
        if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
      } catch (_) { /* older browsers */ }
    }
    if (el.type === 'hidden') return false;
    const win = el.ownerDocument.defaultView;
    if (typeof el.checkVisibility === 'function') return true;
    // fallback for browsers/test DOMs without checkVisibility: walk up the tree
    for (let n = el; n && n.nodeType === 1; n = n.parentElement || n.getRootNode()?.host) {
      const st = win?.getComputedStyle?.(n);
      if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
      if (n.hidden) return false;
    }
    return true;
  }

  // Walk the document and every open shadow root.
  function deepQueryAll(root, selector, out = []) {
    root.querySelectorAll(selector).forEach((el) => out.push(el));
    const all = root.querySelectorAll('*');
    for (const node of all) {
      if (node.shadowRoot) deepQueryAll(node.shadowRoot, selector, out);
    }
    return out;
  }

  function fidOf(el) {
    let id = el.getAttribute(ATTR);
    if (!id) {
      id = 'f' + (++counter).toString(36);
      el.setAttribute(ATTR, id);
    }
    return id;
  }

  function findByFid(fid) {
    const found = deepQueryAll(document, `[${ATTR}="${esc(fid)}"]`);
    return found[0] || null;
  }

  function textOf(node) {
    if (!node) return '';
    // innerText respects layout where available; jsdom only has textContent.
    const t = node.innerText !== undefined && node.innerText !== '' ? node.innerText : node.textContent;
    return clean(t);
  }

  // Text of a container without the text of form controls inside it.
  function ownText(node) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll('input,select,textarea,button,script,style,option').forEach((n) => n.remove());
    return clean(clone.textContent);
  }

  function humanizeName(s) {
    return clean(
      String(s || '')
        .replace(/^(txt|ddl|cmb|cbo|rdo|rb|chk|ctl\d+|ContentPlaceHolder\d*|MainContent)[_$]?/gi, '')
        .replace(/[_$\-.]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\d+$/g, '')
    );
  }

  // Rules printed near an upload box ("JPG, 20-50 KB, 200 x 230 px"): the text
  // of the nearest container that mentions a size or type, but not one that
  // holds other upload boxes too.
  function hintFor(el) {
    for (let n = el.parentElement, i = 0; n && i < 5; n = n.parentElement, i++) {
      if (n.querySelectorAll('input[type=file]').length > 1) break;
      const t = String(n.textContent || '').replace(/\s+/g, ' ').trim();
      if (/\d\s*(kb|mb|px|pixel)|jpe?g|png|pdf/i.test(t)) return t.slice(0, 400);
      if (t.length > 600) break;
    }
    return el.getAttribute('title') || '';
  }

  // A cell of a grid ("Subject | Maximum | Obtained", one row per subject): the
  // text of its row and of its column. Works for tables and for rows of <div>
  // columns. null when it is not a grid (label beside field, plain rows).
  const CONTROLS = 'input:not([type=hidden]),select,textarea,[contenteditable="true"]';
  function gridOf(el) {
    const td = el.closest('td,th');
    let cell = td, row = td?.parentElement, rows = td ? Array.from(td.closest('table').rows) : null;
    if (!td) { // <div> rows: the nearest ancestor that is one of 3 or more columns, under a row of texts
      for (let n = el, i = 0; n.parentElement && i < 5; n = n.parentElement, i++) {
        const sibs = Array.from(n.parentElement.parentElement?.children || []).filter((r) => r.children.length === n.parentElement.children.length);
        if (n.parentElement.children.length >= 3 && sibs.some((r) => !r.querySelector(CONTROLS) && Array.from(r.children).filter((c) => c.textContent.trim() && c.textContent.length < 200).length >= 2)) {
          cell = n; row = n.parentElement; rows = sibs; break;
        }
      }
      if (!rows) return null;
    }
    const at = rows.indexOf(row);
    const cells = Array.from(row.children);
    const has = (n) => !!n?.querySelector(CONTROLS);
    // where each cell of the rows starts, counting colspan and rowspan
    const taken = [];
    let col = 0;
    const place = rows.map((r, y) => {
      let x = 0;
      return Array.from(r.children).map((c) => {
        while (taken[y]?.[x]) x++;
        const w = c.colSpan || 1, h = c.rowSpan || 1;
        for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) (taken[y + dy] ||= [])[x + dx] = true;
        if (c === cell) col = x;
        x += w;
        return { c, from: x - w, to: x };
      });
    });
    // the header: rows of texts above, nearest first, up to the next row with fields
    let head = at - 1;
    while (head >= 0 && has(rows[head])) head--;
    const tops = [];
    let title = td ? ownText(td.closest('table').caption) : '';
    for (; head >= 0 && !has(rows[head]); head--) {
      const filled = place[head].filter((p) => ownText(p.c));
      if (filled.length < 2) { title ||= ownText(filled[0]?.c); if (tops.length) break; continue; } // a title across the table
      const p = place[head].find((q) => col >= q.from && col < q.to);
      if (p && ownText(p.c)) tops.unshift(p.c);
      if (tops.length === 3) break;
    }
    if (!tops.length) return null;
    const i = cells.indexOf(cell);
    if (td && !tops.some((c) => c.tagName === 'TH' || c.closest('thead')) && !has(cells[i - 1]) && !has(cells[i + 1])) return null; // label | field | label | field
    const text = cells.slice(0, i).filter((c) => !has(c)).map(ownText).find((t) => /[a-z\u0900-\u097f]/i.test(t)); // not a serial number
    // the row can also be named by its own first field: a chosen or read-only subject
    const first = cells.slice(0, i).map((c) => c.querySelector('select,input[readonly],input[disabled]')).find(Boolean);
    const chosen = !first ? '' : first.tagName === 'SELECT' ? (first.value ? clean(first.selectedOptions[0]?.text) : '') : clean(first.value);
    return {
      row: text || (/[a-z\u0900-\u097f]/i.test(chosen) ? chosen : ''),
      col: clean(tops.map(ownText).join(' ')),
      title,
      id: fidOf(td ? td.closest('table') : row.parentElement),
      many: rows.filter((r) => r !== row && r.children[i] && has(r.children[i])).length > 0,
    };
  }

  // In a grid the row and the column are part of the label.
  function labelFor(el) {
    const grid = el.type === 'radio' ? null : gridOf(el);
    const own = plainLabel(el, !!grid);
    if (!grid) return own;
    const told = norm(own);
    return clean([grid.row, grid.col].filter((t) => t && !told.includes(norm(t))).concat(own || []).join(' – '));
  }

  // named: only what names the field itself, not the texts around it
  function plainLabel(el, named = false) {
    const doc = el.ownerDocument;
    const parts = [];
    // 1. <label for> and wrapping labels
    if (el.labels && el.labels.length) {
      for (const l of el.labels) parts.push(ownText(l));
    } else if (el.id) {
      try {
        const l = doc.querySelector(`label[for="${esc(el.id)}"]`);
        if (l) parts.push(ownText(l));
      } catch (_) {}
    }
    // 2. aria
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      for (const id of lb.split(/\s+/)) {
        const n = doc.getElementById(id);
        if (n) parts.push(textOf(n));
      }
    }
    if (el.getAttribute('aria-label')) parts.push(clean(el.getAttribute('aria-label')));
    let label = parts.filter(Boolean).join(' ');
    if (label || named) return label;

    // 3. table layouts: the cell to the left, or the header above
    const td = el.closest('td,th');
    if (td) {
      let prev = td.previousElementSibling;
      while (prev && !ownText(prev)) prev = prev.previousElementSibling;
      if (prev) return ownText(prev);
    }
    // 4. previous siblings / parent text (bootstrap form-group, div rows)
    let node = el;
    for (let depth = 0; depth < 4 && node; depth++) {
      let sib = node.previousElementSibling;
      while (sib) {
        const t = ownText(sib);
        if (t && t.length <= 120) return t;
        if (sib.matches?.('input,select,textarea')) break;
        sib = sib.previousElementSibling;
      }
      // text nodes right before the control
      let prevNode = node.previousSibling;
      while (prevNode && prevNode.nodeType === 3 && !prevNode.textContent.trim()) prevNode = prevNode.previousSibling;
      if (prevNode && prevNode.nodeType === 3) return clean(prevNode.textContent);
      node = node.parentElement;
      if (node && node.matches?.('form,body,fieldset')) break;
      if (node) {
        const t = ownText(node);
        if (t && t.length <= 80) return t;
      }
    }
    // 5. title, placeholder, name
    return clean(el.getAttribute('title')) || clean(el.getAttribute('placeholder')) || humanizeName(el.name || el.id);
  }

  function sectionFor(el) {
    const fs = el.closest('fieldset');
    if (fs) {
      const lg = fs.querySelector('legend');
      if (lg) return textOf(lg);
    }
    // nearest heading above inside the same form
    let node = el;
    for (let i = 0; i < 6 && node; i++) {
      let sib = node.previousElementSibling;
      while (sib) {
        if (/^H[1-6]$/.test(sib.tagName) || sib.classList?.contains('panel-heading') || sib.classList?.contains('card-header')) {
          return textOf(sib);
        }
        sib = sib.previousElementSibling;
      }
      node = node.parentElement;
    }
    return '';
  }

  const CAPTCHA_RE = /captcha|security\s*code|verification\s*code|enter\s*(the\s*)?(text|characters|code)\s*(shown|in\s*image)|कैप्चा|सुरक्षा\s*कोड/i;
  const OTP_RE = /\botp\b|one\s*time\s*pass|verification\s*otp|ओटीपी/i;
  const DECLARE_RE = /\b(i\s+(hereby|agree|declare|certify|confirm|undertake|accept)|declaration|self[\s-]*(declaration|attest)|terms\s*(and|&)\s*conditions|undertaking)\b|घोषणा|स्व\s*घोषणा|प्रमाणित\s*करता|सहमत/i;

  function sensitiveKind(el, label) {
    const hay = [label, el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.className].join(' ');
    if (el.type === 'password') return 'password';
    if (CAPTCHA_RE.test(hay)) return 'captcha';
    // an input sitting right next to a captcha image
    const near = el.parentElement?.querySelector?.('img[src*="captcha" i], img[id*="captcha" i], canvas[id*="captcha" i]');
    if (near && el.type !== 'checkbox' && el.type !== 'radio') return 'captcha';
    if (OTP_RE.test(hay)) return 'otp';
    if (el.autocomplete === 'one-time-code') return 'otp';
    if (el.type === 'checkbox' && DECLARE_RE.test(hay)) return 'declaration';
    return null;
  }

  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'search']);

  function optionList(sel) {
    return Array.from(sel.options || [])
      .map((o) => ({ value: o.value, text: clean(o.text) }))
      .filter((o) => o.text || o.value);
  }

  function radioLabel(r) {
    if (r.labels && r.labels.length) return ownText(r.labels[0]);
    const next = r.nextSibling;
    if (next && next.nodeType === 3 && next.textContent.trim()) return clean(next.textContent);
    if (r.nextElementSibling && r.nextElementSibling.tagName === 'LABEL') return ownText(r.nextElementSibling);
    return clean(r.value);
  }

  function groupLabel(radio) {
    const fs = radio.closest('fieldset');
    if (fs && fs.querySelector('legend')) return textOf(fs.querySelector('legend'));
    const td = radio.closest('td');
    if (td && td.previousElementSibling) return ownText(td.previousElementSibling);
    // walk up until the container holds text that is not just the option labels
    let node = radio.parentElement;
    const name = radio.name;
    for (let i = 0; i < 4 && node; i++) {
      const sib = node.previousElementSibling;
      if (sib && ownText(sib) && ownText(sib).length < 100) return ownText(sib);
      node = node.parentElement;
      if (!node) break;
      const radios = node.querySelectorAll(`input[type=radio][name="${esc(name)}"]`);
      if (radios.length > 1) {
        const clone = node.cloneNode(true);
        clone.querySelectorAll('input,label,select,textarea').forEach((n) => n.remove());
        const t = clean(clone.textContent);
        if (t && t.length < 100) return t;
      }
    }
    return humanizeName(name);
  }

  // ---------- scan ----------
  function scan() {
    const els = deepQueryAll(document, 'input, select, textarea, [contenteditable="true"], [contenteditable=""]');
    const fields = [];
    const seenRadioGroups = new Set();
    let order = 0;
    for (const el of els) {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'input' ? (el.type || 'text').toLowerCase() : tag === 'select' ? (el.multiple ? 'select-multiple' : 'select') : tag === 'textarea' ? 'textarea' : 'contenteditable';
      if (SKIP_TYPES.has(type)) continue;
      if (!isVisible(el)) continue;

      if (type === 'radio') {
        const key = (el.form ? fidOf(el.form) : 'doc') + '|' + el.name;
        if (!el.name || seenRadioGroups.has(key)) continue;
        seenRadioGroups.add(key);
        const root = el.form || el.getRootNode();
        const group = Array.from(root.querySelectorAll(`input[type=radio][name="${esc(el.name)}"]`)).filter(isVisible);
        group.forEach(fidOf);
        const label = groupLabel(el);
        const checked = group.find((r) => r.checked);
        fields.push({
          fid: fidOf(el),
          tag, type: 'radio', name: el.name, id: el.id,
          label, section: sectionFor(el),
          options: group.map((r) => ({ value: r.value, text: radioLabel(r), fid: fidOf(r) })),
          value: checked ? checked.value : '',
          required: group.some((r) => r.required),
          disabled: group.every((r) => r.disabled),
          sensitive: null,
          order: order++,
        });
        continue;
      }

      const label = labelFor(el);
      const f = {
        fid: fidOf(el),
        tag, type,
        name: el.name || el.getAttribute('name') || '',
        id: el.id || '',
        label,
        placeholder: el.getAttribute('placeholder') || '',
        section: sectionFor(el),
        required: !!el.required || el.getAttribute('aria-required') === 'true',
        disabled: !!el.disabled,
        readonly: !!el.readOnly,
        maxlength: el.maxLength > 0 ? el.maxLength : null,
        pattern: el.getAttribute('pattern') || '',
        accept: type === 'file' ? el.getAttribute('accept') || '' : undefined,
        hint: type === 'file' ? hintFor(el) : undefined,
        value: type === 'checkbox' ? !!el.checked : type === 'file' ? (el.files?.length ? el.files[0].name : '') : (el.value ?? el.textContent ?? ''),
        grid: gridOf(el) || undefined,
        sensitive: sensitiveKind(el, label),
        order: order++,
      };
      if (tag === 'select') f.options = optionList(el);
      fields.push(f);
    }
    const names = fields.map((f) => f.name || f.label).filter(Boolean).sort();
    return {
      url: location.href,
      host: location.host,
      path: location.pathname,
      title: document.title,
      fingerprint: location.host + '|' + location.pathname.replace(/\d+/g, '#') + '|' + hash(names.join('|')),
      stepHint: stepHint(),
      fields,
    };
  }

  function stepHint() {
    const t = (document.body?.innerText || document.body?.textContent || '').slice(0, 20000);
    const m = t.match(/step\s*(\d+)\s*(of|\/)\s*(\d+)/i) || t.match(/चरण\s*(\d+)\s*(\/|में से)\s*(\d+)/);
    if (m) return `Step ${m[1]} of ${m[3]}`;
    const active = document.querySelector('.active[role=tab], .nav-link.active, .step.active, .wizard .current, [aria-current="step"]');
    return active ? textOf(active).slice(0, 60) : '';
  }

  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  // ---------- fill ----------
  function nativeSetter(el, prop = 'value') {
    const proto = el instanceof el.ownerDocument.defaultView.HTMLTextAreaElement
      ? el.ownerDocument.defaultView.HTMLTextAreaElement.prototype
      : el instanceof el.ownerDocument.defaultView.HTMLSelectElement
        ? el.ownerDocument.defaultView.HTMLSelectElement.prototype
        : el.ownerDocument.defaultView.HTMLInputElement.prototype;
    return Object.getOwnPropertyDescriptor(proto, prop).set;
  }

  function fire(el, type, init = {}) {
    const win = el.ownerDocument.defaultView;
    let ev;
    if (type === 'input' || type === 'beforeinput') {
      ev = new win.InputEvent(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true, inputType: 'insertText', ...init });
    } else if (type.startsWith('key')) {
      ev = new win.KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, ...init });
    } else if (type === 'focus' || type === 'blur') {
      ev = new win.FocusEvent(type, { bubbles: false, composed: true });
    } else if (type === 'focusin' || type === 'focusout') {
      ev = new win.FocusEvent(type, { bubbles: true, composed: true });
    } else {
      ev = new win.Event(type, { bubbles: true, cancelable: false, composed: true });
    }
    el.dispatchEvent(ev);
  }

  async function typeText(el, text, opts) {
    const set = nativeSetter(el);
    const humanlike = opts.speed !== 'instant';
    el.focus?.();
    fire(el, 'focusin');
    if (humanlike) await sleep(jitter(40, 110));
    // clear what is there
    if (el.value) {
      set.call(el, '');
      fire(el, 'input', { inputType: 'deleteContentBackward' });
    }
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    const value = String(text).slice(0, max);
    if (!humanlike || value.length > 120) {
      set.call(el, value);
      fire(el, 'input', { data: value });
    } else {
      let current = '';
      const delay = opts.speed === 'fast' ? [8, 22] : [25, 60];
      for (const ch of value) {
        fire(el, 'keydown', { key: ch });
        fire(el, 'keypress', { key: ch, charCode: ch.charCodeAt(0) });
        current += ch;
        set.call(el, current);
        fire(el, 'input', { data: ch });
        fire(el, 'keyup', { key: ch });
        await sleep(jitter(delay[0], delay[1]));
      }
    }
    fire(el, 'change');
    if (humanlike) await sleep(jitter(30, 80));
    fire(el, 'keyup', { key: 'Tab' });
    el.blur?.();
    fire(el, 'focusout');
    fire(el, 'blur');
    return el.value;
  }

  function scoreOption(opt, want) {
    const w = norm(want);
    const t = norm(opt.text);
    const v = norm(opt.value);
    if (!w) return 0;
    if (t === w || v === w) return 100;
    if (t.replace(/\s/g, '') === w.replace(/\s/g, '')) return 95;
    if (t.startsWith(w) || w.startsWith(t)) return t && t.length > 1 ? 80 : 0;
    if (t.includes(w) || (t.length > 2 && w.includes(t))) return 70;
    // bilingual option text such as "Male / पुरुष"
    const parts = t.split(/\s*\/\s*|\s+-\s+/);
    if (parts.some((p) => p === w)) return 90;
    const d = levenshtein(t, w);
    const sim = 1 - d / Math.max(t.length, w.length, 1);
    return sim >= 0.8 ? Math.round(sim * 60) : 0;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m || !n) return m || n;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  function bestOption(options, wants) {
    let best = null;
    for (const want of [].concat(wants).filter(Boolean)) {
      for (const o of options) {
        if (!o.text && !o.value) continue;
        if (/^(-+\s*)?(select|choose|चुनें|चयन)/i.test(o.text) && !o.value) continue;
        const s = scoreOption(o, want);
        if (!best || s > best.score) best = { ...o, score: s };
      }
    }
    return best && best.score >= 48 ? best : null;
  }

  async function waitForOptions(sel, timeoutMs) {
    const start = Date.now();
    const real = () => Array.from(sel.options).filter((o) => o.value && !/^(-+\s*)?(select|choose|चुनें|चयन)/i.test(o.text)).length;
    while (real() === 0 && Date.now() - start < timeoutMs) await sleep(250);
    return real() > 0;
  }

  async function fillSelect(el, value, alts, opts) {
    await waitForOptions(el, opts.waitMs ?? 8000);
    const options = optionList(el);
    const pick = bestOption(options, [value, ...(alts || [])]);
    if (!pick) return { status: 'no-option', note: `No option matches "${value}"`, options: options.slice(0, 50) };
    el.focus?.();
    fire(el, 'focusin');
    await sleep(opts.speed === 'instant' ? 0 : jitter(60, 140));
    nativeSetter(el).call(el, pick.value);
    // some libraries listen on the option itself
    Array.from(el.options).forEach((o) => { o.selected = o.value === pick.value; });
    fire(el, 'input');
    fire(el, 'change');
    el.blur?.();
    fire(el, 'focusout');
    // give dependent dropdowns (district -> tehsil) time to load
    await sleep(opts.speed === 'instant' ? 0 : jitter(300, 600));
    return { status: el.value === pick.value ? 'filled' : 'rejected', picked: pick.text };
  }

  async function fillRadio(fid, value, alts, opts) {
    const first = findByFid(fid);
    if (!first) return { status: 'missing' };
    const root = first.form || first.getRootNode();
    const group = Array.from(root.querySelectorAll(`input[type=radio][name="${esc(first.name)}"]`));
    const options = group.map((r) => ({ value: r.value, text: radioLabel(r), el: r }));
    const pick = bestOption(options, [value, ...(alts || [])]);
    if (!pick) return { status: 'no-option', note: `No choice matches "${value}"` };
    if (!pick.el.checked) {
      pick.el.focus?.();
      await sleep(opts.speed === 'instant' ? 0 : jitter(50, 120));
      pick.el.click();
    }
    return { status: pick.el.checked ? 'filled' : 'rejected', picked: pick.text };
  }

  function truthy(v) {
    if (typeof v === 'boolean') return v;
    return /^(true|yes|y|1|on|checked|हाँ|हां)$/i.test(String(v).trim());
  }

  async function fillFile(el, file) {
    if (!file || !file.base64) return { status: 'skipped', note: 'No file given' };
    const win = el.ownerDocument.defaultView;
    const bin = atob(file.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const f = new win.File([bytes], file.name || 'document', { type: file.type || 'application/octet-stream' });
    const dt = new win.DataTransfer();
    dt.items.add(f);
    el.files = dt.files;
    fire(el, 'input');
    fire(el, 'change');
    return { status: el.files && el.files.length ? 'filled' : 'rejected', picked: f.name };
  }

  function formatForDateInput(v) {
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return s;
    m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return s;
  }

  function highlight(el, kind) {
    const target = el.type === 'radio' ? el.closest('div,td,fieldset,span') || el : el;
    const color = kind === 'ok' ? '#16a34a' : kind === 'warn' ? '#d97706' : '#dc2626';
    target.style.setProperty('outline', `2px solid ${color}`, 'important');
    target.style.setProperty('outline-offset', '1px', 'important');
    target.setAttribute('data-eaf-hl', kind);
  }

  function clearHighlights() {
    deepQueryAll(document, '[data-eaf-hl]').forEach((n) => {
      n.style.removeProperty('outline');
      n.style.removeProperty('outline-offset');
      n.removeAttribute('data-eaf-hl');
    });
    return true;
  }

  const undoStack = [];

  async function fill(items, opts = {}) {
    const results = [];
    const snapshot = [];
    for (const item of items) {
      const el = findByFid(item.fid);
      if (!el) { results.push({ fid: item.fid, status: 'missing' }); continue; }
      const label = labelFor(el);
      const sens = el.type === 'radio' ? null : sensitiveKind(el, label);
      if (sens) { results.push({ fid: item.fid, status: 'skipped', note: `Left for the operator (${sens})` }); continue; }
      if (el.disabled) { results.push({ fid: item.fid, status: 'skipped', note: 'Field is disabled' }); continue; }
      try {
        el.scrollIntoView?.({ block: 'center', behavior: opts.speed === 'instant' ? 'auto' : 'smooth' });
        if (opts.speed !== 'instant') await sleep(jitter(80, 180));
        let r;
        const type = (el.type || el.tagName).toLowerCase();
        snapshot.push({ fid: item.fid, type, value: type === 'checkbox' || type === 'radio' ? el.checked : el.value });
        if (el.tagName === 'SELECT') {
          r = await fillSelect(el, item.value, item.alts, opts);
        } else if (type === 'radio') {
          r = await fillRadio(item.fid, item.value, item.alts, opts);
        } else if (type === 'checkbox') {
          const want = truthy(item.value);
          if (el.checked !== want) el.click();
          r = { status: el.checked === want ? 'filled' : 'rejected' };
        } else if (type === 'file') {
          r = await fillFile(el, item.file);
        } else if (el.isContentEditable) {
          el.focus();
          el.textContent = String(item.value);
          fire(el, 'input');
          fire(el, 'change');
          el.blur();
          r = { status: 'filled' };
        } else {
          let v = item.value;
          if (type === 'date') v = formatForDateInput(v);
          const got = await typeText(el, v, opts);
          const ok = String(got) === String(v).slice(0, el.maxLength > 0 ? el.maxLength : undefined);
          r = { status: ok ? 'filled' : 'rejected', note: ok ? '' : 'The page changed or refused the value' };
          // re-check after the page's own scripts had a moment
          if (ok && opts.speed !== 'instant') {
            await sleep(120);
            if (String(el.value) !== String(got)) r = { status: 'rejected', note: 'The page reset the value' };
          }
        }
        highlight(el, r.status === 'filled' ? (item.lowConfidence ? 'warn' : 'ok') : 'bad');
        results.push({ fid: item.fid, ...r });
      } catch (e) {
        results.push({ fid: item.fid, status: 'error', note: String(e && e.message || e) });
      }
    }
    undoStack.push(snapshot);
    return results;
  }

  async function undo() {
    const snap = undoStack.pop();
    if (!snap) return false;
    for (const s of snap.reverse()) {
      const el = findByFid(s.fid);
      if (!el) continue;
      if (s.type === 'checkbox') { if (el.checked !== s.value) el.click(); continue; }
      if (s.type === 'radio') continue;
      if (s.type === 'file') continue;
      nativeSetter(el).call(el, s.value);
      fire(el, 'input');
      fire(el, 'change');
    }
    clearHighlights();
    return true;
  }

  // ---------- tags dragged from the documents ----------
  const TAG_TYPE = 'text/x-emitra-tag'; // set by lib/tags.js
  const NOT_BY_DROP = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'checkbox']);

  // The field under the pointer (or whose label is), also inside open shadow roots.
  function dropTarget(e) {
    const at = e.composedPath()[0];
    const n = at?.nodeType === 1 ? at : at?.parentElement;
    return n?.closest?.('input, select, textarea, [contenteditable="true"], [contenteditable=""]') || n?.closest?.('label')?.control || null;
  }
  const canDrop = (el) => !el.disabled && !NOT_BY_DROP.has(el.type) && (el.type === 'radio' || !sensitiveKind(el, labelFor(el)));

  function onDragOver(e) {
    if (!e.dataTransfer?.types.includes(TAG_TYPE)) return; // anything else is dragged as usual
    const el = dropTarget(e);
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = canDrop(el) ? 'copy' : 'none';
  }
  async function onDrop(e) {
    if (!e.dataTransfer?.types.includes(TAG_TYPE)) return;
    const el = dropTarget(e);
    if (!el) return;
    e.preventDefault(); // the browser would insert the text into what is already there
    e.stopPropagation();
    if (!canDrop(el)) return;
    let tag;
    try { tag = JSON.parse(e.dataTransfer.getData(TAG_TYPE)); } catch (_) { return; }
    const [r] = await fill([{ fid: fidOf(el), value: String(tag.value ?? ''), alts: tag.alts }], { speed: 'instant', waitMs: 1500 });
    if (r.status !== 'filled') {
      try { chrome.runtime.sendMessage({ type: 'eaf:dropped', note: r.note || 'This field did not take the value.' })?.catch?.(() => {}); } catch (_) { /* extension reloaded */ }
    }
  }
  window.addEventListener('dragover', onDragOver, true);
  window.addEventListener('drop', onDrop, true);

  // Put the caret in a field so the background page can send real keystrokes
  // through chrome.debugger (Input.insertText).
  function focusForTyping(fid) {
    const el = findByFid(fid);
    if (!el) return false;
    el.scrollIntoView?.({ block: 'center' });
    el.focus();
    if (typeof el.select === 'function') el.select();
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function afterTrustedTyping(fid) {
    const el = findByFid(fid);
    if (!el) return null;
    fire(el, 'change');
    el.blur();
    highlight(el, 'ok');
    return el.value;
  }

  function readValue(fid) {
    const el = findByFid(fid);
    if (!el) return null;
    return el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
  }

  // Application / acknowledgement numbers on a result page.
  function readResult() {
    const text = (document.body?.innerText || document.body?.textContent || '').replace(/\s+/g, ' ');
    const patterns = [
      /(application|acknowledg(?:e)?ment|registration|reference|request|token|receipt|transaction)\s*(?:no|number|id)\.?\s*(?:is)?\s*[:\-–]?\s*([A-Z0-9][A-Z0-9\/\-]{4,})/gi,
      /(आवेदन|पंजीकरण|रसीद|पावती)\s*(?:संख्या|क्रमांक|नंबर)\s*[:\-–]?\s*([A-Z0-9][A-Z0-9\/\-]{4,})/gi,
    ];
    const found = [];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(text)) && found.length < 10) found.push({ kind: clean(m[1]), number: m[2] });
    }
    return { url: location.href, title: document.title, found };
  }

  // ---------- watching for new steps ----------
  let lastSig = '';
  let timer = null;
  function signature() {
    try {
      const s = scan();
      return s.fields.map((f) => f.fid + ':' + f.type).join(',') + '|' + location.href;
    } catch (_) { return ''; }
  }
  function notifyIfChanged() {
    const sig = signature();
    if (sig && sig !== lastSig) {
      lastSig = sig;
      try {
        chrome.runtime?.sendMessage?.({ type: 'eaf:fields-changed', url: location.href, top: window === window.top });
      } catch (_) { /* extension reloaded */ }
    }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(notifyIfChanged, 600);
  }
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    new MutationObserver(schedule).observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'disabled'],
    });
  }
  let lastHref = location.href;
  setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; schedule(); } }, 1000);
  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);

  window.__eaf = { version: VERSION, scan, fill, undo, clearHighlights, focusForTyping, afterTrustedTyping, readValue, readResult, _internals: { labelFor, bestOption, sensitiveKind } };
})();
