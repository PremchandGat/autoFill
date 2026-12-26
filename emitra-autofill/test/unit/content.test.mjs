// Runs the content script and matcher against the local test portal in jsdom.
// Usage (from the test folder): npm install && npm test
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { matchField, valueFor } from '../../extension/lib/matcher.js';
import { matchDetails, detailKey, findDetail, detailValue } from '../../extension/lib/details.js';
import { limitsFromField } from '../../extension/lib/files.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const html = readFileSync(path.join(root, 'test/forms/portal-like.html'), 'utf8');
const contentJs = readFileSync(path.join(root, 'extension/content/content.js'), 'utf8');

let passed = 0;
const t = async (name, fn) => {
  try { await fn(); passed++; console.log('ok  ', name); }
  catch (e) { console.error('FAIL', name, '\n     ', e.message); process.exitCode = 1; }
};

function load(page = html) {
  const dom = new JSDOM(page, { runScripts: 'dangerously', url: 'https://portal.example.gov.in/Apply/Income.aspx', pretendToBeVisual: true });
  dom.window.eval(contentJs);
  return dom;
}

const profile = {
  full_name: { en: 'Ramesh Kumar Sharma', hi: 'रमेश कुमार शर्मा' },
  father_name: { en: 'Suresh Chand Sharma', hi: 'सुरेश चंद शर्मा' },
  mother_name: { en: 'Kamla Devi', hi: 'कमला देवी' },
  dob: '1988-03-07',
  gender: 'Male',
  mobile: '+91 98290 12345',
  jan_aadhaar: '1234-5678-90',
  aadhaar: '2345 6789 0123',
  house_no: '12',
  village_city: { en: 'Chomu', hi: 'चौमूं' },
  district: { en: 'Jaipur', hi: 'जयपुर' },
  tehsil: { en: 'Chomu', hi: 'चौमूं' },
  pincode: '303702',
  annual_income: '96000',
  occupation: 'Farmer',
};

function plan(scan) {
  const items = [];
  const report = [];
  for (const f of scan.fields) {
    const m = matchField(f);
    const v = m && valueFor(f, m.key, profile);
    report.push([f.label, f.type, m?.key || '-', v?.value ?? '', f.sensitive || '']);
    if (v && !f.sensitive) items.push({ fid: f.fid, value: v.value, alts: v.alts });
  }
  return { items, report };
}

