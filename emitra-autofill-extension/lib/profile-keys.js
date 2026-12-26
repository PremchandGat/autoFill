// Standard customer profile keys, how they show in the panel, and the words
// (English and Hindi) that portals use for them in field labels and names.
//
// Patterns are matched against a normalised label ("father s name", "पिता का नाम")
// and against the field's name/id split into words ("txtFatherName" -> "father name").
// The longest matching pattern wins, so "father name" beats plain "name".

export const GROUPS = [
  { id: 'personal', title: 'Personal' },
  { id: 'family', title: 'Family' },
  { id: 'contact', title: 'Contact' },
  { id: 'address', title: 'Address' },
  { id: 'ids', title: 'ID numbers' },
  { id: 'other', title: 'Education, income and bank' },
];

// bilingual: the key may hold an English and a Hindi value.
export const KEYS = [
  // personal
  { key: 'full_name', group: 'personal', label: 'Full name', bilingual: true, patterns: ['applicant name', 'name of applicant', 'candidate name', 'name of candidate', 'full name', 'beneficiary name', 'student name', 'name', 'आवेदक का नाम', 'आवेदक नाम', 'अभ्यर्थी का नाम', 'लाभार्थी का नाम', 'नाम'] },
  { key: 'first_name', group: 'personal', label: 'First name', derived: true, patterns: ['first name', 'given name', 'fname', 'प्रथम नाम', 'पहला नाम'] },
  { key: 'middle_name', group: 'personal', label: 'Middle name', derived: true, patterns: ['middle name', 'mname', 'मध्य नाम'] },
  { key: 'last_name', group: 'personal', label: 'Last name', derived: true, patterns: ['last name', 'surname', 'family name', 'lname', 'उपनाम', 'अंतिम नाम'] },
  { key: 'dob', group: 'personal', label: 'Date of birth', type: 'date', patterns: ['date of birth', 'birth date', 'dob', 'd o b', 'जन्म तिथि', 'जन्मतिथि', 'जन्म दिनांक'] },
  { key: 'age', group: 'personal', label: 'Age', derived: true, patterns: ['age', 'आयु', 'उम्र'] },
  { key: 'gender', group: 'personal', label: 'Gender', options: ['Male', 'Female', 'Transgender'], patterns: ['gender', 'sex', 'लिंग'] },
  { key: 'marital_status', group: 'personal', label: 'Marital status', options: ['Unmarried', 'Married', 'Widowed', 'Divorced'], patterns: ['marital status', 'married', 'वैवाहिक स्थिति', 'वैवाहिक'] },
  { key: 'religion', group: 'personal', label: 'Religion', patterns: ['religion', 'धर्म'] },
  { key: 'category', group: 'personal', label: 'Category', options: ['General', 'OBC', 'MBC', 'SC', 'ST', 'EWS'], patterns: ['category', 'social category', 'caste category', 'वर्ग', 'श्रेणी'] },
  { key: 'caste', group: 'personal', label: 'Caste', bilingual: true, patterns: ['caste', 'sub caste', 'जाति', 'उपजाति'] },
  { key: 'nationality', group: 'personal', label: 'Nationality', patterns: ['nationality', 'राष्ट्रीयता'] },
  { key: 'disability', group: 'personal', label: 'Disability', patterns: ['disability', 'divyang', 'handicap', 'pwd', 'दिव्यांग', 'विकलांग'] },
  // family
  { key: 'father_name', group: 'family', label: "Father's name", bilingual: true, patterns: ['father name', 'father s name', 'fathers name', 'name of father', 'f name', 'पिता का नाम', 'पिता नाम', 'पिता'] },
  { key: 'mother_name', group: 'family', label: "Mother's name", bilingual: true, patterns: ['mother name', 'mother s name', 'mothers name', 'name of mother', 'माता का नाम', 'माता नाम', 'माता'] },
  { key: 'husband_name', group: 'family', label: "Husband's name", bilingual: true, patterns: ['husband name', 'husband s name', 'पति का नाम', 'पति'] },
  { key: 'guardian_name', group: 'family', label: "Guardian's name", bilingual: true, patterns: ['guardian name', 'guardian s name', 'father husband name', 'father or husband name', 'father husband guardian', 'संरक्षक का नाम', 'अभिभावक का नाम', 'पिता पति का नाम'] },
  // contact
  { key: 'mobile', group: 'contact', label: 'Mobile', type: 'mobile', patterns: ['mobile', 'mobile no', 'mobile number', 'phone', 'contact number', 'contact no', 'मोबाइल', 'मोबाइल नंबर', 'मोबाइल संख्या', 'दूरभाष'] },
  { key: 'email', group: 'contact', label: 'Email', type: 'email', patterns: ['email', 'e mail', 'email id', 'ईमेल'] },
  // address
  { key: 'house_no', group: 'address', label: 'House no.', patterns: ['house no', 'house number', 'h no', 'plot no', 'flat no', 'मकान नंबर', 'मकान नं', 'भवन संख्या'] },
  { key: 'street', group: 'address', label: 'Street / locality', bilingual: true, patterns: ['street', 'road', 'locality', 'mohalla', 'colony', 'ward', 'गली', 'मोहल्ला', 'वार्ड', 'कॉलोनी'] },
  { key: 'village_city', group: 'address', label: 'Village / city', bilingual: true, patterns: ['village', 'city', 'town', 'village city', 'gram', 'गांव', 'ग्राम', 'शहर', 'नगर'] },
  { key: 'gram_panchayat', group: 'address', label: 'Gram panchayat', patterns: ['gram panchayat', 'panchayat', 'ग्राम पंचायत', 'पंचायत'] },
  { key: 'post_office', group: 'address', label: 'Post office', patterns: ['post office', 'post', 'डाकघर'] },
  { key: 'tehsil', group: 'address', label: 'Tehsil', bilingual: true, patterns: ['tehsil', 'tahsil', 'taluka', 'sub district', 'तहसील'] },
  { key: 'block', group: 'address', label: 'Block / panchayat samiti', patterns: ['block', 'panchayat samiti', 'पंचायत समिति', 'ब्लॉक'] },
  { key: 'district', group: 'address', label: 'District', bilingual: true, patterns: ['district', 'जिला', 'ज़िला'] },
  { key: 'state', group: 'address', label: 'State', patterns: ['state', 'राज्य'] },
  { key: 'pincode', group: 'address', label: 'PIN code', type: 'pincode', patterns: ['pin code', 'pincode', 'pin', 'postal code', 'zip', 'पिन कोड', 'पिनकोड'] },
  { key: 'address_full', group: 'address', label: 'Full address', bilingual: true, patterns: ['address', 'full address', 'permanent address', 'correspondence address', 'present address', 'residential address', 'पता', 'स्थायी पता', 'पूरा पता'] },
  // ids
  { key: 'aadhaar', group: 'ids', label: 'Aadhaar number', type: 'aadhaar', sensitive: true, patterns: ['aadhaar', 'aadhar', 'uid', 'aadhaar no', 'aadhaar number', 'आधार', 'आधार संख्या', 'आधार नंबर'] },
  { key: 'jan_aadhaar', group: 'ids', label: 'Jan Aadhaar number', patterns: ['jan aadhaar', 'jan aadhaar no', 'jan aadhaar number', 'jan aadhaar id', 'jan aadhar', 'janaadhaar', 'bhamashah', 'जन आधार', 'जन आधार संख्या', 'जन आधार नंबर', 'जनआधार', 'भामाशाह'] },
  { key: 'jan_aadhaar_member', group: 'ids', label: 'Jan Aadhaar member ID', patterns: ['member id', 'jan aadhaar member', 'सदस्य आईडी'] },
  { key: 'pan', group: 'ids', label: 'PAN', type: 'pan', patterns: ['pan', 'pan no', 'pan number', 'pan card', 'पैन'] },
  { key: 'voter_id', group: 'ids', label: 'Voter ID', patterns: ['voter id', 'epic', 'epic no', 'voter card', 'मतदाता', 'वोटर'] },
  { key: 'ration_card', group: 'ids', label: 'Ration card no.', patterns: ['ration card', 'ration no', 'राशन कार्ड'] },
  { key: 'driving_licence', group: 'ids', label: 'Driving licence no.', patterns: ['driving licence', 'driving license', 'dl no', 'ड्राइविंग लाइसेंस'] },
  // other
  { key: 'education', group: 'other', label: 'Highest education', patterns: ['qualification', 'education', 'educational qualification', 'शैक्षणिक योग्यता', 'शिक्षा', 'योग्यता'] },
  { key: 'roll_no_10', group: 'other', label: '10th roll no.', patterns: ['10th roll', 'secondary roll', 'class 10 roll', 'दसवीं रोल'] },
  { key: 'board_10', group: 'other', label: '10th board', patterns: ['10th board', 'secondary board'] },
  { key: 'year_10', group: 'other', label: '10th passing year', patterns: ['10th passing year', '10th year of passing', 'secondary passing year', 'year of passing 10'] },
  { key: 'percent_10', group: 'other', label: '10th percentage', patterns: ['10th percentage', '10th marks', 'secondary percentage'] },
  { key: 'roll_no_12', group: 'other', label: '12th roll no.', patterns: ['12th roll', 'senior secondary roll', 'class 12 roll', 'बारहवीं रोल'] },
  { key: 'percent_12', group: 'other', label: '12th percentage', patterns: ['12th percentage', '12th marks', 'senior secondary percentage'] },
  { key: 'occupation', group: 'other', label: 'Occupation', patterns: ['occupation', 'profession', 'व्यवसाय', 'पेशा'] },
  { key: 'annual_income', group: 'other', label: 'Annual income (Rs.)', type: 'number', patterns: ['annual income', 'family income', 'income', 'yearly income', 'वार्षिक आय', 'पारिवारिक आय', 'आय'] },
  { key: 'bank_account', group: 'other', label: 'Bank account no.', patterns: ['account number', 'account no', 'bank account', 'a c no', 'खाता संख्या', 'बैंक खाता'] },
  { key: 'ifsc', group: 'other', label: 'IFSC', patterns: ['ifsc', 'ifsc code', 'आईएफएससी'] },
  { key: 'bank_name', group: 'other', label: 'Bank name', patterns: ['bank name', 'name of bank', 'बैंक का नाम'] },
  { key: 'bank_branch', group: 'other', label: 'Bank branch', patterns: ['branch', 'branch name', 'शाखा'] },
  // uploads
  { key: 'photo', group: 'other', label: 'Photo (file)', file: true, patterns: ['photo', 'photograph', 'passport size', 'फोटो'] },
  { key: 'signature', group: 'other', label: 'Signature (file)', file: true, patterns: ['signature', 'sign', 'हस्ताक्षर'] },
];

