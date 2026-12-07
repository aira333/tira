#!/usr/bin/env node
// Broad, table-driven conversation tests: "everything a person might say to Tira".
// Each scenario is a list of turns; a turn can check Tira's reply (regex) and,
// at the end, what was actually saved. Dates are relative to today so the suite
// never goes stale.
//
// Usage: node test/scenarios.test.js            (add --verbose to print every turn)
//        node test/scenarios.test.js "past"     (only scenarios whose name contains "past")

const assert = require('assert');

// The engine logs JSON lines; keep test output readable.
const realLog = console.log;
console.log = (...a) => {
  if (typeof a[0] === 'string' && a[0].startsWith('{')) return;
  realLog(...a);
};
console.info = () => {};
console.warn = () => {};

const { createTira, initStore, store, configurePlatform } = require('../src/engine');

const verbose = process.argv.includes('--verbose');
const only = process.argv.slice(2).find((a) => !a.startsWith('--'));

const calls = [];
const reminders = [];
configurePlatform({
  async placeCall({ phone }) {
    calls.push(phone);
    return { ok: true };
  },
  async scheduleReminder(opts) {
    reminders.push(opts);
    return { ok: true, id: `notif-${reminders.length}` };
  },
  async cancelReminder() {
    return { ok: true };
  },
});