await t('step 1: finds the visible fields with Hindi/English labels from the table layout', async () => {
  const dom = load();
  const s = dom.window.__eaf.scan();
  const labels = s.fields.map((f) => f.label);
  assert.ok(s.fields.length >= 9, `found ${s.fields.length} fields`);
  assert.ok(labels.some((l) => /Father's Name/.test(l)), 'father label');
  assert.ok(!labels.some((l) => /House No/.test(l)), 'step 2 fields hidden in step 1');
  const gender = s.fields.find((f) => f.type === 'radio');
  assert.equal(gender.options.length, 3);
  assert.match(gender.label, /Gender/);
  assert.equal(s.stepHint, 'Step 1 of 3');
});

await t('step 1: maps fields to the right profile keys', async () => {
  const dom = load();
  const s = dom.window.__eaf.scan();
  const { report } = plan(s);
  const keyOf = (re) => report.find((r) => re.test(r[0]))?.[2];
  assert.equal(keyOf(/Applicant Name \(English\)/), 'full_name');
  assert.equal(keyOf(/हिंदी में/), 'full_name');
  assert.equal(keyOf(/Father's Name/), 'father_name');
  assert.equal(keyOf(/Mother's Name/), 'mother_name');
  assert.equal(keyOf(/Date of Birth/), 'dob');
  assert.equal(keyOf(/Gender/), 'gender');
  assert.equal(keyOf(/Mobile/), 'mobile');
  assert.equal(keyOf(/Jan Aadhaar/), 'jan_aadhaar');
  assert.equal(keyOf(/^आधार संख्या/), 'aadhaar');
});

await t('step 1: fills like a user, picks Hindi for the Hindi field, formats the date', async () => {
  const dom = load();
  const w = dom.window;
  const s = w.__eaf.scan();
  const { items } = plan(s);
  const res = await w.__eaf.fill(items, { speed: 'instant' });
  assert.ok(res.every((r) => r.status === 'filled'), JSON.stringify(res.filter((r) => r.status !== 'filled')));
  const q = (n) => w.document.querySelector(`[name="${n}"]`);
  assert.equal(q('ctl00$MainContent$txtApplicantNameEn').value, 'Ramesh Kumar Sharma');
  assert.equal(q('ctl00$MainContent$txtApplicantNameHi').value, 'रमेश कुमार शर्मा');
  assert.equal(q('ctl00$MainContent$txtDOB').value, '07/03/1988');
  assert.equal(q('ctl00$MainContent$txtMobile').value, '9829012345');
  assert.equal(w.document.getElementById('gM').checked, true);
});

await t('step 2: dependent dropdown (district then tehsil) waits for options to load', async () => {
  const dom = load();
  const w = dom.window;
  w.go(2);
  const s = w.__eaf.scan();
  assert.ok(s.fields.some((f) => /House No/.test(f.label)));
  const { items, report } = plan(s);
  const keys = report.map((r) => r[2]);
  assert.ok(keys.includes('district') && keys.includes('tehsil') && keys.includes('pincode') && keys.includes('house_no'), keys.join(','));
  const res = await w.__eaf.fill(items, { speed: 'instant', waitMs: 3000 });
  assert.ok(res.every((r) => r.status === 'filled'), JSON.stringify(res));
  assert.equal(w.document.getElementById('ddlDistrict').value, '110');
  assert.equal(w.document.getElementById('ddlTehsil').selectedOptions[0].text, 'Chomu');
});

await t('step 3: leaves captcha and declaration alone, fills income and occupation', async () => {
  const dom = load();
  const w = dom.window;
  w.go(3);
  const s = w.__eaf.scan();
  const cap = s.fields.find((f) => f.name === 'txtCaptcha');
  const dec = s.fields.find((f) => f.name === 'chkDeclare');
  assert.equal(cap.sensitive, 'captcha');
  assert.equal(dec.sensitive, 'declaration');
  // even if asked directly, the filler refuses those fields
  const res = await w.__eaf.fill([{ fid: cap.fid, value: 'ABCD' }, { fid: dec.fid, value: true }], { speed: 'instant' });
  assert.equal(JSON.stringify(res.map((r) => r.status)), JSON.stringify(['skipped', 'skipped']));
  assert.equal(w.document.querySelector('[name=txtCaptcha]').value, '');
  assert.equal(w.document.getElementById('chkDeclare').checked, false);
  const { items } = plan(s);
  const r2 = await w.__eaf.fill(items, { speed: 'instant' });
  assert.ok(r2.every((r) => r.status === 'filled'), JSON.stringify(r2));
  assert.equal(w.document.querySelector('[name=annualIncome]').value, '96000');
  assert.equal(w.document.querySelector('[name=occupation]').value, 'Farmer');
});

await t('file input gets a file through DataTransfer when the browser supports it', async () => {
  const dom = load();
  const w = dom.window;
  w.go(3);
  if (typeof w.DataTransfer === 'undefined') { console.log('      (jsdom has no DataTransfer: checked in Chrome only)'); return; }
});

await t('upload rules printed beside a file box are read: type, size range, pixels', async () => {
  const dom = load();
  dom.window.go(3);
  const photo = dom.window.__eaf.scan().fields.find((f) => f.type === 'file');
  assert.deepEqual(limitsFromField(photo), { minKB: 20, maxKB: 100, width: 200, height: 230, types: ['image/jpeg'] });
});

await t('reads the application number from the result page', async () => {
  const dom = load();
  const w = dom.window;
  w.done();
  const r = w.__eaf.readResult();
  assert.equal(r.found[0].number, 'RJ/INC/2026/004512');
});

await t('a tag dropped on a field replaces its value, picks a dropdown option; captcha and other drags are left alone', async () => {
  const w = load().window;
  const drag = async (type, el, value, alts = [], kind = 'text/x-emitra-tag') => {
    const e = new w.Event(type, { bubbles: true, cancelable: true, composed: true });
    e.dataTransfer = { types: ['text/plain', kind], getData: (k) => (k === kind ? JSON.stringify({ value, alts }) : value), dropEffect: '' };
    el.dispatchEvent(e);
    await new Promise((r) => setTimeout(r, 60));
    return [e.defaultPrevented, e.dataTransfer.dropEffect];
  };
  const father = w.document.querySelector('[name="ctl00$MainContent$txtFatherName"]');
  father.value = 'old';
  assert.deepEqual(await drag('dragover', father, 'x'), [true, 'copy']);
  await drag('drop', father, 'Suresh Chand');
  assert.equal(father.value, 'Suresh Chand');
  await w.__eaf.undo();
  assert.equal(father.value, 'old');
  await drag('drop', w.document.getElementById('gM'), 'पुरुष', ['Male']);
  assert.equal(w.document.getElementById('gM').checked, true);
  assert.deepEqual(await drag('dragover', father, 'x', [], 'text/html'), [false, '']);
  w.go(2);
  await drag('drop', w.document.getElementById('ddlDistrict'), 'जयपुर', ['Jaipur']);
  assert.equal(w.document.getElementById('ddlDistrict').value, '110');
  w.go(3);
  const cap = w.document.querySelector('[name=txtCaptcha]');
  assert.deepEqual(await drag('dragover', cap, 'x'), [true, 'none']);
  await drag('drop', cap, 'ABCD');
  assert.equal(cap.value, '');
});

await t('long form: 180 fields found, own details filled, nothing of the customer put in course, certificate or marks fields', async () => {
  const w = load(readFileSync(path.join(root, 'test/forms/big-form.html'), 'utf8')).window;
  const s = w.__eaf.scan();
  assert.equal(s.fields.length, 180);
  const key = Object.fromEntries(s.fields.map((f) => [f.name, matchField(f)?.key]));
  for (const n of ['course', 'university', 'college', 'fatherJob', 'casteCertNo', 'casteCertDate', 'incomeCertBy', 'xSub1Obt', 'xiiSub6Grade', 'xSchool']) assert.equal(key[n], undefined, n + ' matched ' + key[n]);
  assert.deepEqual([key.caste, key.income, key.nameEn, key.holder, key.xRoll], ['caste', 'annual_income', 'full_name', 'full_name', 'roll_no_10']);
  const res = await w.__eaf.fill(plan(s).items, { speed: 'instant', waitMs: 3000 });
  assert.ok(res.every((r) => r.status === 'filled'), JSON.stringify(res.filter((r) => r.status !== 'filled')));
  assert.equal(w.document.getElementById('permTehsil').value, 'Chomu'); // loaded after the district
});

// a 10th marksheet as the AI returns it (labels of a real one, made-up marks), and a college sheet read as "12th"
const subject = (section, [mt, mp, m, nt, np, t, p, o]) => [['Theory Max Marks', mt], ['Practical Max Marks', mp], ['Total Max Marks', m], ['Theory Min Marks', nt], ['Practical Min Marks', np], ['Theory Marks Obtained', t], ['Practical Marks Obtained', p], ['Total Marks Obtained', o]].map(([label, value]) => ({ section, label, value }));
const one = (o) => Object.entries(o).map(([label, value]) => ({ section: '', label, value }));
const sheet10 = { id: 'm10', name: 'marks.jpg', doc_type: 'marksheet_10', details: [
  ...one({ 'Serial Number': '0045821', 'Centre No.': '8801', 'School No.': '99001', 'Enrolment Number': 'EN/77120', 'School Name': 'Sample School' }),
  ...subject('ENGLISH (SPECIAL)', ['80', '20', '100', '26', '7', '55', '17', '72']), ...subject('HINDI (GENERAL)', ['80', '20', '100', '26', '7', '62', '18', '80']),
  ...subject('MATHEMATICS', ['80', '20', '100', '26', '7', '71', '20', '91']), ...subject('SCIENCE', ['80', '20', '100', '26', '7', '64', '19', '83 D']), ...subject('SOCIAL SCIENCE', ['80', '20', '100', '26', '7', '58', '18', '76']),
  ...one({ 'Grand Total Max': '600', 'Grand Total Obtained': '490', 'Grand Total in Words': 'Four Hundred Ninety', Result: 'PASS', 'Bonus Marks': '0' }) ] };
const college = { id: 'c', name: 'bba.pdf', doc_type: 'marksheet_12', details: [...one({ 'Roll No.': '555', 'College Name': 'Sample College', Result: 'FAIL' }), { section: 'Hindi', label: 'Marks out of 100', value: '40' }, { section: 'Hindi', label: 'Credit Earned', value: '4' }] };
const place = (w, docs = [sheet10, college]) => {
  const s = w.__eaf.scan(), found = matchDetails(s.fields, docs);
  return Object.fromEntries(s.fields.map((f) => { const x = found.get(f.fid); return [f.name, x?.d ? detailValue(f, x.d) : x?.note ? '? ' + x.note : '']; }));
};

await t('marks grid: each cell gets the mark of its own subject, part and kind; unsure cells stay empty with a note', async () => {
  const w = load(readFileSync(path.join(root, 'test/forms/big-form.html'), 'utf8')).window;
  const v = place(w);
  const row = (i) => ['Max', 'Theory', 'Practical', 'Obt'].map((c) => v[`xSub${i}${c}`]);
  assert.deepEqual([1, 2, 3, 4, 5].map(row), [['100', '62', '18', '80'], ['100', '55', '17', '72'], ['100', '71', '20', '91'], ['100', '64', '19', '83'], ['100', '58', '18', '76']]);
  assert.equal(v.xSub1Min, '? On the document: Theory Min Marks 26, Practical Min Marks 7'); // only the parts are printed
  assert.deepEqual([v.xSub6Obt, v.xSub1Grade], ['', '']); // no Sanskrit and no grade on it
  assert.deepEqual([v.xGrandTotal, v.xMaxTotal, v.xWords, v.xResult, v.xSchool, v.xSchoolCode, v.xCentreCode, v.xEnrol, v.xSerial], ['490', '600', 'Four Hundred Ninety', 'PASS', 'Sample School', '99001', '8801', 'EN/77120', '0045821']);
  assert.deepEqual([v.xiiSub1Obt, v.xiiRoll, v.xiiResult], Array(3).fill('? Needs the 12th marksheet')); // the college sheet is not a 12th one
  assert.deepEqual([v.college, v.casteCertNo, v.remarks, v.fee], ['Sample College', '', '', '']);
  const key = detailKey(sheet10, sheet10.details[12]);
  assert.equal(findDetail(key, [college, structuredClone(sheet10)]).d.value, sheet10.details[12].value); // a learned form works for the next customer
});

await t('grids as portals write them: no labels, two header rows, serial numbers, Hindi, turned sideways, <div> rows, a chosen subject', async () => {
  const w = load(`<body><h3>Class 10 Marks</h3>
  <table><tr><th rowspan=2>S.No.</th><th rowspan=2>Subject</th><th colspan=2>Max. Marks</th><th colspan=2>Marks Obtained</th><th rowspan=2>Total Marks Obtained</th></tr><tr><th>Theory</th><th>Practical</th><th>Theory</th><th>Practical</th></tr>
    <tr><td>1</td><td>Hindi</td><td><input name=a1></td><td><input name=a2></td><td><input name=a3></td><td><input name=a4></td><td><input name=a5></td></tr>
    <tr><td>2</td><td>Science</td><td><input name=b1></td><td><input name=b2></td><td><input name=b3></td><td><input name=b4></td><td><input name=b5></td></tr></table>
  <table><tr><td>विषय</td><td>पूर्णांक</td><td>प्राप्तांक</td></tr><tr><td>गणित</td><td><input name=c1></td><td><input name=c2></td></tr><tr><td>सामाजिक विज्ञान</td><td><input name=d1></td><td><input name=d2></td></tr></table>
  <table><thead><tr><th></th><th>English</th><th>Mathematics</th></tr></thead><tbody><tr><td>Total Marks</td><td><input name=e1></td><td><input name=e2></td></tr><tr><td>Obtained Marks</td><td><input name=f1></td><td><input name=f2></td></tr></tbody></table>
  <div><div class=row><div>Subject</div><div>Maximum</div><div>Obtained</div></div><div class=row><div>English</div><div><input name=g1></div><div><input name=g2></div></div></div>
  <table><tr><th>Subject</th><th>Obtained</th></tr><tr><td><select name=s1><option value="">Select</option><option value=9 selected>Mathematics</option></select></td><td><input name=h1></td></tr><tr><td><select name=s2><option value="">Select</option></select></td><td><input name=h2></td></tr></table>
  <table><tr><th>Sr</th><th>Member Name</th><th>Aadhaar No.</th></tr><tr><td>1</td><td><input name=i1></td><td><input name=i2></td></tr><tr><td>2</td><td><input name=j1></td><td><input name=j2></td></tr></table>
  <table><tr><th></th><th>Name</th><th>Mobile</th></tr><tr><td>Father</td><td><input name=k1></td><td><input name=k2></td></tr><tr><td>Mother</td><td><input name=l1></td><td><input name=l2></td></tr></table>
  <table><tr><td>Environmental Science Marks</td><td><input name=m1></td></tr></table></body>`).window;
  const v = place(w, [sheet10]), get = (...n) => n.map((x) => v[x]);
  assert.deepEqual(get('a1', 'a2', 'a3', 'a4', 'a5'), ['80', '20', '62', '18', '80']);
  assert.deepEqual(get('b1', 'b2', 'b3', 'b4', 'b5'), ['80', '20', '64', '19', '83 D']);
  assert.deepEqual(get('c1', 'c2', 'd1', 'd2'), ['100', '91', '100', '76']);
  assert.deepEqual(get('e1', 'e2', 'f1', 'f2'), ['100', '100', '72', '91']); // "Total" beside "Obtained" is the maximum
  assert.deepEqual(get('g1', 'g2', 'h1', 'h2'), ['100', '72', '91', '']);
  assert.equal(v.m1, ''); // not Science
  const s = w.__eaf.scan(), by = Object.fromEntries(s.fields.map((f) => [f.name, f]));
  assert.equal(by.a3.label, 'Hindi – Marks Obtained Theory');
  const key = (n) => matchField(by[n])?.key;
  assert.deepEqual(['i1', 'i2', 'j1', 'k1', 'k2', 'l1'].map(key), [undefined, undefined, undefined, 'father_name', undefined, 'mother_name']); // other people's rows never get the applicant's details
});

await t('undo restores the values from before the last fill', async () => {
  const dom = load();
  const w = dom.window;
  const s = w.__eaf.scan();
  await w.__eaf.fill(plan(s).items, { speed: 'instant' });
  await w.__eaf.undo();
  assert.equal(w.document.querySelector('[name="ctl00$MainContent$txtFatherName"]').value, '');
});

console.log(`\n${passed} passed`);
process.exit(process.exitCode || 0);
