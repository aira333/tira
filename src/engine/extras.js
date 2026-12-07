// src/engine/extras.js
// Phone-only skills layered in front of the Day Buddy engine:
// daily briefing, what's next, time/date, repeat, thanks.

const store = require('./store');
const brand = require('./brand');
const { parseDateAnswer } = require('./dialogue/parsers');
const { subjectKind, fixAcronyms } = require('./subject');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const BRIEFING_RE =
  /^(?:(?:good )?(?:morning|afternoon|evening)[,. ]+)?(?:what(?:'s| is) (?:my day(?: look(?:ing)? like)?|on (?:for )?today|(?:my )?(?:plan|schedule|agenda) (?:for )?today|happening today)|what do i have (?:on |going on )?today|(?:give me )?(?:my )?(?:daily )?(?:briefing|summary|rundown)|how(?:'s| is| does) my day(?: look(?:ing)?)?|brief me|plan my day|my day)[.?!]*$/i;
const NEXT_RE = /^(?:what(?:'s| is) next|what(?:'s| is) (?:my )?next (?:appointment|thing|up)|when(?:'s| is) my next appointment|what(?:'s| is) up next|up next)[.?!]*$/i;
const TIME_RE = /^(?:what(?:'s| is) the time|what time is it(?: now)?|tell me the time|time please|the time)[.?!]*$/i;
const DATE_RE = /^(?:what(?:'s| is) (?:the date|today'?s date|today)|what day is (?:it|today)|what(?:'s| is) the day today|today'?s date)[.?!]*$/i;
const REPEAT_RE = /^(?:repeat(?: that)?(?: please)?|say (?:that|it) again|what did you say|come again|pardon|sorry what|once more|again)[.?!]*$/i;
const THANKS_RE = /^(?:thanks?(?: you)?(?: (?:so|very) much)?|thank you(?: tira)?|thx|cheers|great|awesome|perfect)[.!]*$/i;

function partOfDay(d = new Date()) {
  const h = d.getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

function spokenDate(d = new Date()) {
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

function spokenTime(d) {
  const h = d.getHours();
  const m = d.getMinutes();
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function doctor(name) {
  const kind = subjectKind(name);
  if (kind === 'procedure') return `your ${fixAcronyms(String(name).trim())}`;
  if (kind === 'service') return `the ${String(name).trim().replace(/^the\s+/i, '')}`;
  return doctorPerson(name);
}

function doctorPerson(name) {
  const n = String(name || '').trim();
  if (!n) return 'your doctor';
  const cased = n.replace(/\b([a-z])/g, (c) => c.toUpperCase());
  return /^(dr\.?|doctor)\b/i.test(cased) ? cased : `Doctor ${cased}`;
}

function realLocation(loc) {
  const l = String(loc || '').trim();
  return l && !/^(not specified|none|no location)$/i.test(l) ? l : '';
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function listWords(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

async function upcoming(userId) {
  return store.queryAppointmentsByDateRange(userId, { fromIso: new Date().toISOString() });
}

async function pendingCounts(userId) {
  const [shopping, todos] = await Promise.all([
    store.getAllShoppingLists(userId),
    store.getAllTodoLists(userId),
  ]);
  const count = (lists) =>
    lists.reduce((n, l) => n + (l.items || []).filter((i) => !i.completed).length, 0);
  return { shopping: count(shopping), todos: count(todos) };
}

/** Spoken + structured summary of the user's day. Also used by the app's home card. */
async function buildBriefing(userId, now = new Date()) {
  const [apts, counts, profile] = await Promise.all([
    upcoming(userId),
    pendingCounts(userId),
    store.getUserProfile(userId),
  ]);
  const today = apts.filter((a) => sameDay(new Date(a.dateTime), now));
  const later = apts.filter((a) => !sameDay(new Date(a.dateTime), now));

  const name = profile?.userName ? `, ${profile.userName}` : '';
  const parts = [`Good ${partOfDay(now)}${name}. Today is ${spokenDate(now)}.`];

  if (today.length) {
    const desc = today.map((a) => {
      const loc = realLocation(a.location);
      return `${doctor(a.doctorName)} at ${spokenTime(new Date(a.dateTime))}${loc ? ` at ${loc}` : ''}`;
    });
    parts.push(`You have ${plural(today.length, 'appointment', 'appointments')} today: ${listWords(desc)}.`);
  } else {
    parts.push('You have no appointments today.');
    if (later[0]) {
      const d = new Date(later[0].dateTime);
      parts.push(`Your next one is with ${doctor(later[0].doctorName)} on ${spokenDate(d)} at ${spokenTime(d)}.`);
    }
  }

  const listBits = [];
  if (counts.todos) listBits.push(plural(counts.todos, 'to-do', 'to-dos'));
  if (counts.shopping) listBits.push(plural(counts.shopping, 'item', 'items') + ' to buy');
  if (listBits.length) parts.push(`You also have ${listWords(listBits)}.`);

  return {
    speech: `${parts.join(' ')} What would you like to do?`,
    todayAppointments: today,
    nextAppointment: apts[0] || null,
    counts,
    userName: profile?.userName || null,
  };
}

// "do I have any appointments tomorrow", "what's on Friday", "am I free next week"
const DAY_Q_RE =
  /\b(appointments?|anything|scheduled|busy|free|booked|plans?)\b|\bwhat\s+(?:do|have)\s+i\s+(?:have|got)\b|\bwhat(?:'s|s| is)\s+on\s+(?!my\b|the\b)/i;
const DAY_WORD_RE =
  /\b(today|tonight|tomorrow|this week|next week|this weekend|the weekend|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|\d{1,2}(?:st|nd|rd|th))\b/i;
const NOT_A_QUESTION_RE = /^(add|book|schedule|set|make|delete|remove|cancel|move|reschedule|change|push|postpone|bump|shift|rebook|request|call|i have an?\b|i've got|i got an?\b|i need)\b/i;

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** @returns {null | { from: Date, to: Date, label: string, single: boolean }} */
function dayRangeFor(text, now = new Date()) {
  const t = text.toLowerCase();
  const today = startOfDay(now);
  if (/\btoday\b|\btonight\b/.test(t)) return { from: today, to: addDays(today, 1), label: 'today', single: true };
  if (/\btomorrow\b/.test(t)) return { from: addDays(today, 1), to: addDays(today, 2), label: 'tomorrow', single: true };
  if (/\bthis week\b/.test(t)) {
    const end = addDays(today, 7 - today.getDay()); // through Saturday night
    return { from: today, to: addDays(end, 1), label: 'this week', single: false };
  }
  if (/\bnext week\b/.test(t)) {
    const nextMon = addDays(today, ((8 - today.getDay()) % 7) || 7);
    return { from: nextMon, to: addDays(nextMon, 7), label: 'next week', single: false };
  }
  if (/\bweekend\b/.test(t)) {
    const sat = addDays(today, (6 - today.getDay() + 7) % 7);
    return { from: sat, to: addDays(sat, 2), label: 'this weekend', single: false };
  }
  const parsed = parseDateAnswer(text);
  if (parsed?.date) {
    const [y, m, d] = parsed.date.split('-').map(Number);
    const from = new Date(y, m - 1, d);
    return { from, to: addDays(from, 1), label: null, single: true };
  }
  return null;
}

async function daySpeech(userId, range) {
  const apts = await store.queryAppointmentsByDateRange(userId, {
    fromIso: range.from.toISOString(),
    toIso: range.to.toISOString(),
  });
  const dayName = spokenDate(range.from);
  const when = range.single
    ? range.label
      ? `${range.label}, ${dayName}`
      : `on ${dayName}`
    : range.label;
  if (!apts.length) {
    return `You have no appointments ${when}. What else can I help you with?`;
  }
  const items = apts.map((a) => {
    const d = new Date(a.dateTime);
    const loc = realLocation(a.location);
    const day = range.single ? '' : ` on ${spokenDate(d)}`;
    return `${doctor(a.doctorName)}${day} at ${spokenTime(d)}${loc ? ` at ${loc}` : ''}`;
  });
  const lead = when.charAt(0).toUpperCase() + when.slice(1);
  return `${lead}, you have ${plural(apts.length, 'appointment', 'appointments')}: ${listWords(items)}. What else can I help you with?`;
}

async function nextAppointmentSpeech(userId) {
  const apts = await upcoming(userId);
  if (!apts.length) {
    return 'You have no upcoming appointments. Say add an appointment to create one.';
  }
  const a = apts[0];
  const d = new Date(a.dateTime);
  const when = sameDay(d, new Date()) ? `today at ${spokenTime(d)}` : `on ${spokenDate(d)} at ${spokenTime(d)}`;
  const loc = realLocation(a.location);
  const prep = subjectKind(a.doctorName) === 'procedure' ? 'for' : 'with';
  return `Your next appointment is ${prep} ${doctor(a.doctorName)} ${when}${loc ? ` at ${loc}` : ''}. What else can I help you with?`;
}

/**
 * Try the phone-only skills. Returns a reply, or null to fall through to the engine.
 * @param {string} text  utterance with the wake word already removed
 * @param {{ userId: string, midDialogue: boolean, lastReply: object|null }} ctx
 */
async function handleExtras(text, ctx) {
  const t = text.trim();

  // Repeat works anywhere, including mid-question.
  if (REPEAT_RE.test(t)) {
    if (!ctx.lastReply?.speech) return reply("I haven't said anything yet. What would you like to do?");
    return { ...ctx.lastReply, repeated: true };
  }

  // The rest only when Tira isn't waiting for an answer — except the clock and the
  // date, which are answered and then the open question is asked again.
  if (ctx.midDialogue) {
    const again = ctx.lastReply?.speech ? ` ${ctx.lastReply.speech}` : '';
    if (TIME_RE.test(t)) return { ...reply(`It's ${spokenTime(new Date())}.${again}`), keepsDialogue: true };
    if (DATE_RE.test(t)) {
      return { ...reply(`Today is ${spokenDate(new Date())}, ${new Date().getFullYear()}.${again}`), keepsDialogue: true };
    }
    return null;
  }

  if (BRIEFING_RE.test(t)) return reply((await buildBriefing(ctx.userId)).speech);
  if (DAY_Q_RE.test(t) && DAY_WORD_RE.test(t) && !NOT_A_QUESTION_RE.test(t) && !/\b(list|shopping|to[\s-]?do)\b/i.test(t)) {
    const range = dayRangeFor(t);
    if (range) return reply(await daySpeech(ctx.userId, range));
  }
  if (NEXT_RE.test(t)) return reply(await nextAppointmentSpeech(ctx.userId));
  if (TIME_RE.test(t)) return reply(`It's ${spokenTime(new Date())}.`);
  if (DATE_RE.test(t)) return reply(`Today is ${spokenDate(new Date())}, ${new Date().getFullYear()}.`);
  if (THANKS_RE.test(t)) return reply(`You're welcome! ${brand.displayName} is here whenever you need me.`);
  return null;
}

function reply(speech) {
  return { speech, reprompt: 'What would you like to do?', endSession: false, needsNotificationPermission: false };
}

module.exports = {
  handleExtras,
  buildBriefing,
  partOfDay,
  spokenDate,
  spokenTime,
};
