// Offline, rule-based reading of common Indian ID details from document text.
// The pretend AI of the panel tests.
// It only finds numbers and labelled values; it does not guess names.

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function guessDocType(text, fileName = '') {
  const t = (text + ' ' + fileName).toLowerCase();
  if (/jan\s*aadhaa?r|जन\s*आधार/.test(t)) return 'jan_aadhaar';
  if (/aadhaa?r|unique identification|आधार/.test(t)) return 'aadhaar';
  if (/income\s*tax\s*department|permanent\s*account\s*number|\bpan\b/.test(t)) return 'pan';
  if (/election\s*commission|elector|epic|मतदाता/.test(t)) return 'voter_id';
  if (/driving\s*licen[cs]e/.test(t)) return 'driving_licence';
  if (/ration\s*card|राशन/.test(t)) return 'ration_card';
  if (/secondary\s*examination|marks?\s*sheet|अंकतालिका|अंक\s*तालिका/.test(t)) return /senior\s*secondary|12th|xii/.test(t) ? 'marksheet_12' : 'marksheet_10';
  if (/caste\s*certificate|जाति\s*प्रमाण/.test(t)) return 'caste_certificate';
  if (/income\s*certificate|आय\s*प्रमाण/.test(t)) return 'income_certificate';
  if (/domicile|मूल\s*निवास/.test(t)) return 'domicile_certificate';
  if (/passbook|ifsc/.test(t)) return 'bank_passbook';
  if (/signature|sign\b/.test(fileName.toLowerCase())) return 'signature';
  if (/photo/.test(fileName.toLowerCase())) return 'photo';
  return 'other';
}

export function localExtract(text) {
  const t = String(text || '');
  const fields = [];
  const add = (key, value_en, confidence = 0.7, value_hi = '') => {
    if (!value_en && !value_hi) return;
    if (fields.some((f) => f.key === key)) return;
    fields.push({ key, value_en: clean(value_en), value_hi: clean(value_hi), confidence });
  };

  let m = t.match(/\b([2-9]\d{3})\s?(\d{4})\s?(\d{4})\b(?!\s?\d)/);
  if (m && /aadhaa?r|आधार|uidai|unique identification/i.test(t)) add('aadhaar', m[1] + m[2] + m[3], 0.85);

  m = t.match(/\b([A-Z]{5}\d{4}[A-Z])\b/);
  if (m) add('pan', m[1], 0.9);

  m = t.match(/(?:D\.?O\.?B|Date\s*of\s*Birth|Birth\s*Date|जन्म\s*तिथि|जन्मतिथि)\s*[:\-\/]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})/i);
  if (m) add('dob', m[1], 0.85);
  else {
    m = t.match(/(?:Year\s*of\s*Birth|जन्म\s*वर्ष)\s*[:\-]?\s*(\d{4})/i);
    if (m) add('dob', `01/01/${m[1]}`, 0.4);
  }

  if (/\bfemale\b|महिला/i.test(t)) add('gender', 'Female', 0.8);
  else if (/\bmale\b|पुरुष/i.test(t)) add('gender', 'Male', 0.8);

  m = t.match(/(?:mobile|mob|phone|मोबाइल)[^\d]{0,12}(?:\+91[\s-]?)?([6-9]\d{9})\b/i);
  if (m) add('mobile', m[1], 0.8);

  m = t.match(/(?:S\/O|Son\s*of|D\/O|Daughter\s*of|Father'?s?\s*Name)\s*[:\-,]?\s*([A-Z][A-Za-z.]+(?:[ \t]+[A-Z][A-Za-z.]+){0,3})/);
  if (m) add('father_name', m[1].replace(/\s+(Address|DOB|Date).*$/i, ''), 0.6);
  m = t.match(/(?:W\/O|Wife\s*of|Husband'?s?\s*Name)\s*[:\-,]?\s*([A-Z][A-Za-z.]+(?:[ \t]+[A-Z][A-Za-z.]+){0,3})/);
  if (m) add('husband_name', m[1], 0.6);
  m = t.match(/(?:Mother'?s?\s*Name)\s*[:\-,]?\s*([A-Z][A-Za-z.]+(?:[ \t]+[A-Z][A-Za-z.]+){0,3})/);
  if (m) add('mother_name', m[1], 0.6);

  m = t.match(/(?:PIN|Pin\s*Code|पिन)\s*[:\-]?\s*([1-9]\d{5})\b/i) || t.match(/-\s*([1-9]\d{5})\b/);
  if (m) add('pincode', m[1], 0.7);

  m = t.match(/(?:District|Dist\.?|जिला)\s*[:\-]?\s*([A-Za-z\u0900-\u097F]+(?:\s[A-Za-z\u0900-\u097F]+)?)/i);
  if (m) add('district', m[1], 0.5);

  m = t.match(/jan\s*aadhaa?r\s*(?:no\.?|id|number)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-]{7,})/i);
  if (m) add('jan_aadhaar', m[1], 0.7);

  m = t.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
  if (m) add('ifsc', m[1], 0.85);

  m = t.match(/(?:A\/?c|Account)\s*(?:No\.?|Number)\s*[:\-]?\s*(\d{9,18})\b/i);
  if (m) add('bank_account', m[1], 0.7);

  m = t.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  if (m) add('email', m[0], 0.8);

  m = t.match(/\b([A-Z]{3}\d{7})\b/);
  if (m && /election|elector|epic|मतदाता/i.test(t)) add('voter_id', m[1], 0.8);

  m = t.match(/(?:annual\s*income|वार्षिक\s*आय)[^\d]{0,30}([\d,]{4,})/i);
  if (m) add('annual_income', m[1].replace(/,/g, ''), 0.6);

  return fields;
}