// ── Date helpers (relative to today) ────────────────────────────────────────
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function dayOffset(n) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return d;
}
/** "November 24" */
const say = (n) => `${MONTHS[dayOffset(n).getMonth()]} ${dayOffset(n).getDate()}`;
/** "2026-11-24" */
const ymd = (n) => {
  const d = dayOffset(n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A month/day that passed `n` days ago, said without a year ("November 10"). */
const pastSay = (n) => say(-n);
const slash = (n) => `${dayOffset(n).getMonth() + 1}/${dayOffset(n).getDate()}`;

// Three upcoming appointments most scenarios start with.
const SEED = [
  ['add an appointment with doctor Smith tomorrow at 10 am'],
  ['skip the rest'],
  [`add an appointment with the dentist on ${say(3)} at 2 pm`],
  ['skip the rest'],
  [`add an appointment with doctor Lee on ${say(9)} at 4 pm`],
  ['skip the rest'],
];

// ── Harness ────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures = [];

async function saved() {
  const apts = await store.getAppointments('test-user');
  const shop = await store.getAllShoppingLists('test-user');
  const todo = await store.getAllTodoLists('test-user');
  return {
    apts: apts.map((a) => ({ date: a.date, time: a.time, who: a.doctorName, reminder: a.reminderLeadMinutes ?? null })),
    shop: Object.fromEntries(shop.map((l) => [l.storeName, (l.items || []).map((i) => (i.completed ? `${i.name}✓` : i.name))])),
    todo: Object.fromEntries(todo.map((l) => [l.listName, (l.items || []).map((i) => (i.completed ? `${i.name}✓` : i.name))])),
  };
}

/**
 * @param {string} name
 * @param {{ seed?: boolean, turns: Array<[string, RegExp?, RegExp?]>, check?: (s) => void }} spec
 *   turns: [utterance, mustMatch, mustNotMatch]
 */
async function scenario(name, spec) {
  if (only && !name.toLowerCase().includes(only.toLowerCase())) return;
  await initStore(null);
  calls.length = 0;
  reminders.length = 0;
  const tira = createTira({ userId: 'test-user' });
  const transcript = [];
  try {
    if (spec.seed) for (const [u] of SEED) await tira.turn(u);
    for (const [u, want, notWant] of spec.turns) {
      const r = await tira.turn(u);
      transcript.push(`you:  ${u}\n      tira: ${r.speech}`);
      if (want) assert.match(r.speech, want, `"${u}" → expected ${want}\n      got: "${r.speech}"`);
      if (notWant) assert.doesNotMatch(r.speech, notWant, `"${u}" → must not match ${notWant}\n      got: "${r.speech}"`);
    }
    if (spec.check) spec.check(await saved());
    passed += 1;
    if (verbose) realLog(`✅ ${name}\n      ${transcript.join('\n      ')}`);
    else realLog(`✅ ${name}`);
  } catch (e) {
    failed += 1;
    failures.push(name);
    realLog(`❌ ${name}\n   ${e.message}\n      ${transcript.join('\n      ')}`);
  }
}

const PASSED = /already passed|has passed/i;
const NOT_UNDERSTOOD = /didn't catch that|try a full request/i;
const noneSaved = (s) => assert.deepStrictEqual(s.apts, [], `nothing should be saved, got ${JSON.stringify(s.apts)}`);
const onlyApt = (date, time, who) => (s) => {
  assert.strictEqual(s.apts.length, 1, `expected 1 appointment, got ${JSON.stringify(s.apts)}`);
  assert.strictEqual(s.apts[0].date, date, `date: ${JSON.stringify(s.apts[0])}`);
  if (time) assert.strictEqual(s.apts[0].time, time, `time: ${JSON.stringify(s.apts[0])}`);
  if (who) assert.match(s.apts[0].who, who);
};

(async () => {
  // ════════════════════════════════════════════════════════════════════════
  // 1. Past dates are never booked (the bug the tester found)
  // ════════════════════════════════════════════════════════════════════════
  const pastOneShot = [
    ['month and day earlier this month', `add an appointment with doctor Smith on ${pastSay(8)} at 10 am`],
    ['ordinal date earlier this month', `add an appointment with doctor Smith on ${pastSay(8)}th`],
    ['numeric month/day', `add an appointment with doctor Smith on ${slash(-8)} at 10 am`],
    ['full date with this year', `add an appointment with doctor Smith on ${pastSay(40)}, ${dayOffset(-40).getFullYear()} at 10 am`],
    ['"schedule … for" wording', `schedule doctor Smith for ${pastSay(17)} at 9 am`],
    ['yesterday', 'add an appointment with doctor Smith yesterday at 10 am'],
    ['days ago', 'add an appointment with doctor Smith two days ago at 10 am'],
    ['last weekday', 'add an appointment with doctor Smith last Monday at 10 am'],
  ];
  for (const [label, utterance] of pastOneShot) {
    await scenario(`past (one breath): ${label} is refused`, {
      turns: [[utterance, PASSED], ['skip the rest']],
      check: noneSaved,
    });
  }

  await scenario('past: earlier time today is refused, a later time is accepted', {
    turns: [
      ['add an appointment with doctor Smith today at 12:01 am', /already past/i],
      ['11:59 pm'],
    ],
    check: (s) => {
      // 11:59 PM today is in the future unless the suite runs in the last minute of the day.
      if (s.apts.length) assert.strictEqual(s.apts[0].date, ymd(0));
    },
  });

  for (const [label, answer] of [
    ['month and day', pastSay(8)],
    ['last weekday', 'last Friday'],
    ['numeric date', slash(-8)],
    ['yesterday', 'yesterday'],
  ]) {
    await scenario(`past (step by step): "${label}" at the date question is refused`, {
      turns: [
        ['add an appointment', /who or what/i],
        ['doctor Smith', /what date/i],
        [answer, PASSED],
        ['10 am', /what date/i],
      ],
      check: noneSaved,
    });
  }

  await scenario('past: refused date, then a good date books it', {
    turns: [
      ['add an appointment with doctor Smith yesterday at 10 am', PASSED],
      ['tomorrow'],
      ['skip the rest', /added/i],
    ],
    check: onlyApt(ymd(1), '10:00', /smith/i),
  });

  await scenario('past: a past day said at the time question is refused', {
    turns: [
      ['add an appointment', /who or what/i],
      ['doctor Smith', /date/i],
      ['tomorrow', /time/i],
      ['yesterday at 3', PASSED],
    ],
    check: noneSaved,
  });

  await scenario('past: rescheduling to a past date is refused', {
    seed: true,
    turns: [[`reschedule doctor Smith to ${pastSay(8)} at 10 am`, PASSED]],
    check: (s) => assert.ok(s.apts.find((a) => /smith/i.test(a.who) && a.date === ymd(1)), 'Smith must stay tomorrow'),
  });

  await scenario('past: moving to "last Monday" is refused', {
    seed: true,
    turns: [['move doctor Lee to last Monday', PASSED]],
  });

  await scenario('past: a ride for yesterday is refused', {
    turns: [
      ['set my transport to City Cabs 617 555 0100', /saved/i],
      ['book a ride to the clinic yesterday at 10 am', PASSED],
    ],
  });

  await scenario('future: a date far ahead without a year goes to next year', {
    turns: [[`add an appointment with doctor Smith on ${say(200)} at 10 am`], ['skip the rest', /added/i]],
    check: onlyApt(ymd(200), '10:00'),
  });

  // ════════════════════════════════════════════════════════════════════════
  // 2. Adding appointments: many ways of saying it
  // ════════════════════════════════════════════════════════════════════════
  const adds = [
    ['book … next weekday', 'book an appointment with doctor Patel next Monday at 3 pm', null, '15:00', /patel/i],
    ['schedule a dentist appointment', 'schedule a dentist appointment tomorrow at 9 am', ymd(1), '09:00', /dentist/i],
    ['"I have an appointment with …"', `I have an appointment with doctor Rao on ${say(4)} at 11 am`, ymd(4), '11:00', /rao/i],
    ['haircut (service, not a doctor)', 'make an appointment for a haircut on Friday at 5 pm', null, '17:00', /haircut/i],
    ['"set up an MRI" with no word "appointment"', `set up an MRI on ${say(6)} at 8:30 am`, ymd(6), '08:30', /mri/i],
    ['"book a haircut tomorrow at 5" (bare hour means PM)', 'book a haircut tomorrow at 5', ymd(1), '17:00', /haircut/i],
    ['in N days at noon', 'add an appointment with doctor Smith in 3 days at noon', ymd(3), '12:00'],
    ['day after tomorrow', 'add an appointment with doctor Smith the day after tomorrow at 2 pm', ymd(2), '14:00'],
    ['"Dr." with p.m.', 'Add an appointment with Dr. Smith tomorrow at 2:30 p.m.', ymd(1), '14:30'],
    ['no punctuation, "2pm"', 'add appointment doctor smith tomorrow 2pm', ymd(1), '14:00'],
    ['time in words', 'add an appointment with doctor Smith tomorrow at two pm', ymd(1), '14:00'],
    ['"the 20th of December"', 'add an appointment with doctor Smith on the 20th of December at 10 am', null, '10:00'],
    ['"half past 2"', 'add an appointment with doctor Smith tomorrow at half past 2', ymd(1), '14:30'],
    ['"quarter to 11 am"', 'add an appointment with doctor Smith tomorrow at quarter to 11 am', ymd(1), '10:45'],
    ['blood test', 'add an appointment for my blood test tomorrow at 8 am', ymd(1), '08:00', /blood test/i],
  ];
  for (const [label, utterance, date, time, who] of adds) {
    await scenario(`add: ${label}`, {
      turns: [[utterance, /location|added/i, NOT_UNDERSTOOD], ['skip the rest', /added/i]],
      check: (s) => {
        assert.strictEqual(s.apts.length, 1, JSON.stringify(s.apts));
        if (date) assert.strictEqual(s.apts[0].date, date, JSON.stringify(s.apts[0]));
        assert.strictEqual(s.apts[0].time, time, JSON.stringify(s.apts[0]));
        if (who) assert.match(s.apts[0].who, who);
      },
    });
  }

  await scenario('add: "the 10th" means the next 10th', {
    turns: [['add an appointment', /who or what/i], ['doctor Smith', /date/i], ['the 10th', /time/i], ['10 am'], ['skip the rest', /added/i]],
    check: (s) => {
      assert.strictEqual(s.apts.length, 1);
      assert.strictEqual(Number(s.apts[0].date.slice(8, 10)), 10);
      assert.ok(s.apts[0].date >= ymd(0), `must be upcoming: ${s.apts[0].date}`);
    },
  });

  await scenario('add: a time given at the date question is kept', {
    turns: [
      ['add an appointment', /who or what/i],
      ['doctor Smith', /what date/i],
      ['10 am', /got the time.*what date/i],
      ['tomorrow', /10 AM/],
      ['skip the rest', /added/i],
    ],
    check: onlyApt(ymd(1), '10:00'),
  });

  await scenario('add: a bare number at the time question ("4") means 4 PM', {
    turns: [['add an appointment with doctor Smith tomorrow', /time/i], ['4', /4 PM/], ['skip the rest', /added/i]],
    check: onlyApt(ymd(1), '16:00'),
  });

  await scenario('add: full walk-through with location, duration and reminder', {
    turns: [
      ['add an appointment', /who or what/i],
      ['the eye doctor', /date/i],
      ['day after tomorrow', /time/i],
      ['2:15 pm', /location/i],
      ['Main Street clinic', /how long/i],
      ['30 minutes', /reminder/i],
      ['1 hour', /remind you 1 hour before/i],
    ],
    check: (s) => {
      onlyApt(ymd(2), '14:15', /eye doctor/i)(s);
      assert.strictEqual(reminders.length, 1);
    },
  });

  await scenario('add: a reminder said up front is kept through "skip the rest"', {
    turns: [
      ['add an appointment with doctor Smith next Monday at 3 pm with a reminder 1 day before', /location/i],
      ['skip the rest', /remind you 1 day before/i],
    ],
    check: () => assert.strictEqual(reminders.length, 1),
  });

  await scenario('add: "and remind me an hour before"', {
    turns: [
      ['add an appointment with doctor Smith tomorrow at 3 pm and remind me an hour before'],
      ['skip the rest', /remind you 1 hour before/i],
    ],
    check: onlyApt(ymd(1), '15:00'),
  });

  await scenario('add: names are capitalized when spoken back', {
    turns: [['add an appointment with doctor smith tomorrow at 10 am', /with Smith/, /with smith/]],
  });

  await scenario('add: "what time is it" mid-question is answered, not saved as the name', {
    turns: [
      ['add an appointment', /who or what/i],
      ['what time is it', /^It's .*who or what/i],
      ['doctor Smith', /date.*Smith/i],
    ],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 3. Overlaps
  // ════════════════════════════════════════════════════════════════════════
  await scenario('overlap: same time is a conflict; "yes" keeps both', {
    seed: true,
    turns: [['add an appointment with doctor Kim tomorrow at 10 am', /overlap/i], ['yes', /location/i], ['skip the rest', /added/i]],
    check: (s) => assert.strictEqual(s.apts.filter((a) => a.date === ymd(1)).length, 2),
  });
  await scenario('overlap: "no" replaces the old one', {
    seed: true,
    turns: [['add an appointment with doctor Kim tomorrow at 10 am', /overlap/i], ['no', /deleted your existing/i], ['skip the rest']],
    check: (s) => {
      const tomorrow = s.apts.filter((a) => a.date === ymd(1));
      assert.deepStrictEqual(tomorrow.map((a) => a.who.toLowerCase()), ['kim']);
    },
  });
  await scenario('overlap: a partial overlap (9:30 vs 10:00) is caught', {
    seed: true,
    turns: [['add an appointment with doctor Kim tomorrow at 9:30 am', /overlap/i]],
  });
  await scenario('overlap: back-to-back (11:00 after 10–11) is fine', {
    seed: true,
    turns: [['add an appointment with doctor Kim tomorrow at 11 am', /location/i, /overlap/i]],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 4. Asking about appointments
  // ════════════════════════════════════════════════════════════════════════
  const asks = [
    ['what appointments do I have', /3 upcoming appointments.*Doctor Smith.*the dentist.*Doctor Lee/i],
    ['do I have anything tomorrow', /^Tomorrow, .*1 appointment: Doctor Smith at 10 AM/],
    ['what do I have next week', /Doctor Lee/],
    [`am I free on ${say(3)}`, /the dentist at 2 PM/],
    ['what is my next appointment', /next appointment is with Doctor Smith on /],
    ["when's my next appointment", /next appointment is with Doctor Smith/],
    ['when is my appointment with doctor Lee', /Lee/],
    ['when is my dentist appointment', /dentist/],
    ['when do I see the dentist', /dentist/],
    ['what do I have today', /no appointments today/i],
  ];
  for (const [q, want] of asks) {
    await scenario(`ask: "${q}"`, { seed: true, turns: [[q, want, NOT_UNDERSTOOD]] });
  }
  await scenario('ask: "when is my appointment with doctor Lee" names only Lee', {
    seed: true,
    turns: [['when is my appointment with doctor Lee', /Lee/, /Smith|dentist/]],
  });
  await scenario('ask: "do I have anything tomorrow" leaves out other days', {
    seed: true,
    turns: [['do I have anything tomorrow', /Smith/, /Lee|dentist/]],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 5. Deleting appointments
  // ════════════════════════════════════════════════════════════════════════
  await scenario('delete: by doctor', {
    seed: true,
    turns: [['cancel my appointment with doctor Smith', /delete Doctor Smith.*yes or no/i], ['yes', /deleted/i]],
    check: (s) => assert.ok(!s.apts.some((a) => /smith/i.test(a.who))),
  });
  await scenario('delete: by service', {
    seed: true,
    turns: [['delete my dentist appointment', /yes or no/i], ['yes', /deleted/i]],
    check: (s) => assert.ok(!s.apts.some((a) => /dentist/i.test(a.who))),
  });
  await scenario('delete: by day ("cancel my appointment tomorrow")', {
    seed: true,
    turns: [['cancel my appointment tomorrow', /delete Doctor Smith/i], ['yes', /deleted/i]],
    check: (s) => assert.strictEqual(s.apts.length, 2),
  });
  await scenario('delete: a day with nothing on it says so', {
    seed: true,
    turns: [[`cancel my appointment on ${say(5)}`, /don't have any appointments on/i]],
    check: (s) => assert.strictEqual(s.apts.length, 3),
  });
  await scenario('delete: unknown name', {
    seed: true,
    turns: [['cancel my appointment with doctor Nobody', /don't have any appointments with Nobody/i]],
  });
  await scenario('delete: all appointments asks first, then deletes', {
    seed: true,
    turns: [['delete all my appointments', /all 3 .*yes or no/i], ['yes', /deleted 3/i], ['what appointments do I have', /no upcoming/i]],
    check: noneSaved,
  });
  await scenario('delete: all appointments, "no" keeps them', {
    seed: true,
    turns: [['delete all my appointments', /yes or no/i], ['no', /left it/i]],
    check: (s) => assert.strictEqual(s.apts.length, 3),
  });

  // ════════════════════════════════════════════════════════════════════════
  // 6. Rescheduling
  // ════════════════════════════════════════════════════════════════════════
  await scenario('reschedule: name + new date and time in one breath', {
    seed: true,
    turns: [[`reschedule my appointment with doctor Smith to ${say(5)} at 1 pm`, /just to confirm/i], ['yes', /updated/i]],
    check: (s) => assert.ok(s.apts.find((a) => /smith/i.test(a.who) && a.date === ymd(5) && a.time === '13:00')),
  });
  await scenario('reschedule: "change … to 9 am" keeps the day', {
    seed: true,
    turns: [['change my appointment with doctor Lee to 9 am', /confirm/i], ['yes', /updated/i]],
    check: (s) => assert.ok(s.apts.find((a) => /lee/i.test(a.who) && a.date === ymd(9) && a.time === '09:00')),
  });
  await scenario('reschedule: "push … to next Tuesday", then a time', {
    seed: true,
    turns: [['push my dentist appointment to next Tuesday', /new time/i], ['2 pm', /confirm/i], ['yes', /updated/i]],
  });
  await scenario('reschedule: "postpone" is understood', {
    seed: true,
    turns: [[`postpone my appointment with doctor Lee to ${say(12)} at 10 am`, /confirm/i, /no appointments on/i], ['yes', /updated/i]],
  });
  await scenario('reschedule: choose by number, refuse a past day, then accept', {
    seed: true,
    turns: [
      ['reschedule my appointment', /which appointment/i],
      ['2', /new date/i],
      ['to yesterday', PASSED],
      ['tomorrow at 5 pm', /confirm/i],
      ['yes', /updated/i],
    ],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 7. Shopping lists
  // ════════════════════════════════════════════════════════════════════════
  await scenario('shopping: "no" to "which store" uses a general grocery list', {
    turns: [['add milk to my shopping list', /which store/i], ['no', /grocery list/i], ['no'], ["what's on my grocery list", /milk/]],
    check: (s) => assert.deepStrictEqual(s.shop, { grocery: ['milk'] }),
  });
  await scenario('shopping: "grocery list" needs no store question', {
    turns: [['add bread, butter and jam to my grocery list', /added: bread, butter, jam/i, /which store/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { grocery: ['bread', 'butter', 'jam'] }),
  });
  await scenario('shopping: "put apples on my Costco list"', {
    turns: [['put apples on my Costco list', /Costco/, NOT_UNDERSTOOD]],
    check: (s) => assert.deepStrictEqual(s.shop, { Costco: ['apples'] }),
  });
  await scenario('shopping: "I bought the milk" checks it off', {
    turns: [['add milk and eggs to my Target list'], ['no'], ['I bought the milk', /checked off milk.*1 still to get/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk✓', 'eggs'] }),
  });
  await scenario('shopping: "got eggs" checks it off', {
    turns: [['add milk and eggs to my Target list'], ['no'], ['got eggs', /checked off eggs/i]],
  });
  await scenario('shopping: remove one item', {
    turns: [['add milk and eggs to my Target list'], ['no'], ['remove eggs from my Target list', /removed eggs/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk'] }),
  });
  await scenario('shopping: "undo" removes what was just added', {
    turns: [['add milk and eggs to my Target list'], ['undo', /removed milk and eggs/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: [] }),
  });
  await scenario('shopping: clear a list, "no" keeps it', {
    turns: [['add milk to my Target list'], ['no'], ['clear my Target list', /yes or no/i], ['no', /left it/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk'] }),
  });
  await scenario('shopping: delete all shopping lists (keeps to-do lists)', {
    turns: [
      ['add milk to my Target list'], ['no'],
      ['add eggs to my Walmart list'], ['no'],
      ['add call mom to my to do list'], ['no'],
      ['delete all my shopping lists', /all 2 .*shopping lists.*yes or no/i],
      ['yes', /deleted 2 lists/i],
    ],
    check: (s) => {
      assert.deepStrictEqual(s.shop, {});
      assert.deepStrictEqual(s.todo, { 'to do': ['call mom'] });
    },
  });
  await scenario('shopping: start a list and add one item at a time', {
    turns: [['start a shopping list', /which store/i], ['Target', /what items/i], ['milk', /added: milk/i], ['eggs', /added.*eggs/i], ['done', /what else/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk', 'eggs'] }),
  });
  await scenario('shopping: a question while collecting items is answered, not added', {
    turns: [['add milk to my Target list'], ["what's on my Target list", /1 item.*milk/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk'] }),
  });

  // ════════════════════════════════════════════════════════════════════════
  // 8. To-do lists
  // ════════════════════════════════════════════════════════════════════════
  await scenario('to-do: "remind me to call mom" adds a to-do', {
    turns: [['remind me to call mom', /added: call mom/i], ['no'], ['what is on my to do list', /call mom/]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['call mom'] }),
  });
  await scenario('to-do: "remind me to take out the trash" adds a to-do, not a removal', {
    turns: [['remind me to take out the trash', /added: take out the trash/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['take out the trash'] }),
  });
  await scenario('to-do: "add take out the recycling to my to do list"', {
    turns: [['add take out the recycling to my to do list', /added: take out the recycling/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['take out the recycling'] }),
  });
  await scenario('to-do: "take out milk from my Target list" still removes', {
    turns: [['add milk and eggs to my Target list'], ['no'], ['take out milk from my Target list', /removed|took|milk/i]],
    check: (s) => assert.deepStrictEqual(s.shop.Target, ['eggs']),
  });
  await scenario('to-do: empty list wording', {
    turns: [['what is on my to do list', /to do list is empty/i, /to do to do/i]],
  });
  await scenario('to-do: mark done', {
    turns: [['add call mom to my to do list'], ['no'], ['mark call mom as done', /marked call mom as done/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['call mom✓'] }),
  });
  await scenario('to-do: "I finished …"', {
    turns: [['add call mom to my to do list'], ['no'], ['I finished call mom', /marked call mom as done/i]],
  });
  await scenario('to-do: remove one', {
    turns: [['add call mom and pay bills to my to do list'], ['no'], ['remove pay bills from my to do list', /removed pay bills/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['call mom'] }),
  });
  await scenario('to-do: clear the list', {
    turns: [['add call mom to my to do list'], ['no'], ['clear my to do list', /yes or no/i], ['yes', /now empty/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': [] }),
  });

  // ════════════════════════════════════════════════════════════════════════
  // 8b. Changing saved items (tester feedback, Nov 22)
  // ════════════════════════════════════════════════════════════════════════
  await scenario('edit: "update call to call Derek" right after adding (not added as an item)', {
    turns: [['add call to my to do list', /added: call/i], ['update call to call Derek', /changed call to call Derek/i, /added/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['call Derek'] }),
  });
  await scenario('edit: "change call to call Derek" later', {
    turns: [['add call to my to do list'], ['no'], ['change call to call Derek', /changed call to call Derek/i]],
    check: (s) => assert.deepStrictEqual(s.todo, { 'to do': ['call Derek'] }),
  });
  await scenario('edit: "change milk to almond milk on my Target list"', {
    turns: [['add milk to my Target list'], ['no'], ['change milk to almond milk on my Target list', /changed milk to almond milk/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['almond milk'] }),
  });
  await scenario('edit: "replace milk with oat milk"', {
    turns: [['add milk to my Target list'], ['no'], ['replace milk with oat milk', /oat milk/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['oat milk'] }),
  });
  await scenario('edit: changing an item that is not there says so', {
    turns: [['add milk to my Target list'], ['change cheese to bread', /couldn't find cheese/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk'] }),
  });
  await scenario('edit: "remove milk" while collecting removes it (not added as an item)', {
    turns: [["add milk and eggs to my Trader Joe's list"], ['remove milk', /removed milk/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { "Trader Joe's": ['eggs'] }),
  });
  await scenario('edit: "delete eggs and bananas" with no list named', {
    turns: [["add milk, eggs, bananas to my Trader Joe's list"], ['no'], ['delete eggs and bananas', /removed eggs and bananas/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { "Trader Joe's": ['milk'] }),
  });
  await scenario('edit: removing an item that is not there says so', {
    turns: [['add milk to my Target list'], ['no'], ['remove cheese', /couldn't find cheese/i]],
    check: (s) => assert.deepStrictEqual(s.shop, { Target: ['milk'] }),
  });
  await scenario('edit: "change my appointment … to 9 am" is still a reschedule', {
    seed: true,
    turns: [['change my appointment with doctor Lee to 9 am', /confirm/i, /changed/i]],
  });

  await scenario('ride contact: "update WTA number to 248-854-1137"', {
    turns: [
      ['set my transport to WTA', /phone number/i],
      ['800 1234567', /saved WTA/i],
      ['update WTA number to 248-854-1137', /WTA's number is now 248 854 1137/i],
      ['what is my ride number', /WTA at 248 854 1137/i],
      ['request a ride to the library tomorrow at 10 am', /say yes/i],
      ['yes'],
    ],
    check: () => assert.deepStrictEqual(calls, ['+12488541137']),
  });
  await scenario('ride contact: "update my ride number to …" keeps the name', {
    turns: [['set my transport to WTA 800 123 4567'], ['update my ride number to 248 854 1137', /WTA's number is now/i]],
  });
  await scenario('ride contact: "change my ride service to City Cabs …"', {
    turns: [['set my transport to WTA 800 123 4567'], ['change my ride service to City Cabs 617 555 0100', /saved City Cabs/i], ['what is my transport', /City Cabs at 617 555 0100/i]],
  });
  await scenario('ride contact: a short number is refused', {
    turns: [['set my transport to WTA 800 123 4567'], ['update WTA number to 12345', /all ten digits/i]],
  });
  await scenario('ride contact: "change my phone number" is the rider\'s own number', {
    turns: [['set my transport to WTA 800 123 4567'], ['change my phone number to 617 555 0199', /your phone number/i], ['what is my ride number', /WTA at 800 123 4567/i]],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 9. Rides
  // ════════════════════════════════════════════════════════════════════════
  await scenario('ride: when said before the place ("for tomorrow at 10 am to the clinic")', {
    turns: [
      ['set my transport to City Cabs 617 555 0100', /saved City Cabs/i],
      ['book a ride for tomorrow at 10 am to the clinic', /the clinic .* at 10:00 AM.*say yes/i],
      ['yes'],
    ],
    check: () => assert.deepStrictEqual(calls, ['+16175550100']),
  });
  await scenario('ride: asks for the transport service first if none is saved', {
    turns: [['I need a ride', /transport service/i]],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 10. Profile, settings and small talk
  // ════════════════════════════════════════════════════════════════════════
  await scenario('profile: set, change and ask name', {
    turns: [['my name is Priya', /Priya/], ['change my name to Anu', /Anu/], ['what is my name', /Anu/]],
  });
  await scenario('profile: "call me Sam" then hello', {
    turns: [['call me Sam', /Sam/], ['hello', /Hi Sam/]],
  });
  await scenario('profile: forget my name', { turns: [['forget my name', /cleared your name/i]] });
  await scenario('settings: "speak less" → brief', { turns: [['speak less', /brief/i]] });
  await scenario('settings: "talk more" → detailed', { turns: [['talk more', /detailed/i]] });

  const smallTalk = [
    ['help', /appointments.*MRI|haircut/i],
    ['what can you do', /appointments/i],
    ['what time is it', /^It's \d/],
    ["what's today's date", /^Today is \w+day/],
    ['what day is it', /^Today is \w+day/],
    ['thanks', /welcome/i],
    ['hi', /how can I help/i],
    ["what's my day", /Today is/],
    ['blah blah', NOT_UNDERSTOOD],
  ];
  for (const [u, want] of smallTalk) {
    await scenario(`talk: "${u}"`, { turns: [[u, want]] });
  }
  await scenario('talk: "goodbye" ends the session', {
    turns: [['goodbye', /goodbye/i]],
  });
  await scenario('talk: "stop" mid-question cancels it', {
    turns: [['add an appointment', /who or what/i], ['stop', /cancelled/i]],
  });

  // ════════════════════════════════════════════════════════════════════════
  // 11. Wake word
  // ════════════════════════════════════════════════════════════════════════
  await scenario('wake word: "hey Tira, …"', {
    turns: [['hey tira, add milk to my Target list', /added: milk/i]],
  });
  await scenario('wake word: said twice ("Tira Tira add eggs …")', {
    turns: [['tira tira add eggs to my Target list', /added: eggs/i]],
  });
  await scenario('wake word: alone', { turns: [['Tira', /listening/i]] });

  realLog(`\n${passed} passed, ${failed} failed${failures.length ? `\nFailed: ${failures.join(' | ')}` : ''}`);
  process.exit(failed ? 1 : 0);
})();
