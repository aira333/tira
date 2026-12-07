// src/engine/subject.js
// Who or what an appointment is with: a doctor ("Dr. Smith"), a test ("MRI"),
// or a service ("the hairdresser"). Audio Buddy assumed every appointment was
// with a doctor; Tira supports all three.

/** Tests and procedures: spoken as "your MRI appointment". */
const PROCEDURES = [
  'mri', 'ct scan', 'ct', 'cat scan', 'x-ray', 'x ray', 'xray', 'ultrasound', 'scan', 'mammogram',
  'blood test', 'blood work', 'bloodwork', 'lab work', 'lab test', 'ekg', 'ecg', 'colonoscopy',
  'vaccine', 'vaccination', 'flu shot', 'covid shot', 'booster', 'eye exam', 'hearing test',
  'physical', 'checkup', 'check-up', 'check up', 'ot', 'pt', 'occupational therapy',
  'physical therapy', 'physio', 'physiotherapy', 'therapy', 'dialysis', 'infusion', 'surgery',
  'dental cleaning', 'cleaning', 'haircut', 'massage',
];

/** People and places that aren't doctors: spoken as "the hairdresser". */
const SERVICES = [
  'hairdresser', 'hair dresser', 'barber', 'salon', 'dentist', 'orthodontist', 'optometrist',
  'optician', 'eye doctor', 'therapist', 'counselor', 'counsellor', 'psychologist',
  'psychiatrist', 'physiotherapist', 'chiropractor', 'podiatrist', 'dermatologist',
  'cardiologist', 'pharmacist', 'pharmacy', 'nurse', 'clinic', 'hospital', 'lab', 'vet',
  'veterinarian', 'lawyer', 'accountant', 'bank', 'mechanic', 'nail salon', 'spa', 'gym',
  'trainer', 'tutor', 'caseworker', 'social worker', 'case manager',
];

const ACRONYM = /^[A-Za-z]{2,4}$/;

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 'doctor' | 'procedure' | 'service' */
function subjectKind(name) {
  const n = norm(name);
  if (!n) return 'doctor';
  if (PROCEDURES.some((p) => n === p || n.endsWith(` ${p}`) || n.startsWith(`${p} `))) return 'procedure';
  if (SERVICES.some((p) => n === p || n.endsWith(` ${p}`) || n.startsWith(`${p} `))) return 'service';
  return 'doctor';
}

function titleCase(s) {
  return String(s || '')
    .split(' ')
    .map((w) => (ACRONYM.test(w) && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Upper-case short medical acronyms people say as letters (MRI, CT, OT, PT, EKG). */
function fixAcronyms(s) {
  return String(s || '').replace(/\b(mri|ct|ot|pt|ekg|ecg|er)\b/gi, (m) => m.toUpperCase());
}

/**
 * Label for screens: "Dr. Smith", "MRI", "Hairdresser".
 */
function subjectLabel(name) {
  const raw = fixAcronyms(String(name || '').trim());
  if (!raw) return 'Appointment';
  const kind = subjectKind(raw);
  if (kind !== 'doctor') return titleCase(raw);
  if (/^(dr\.?|doctor)\b/i.test(raw)) return titleCase(raw.replace(/^doctor\b/i, 'Dr.'));
  return `Dr. ${titleCase(raw)}`;
}

/**
 * Phrase for speech after "appointment": "with Doctor Smith", "for your MRI", "with the hairdresser".
 */
function subjectPhrase(name) {
  const raw = fixAcronyms(String(name || '').trim());
  const kind = subjectKind(raw);
  if (kind === 'procedure') return `for your ${raw}`;
  if (kind === 'service') return `with the ${raw.replace(/^the\s+/i, '')}`;
  return `with ${raw}`;
}

/**
 * Clean a spoken answer to "Who or what is the appointment with?".
 * "it is a hairdresser" → "hairdresser", "an MRI" → "MRI", "with the dentist" → "dentist".
 */
function cleanSubjectAnswer(text) {
  let s = String(text || '').replace(/[.!?]+$/g, '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 3; i += 1) {
    s = s
      .replace(/^(?:it(?:'s| is)?|its|that(?:'s| is)|this is|it will be|it'll be|i have|i've got)\s+/i, '')
      .replace(/^(?:an?|the|my|our|with|for|at|to see|see)\s+/i, '')
      .replace(/^(?:appointment|appointments)\s+(?:with|for|at)\s+/i, '')
      .trim();
  }
  s = s.replace(/\s+(?:appointment|appointments|visit)$/i, '').trim();
  return fixAcronyms(s);
}

/**
 * Pull the subject out of a full request.
 * "add an MRI appointment on November 20" → "MRI"
 * "add an appointment with the hairdresser on Nov 25" → "hairdresser"
 * "schedule my dentist appointment tomorrow" → "dentist"
 */
function extractAppointmentSubject(text) {
  const t = String(text || '');
  const stop =
    '(?=\\s+(?:on|at|for|this|next|tomorrow|today|tonight|in|from|by|every|\\d)\\b|[,.!?]|$)';
  const before = t.match(
    new RegExp(
      `\\b(?:add|make|book|schedule|set up|create|put in|have|got)\\s+(?:(?:a|an|my|the)\\s+)?(?:new\\s+)?([A-Za-z][A-Za-z' -]{0,40}?)\\s+(?:appointment|appt|visit)\\b`,
      'i',
    ),
  );
  if (before) {
    const cand = cleanSubjectAnswer(before[1]);
    if (cand && !/^(an?|my|the|new|doctor'?s?|dr'?s?|medical|doctor appointment)$/i.test(cand)) return cand;
  }
  // "set up an MRI on Friday", "book a haircut tomorrow" (no word "appointment").
  const bare = t.match(
    new RegExp(`\\b(?:add|make|book|schedule|set up|create)\\s+(?:(?:a|an|my|the)\\s+)?([A-Za-z][A-Za-z' -]{0,30}?)${stop}`, 'i'),
  );
  if (bare) {
    const cand = cleanSubjectAnswer(bare[1]);
    if (cand && subjectKind(cand) !== 'doctor') return cand;
  }
  const after = t.match(
    new RegExp(`\\bappointment\\s+(?:with|for|at)\\s+(?:(?:the|my|an?|our)\\s+)?([A-Za-z][A-Za-z' -]{0,40}?)${stop}`, 'i'),
  );
  if (after) {
    const cand = cleanSubjectAnswer(after[1]);
    if (cand) return cand;
  }
  return null;
}

/** How to say the subject on its own: "Doctor Smith", "your MRI", "the dentist". */
function spokenSubject(name) {
  const n = fixAcronyms(String(name || '').trim());
  if (!n) return 'your appointment';
  const kind = subjectKind(n);
  if (kind === 'procedure') return `your ${n.replace(/^(your|my|the)\s+/i, '')}`;
  if (kind === 'service') return `the ${n.replace(/^(the|my)\s+/i, '')}`;
  const cased = n.replace(/(^|[\s'-])([a-z])/g, (m, sep, ch) => sep + ch.toUpperCase());
  return /^(dr\.?|doctor)\b/i.test(cased) ? cased.replace(/^dr\.?/i, 'Doctor') : `Doctor ${cased}`;
}

module.exports = {
  spokenSubject,
  subjectKind,
  subjectLabel,
  subjectPhrase,
  cleanSubjectAnswer,
  extractAppointmentSubject,
  fixAcronyms,
};