export const KEY_MAP = Object.fromEntries(KEYS.map((k) => [k.key, k]));

// Words that mean the field is about someone other than the applicant even
// though it contains "name": used to stop "name" matching "Father's Name".
export const RELATION_WORDS = ['father', 'mother', 'husband', 'guardian', 'spouse', 'wife', 'nominee', 'bank', 'branch', 'school', 'college', 'institute', 'university', 'course', 'village', 'district', 'पिता', 'माता', 'पति', 'पत्नी', 'संरक्षक', 'अभिभावक', 'नामांकित', 'बैंक', 'विद्यालय', 'पाठ्यक्रम'];

// words: how upload fields name the document ("Upload caste certificate").
export const DOC_TYPES = [
  { id: 'aadhaar', label: 'Aadhaar', words: ['aadhaar', 'aadhar', 'uid', 'आधार'] },
  { id: 'jan_aadhaar', label: 'Jan Aadhaar', words: ['jan aadhaar', 'jan aadhar', 'janaadhaar', 'bhamashah', 'जन आधार'] },
  { id: 'pan', label: 'PAN card', words: ['pan card', 'pan', 'पैन'] },
  { id: 'voter_id', label: 'Voter ID', words: ['voter', 'epic', 'मतदाता'] },
  { id: 'driving_licence', label: 'Driving licence', words: ['driving', 'licence', 'license'] },
  { id: 'ration_card', label: 'Ration card', words: ['ration', 'राशन'] },
  { id: 'marksheet_10', label: '10th marksheet', words: ['10th', 'class 10', 'class x', 'secondary', 'matric', 'high school', 'दसवीं', '10वीं', 'कक्षा 10', 'माध्यमिक'] },
  { id: 'marksheet_12', label: '12th marksheet', words: ['12th', 'class 12', 'class xii', 'senior secondary', 'higher secondary', 'intermediate', 'बारहवीं', '12वीं', 'कक्षा 12', 'उच्च माध्यमिक'] },
  { id: 'marksheet_college', label: 'College marksheet', words: ['graduation', 'graduate', 'university', 'semester', 'degree', 'diploma', 'स्नातक', 'विश्वविद्यालय'] },
  { id: 'caste_certificate', label: 'Caste certificate', words: ['caste', 'जाति'] },
  { id: 'income_certificate', label: 'Income certificate', words: ['income', 'आय प्रमाण'] },
  { id: 'domicile_certificate', label: 'Domicile certificate', words: ['domicile', 'mool niwas', 'residence', 'मूल निवास'] },
  { id: 'bank_passbook', label: 'Bank passbook', words: ['passbook', 'bank', 'cheque', 'पासबुक'] },
  { id: 'photo', label: 'Photo', words: ['photo', 'photograph', 'फोटो'] },
  { id: 'signature', label: 'Signature', words: ['signature', 'हस्ताक्षर'] },
  { id: 'other', label: 'Other' },
];
