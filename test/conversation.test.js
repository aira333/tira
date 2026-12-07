#!/usr/bin/env node
// Scripted conversations against the Tira engine (Node, in-memory storage).
// Usage: npm run test:engine        (add --verbose to print every turn)

const assert = require('assert');
const {
  createTira,
  initStore,
  configurePlatform,
  stripWakeWord,
} = require('../src/engine');

const verbose = process.argv.includes('--verbose');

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

let passed = 0;
let failed = 0;

async function scenario(name, fn) {
  await initStore(null);
  calls.length = 0;
  reminders.length = 0;
  const tira = createTira({ userId: 'test-user' });
  const say = async (text) => {
    const r = await tira.turn(text);
    if (verbose) console.log(`   you:  ${text}\n   tira: ${r.speech}`);
    return r;
  };
  try {
    if (verbose) console.log(`\n▶ ${name}`);
    await fn({ tira, say });
    passed += 1;
    console.log(`✅ ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`❌ ${name}\n   ${e.message}`);
  }
}

function has(r, re) {
  assert.match(r.speech, re, `expected ${re} in: "${r.speech}"`);
}

(async () => {
  await scenario('wake word parsing', async () => {
    assert.deepStrictEqual(stripWakeWord('Tira, add milk'), { woke: true, text: 'add milk' });
    assert.deepStrictEqual(stripWakeWord('hey tira what is on my list'), {
      woke: true,
      text: 'what is on my list',
    });
    assert.deepStrictEqual(stripWakeWord('add milk'), { woke: false, text: 'add milk' });
    assert.strictEqual(stripWakeWord('Tiara.').woke, true);
  });

  await scenario('launch greets as Tira', async ({ tira }) => {
    const r = await tira.launch();
    has(r, /Welcome to Tira/);
  });

  await scenario('bare wake word asks what to do', async ({ say }) => {
    has(await say('Tira'), /listening/i);
  });

  await scenario('add appointment in one shot with reminder', async ({ say }) => {
    let r = await say('Tira, add an appointment with doctor Smith tomorrow at 2 pm');
    for (let i = 0; i < 6 && !/saved|added|scheduled|booked/i.test(r.speech); i += 1) {
      if (/location/i.test(r.speech)) r = await say('skip location');
      else if (/reminder/i.test(r.speech)) r = await say('1 hour');
      else if (/how long|duration/i.test(r.speech)) r = await say('default');
      else if (/\?/.test(r.speech)) r = await say('yes');
      else break;
    }
    has(r, /Smith/i);
    has(r, /remind you 1 hour before/i);
    assert.strictEqual(reminders.length, 1);
    const list = await say('what appointments do I have');
    has(list, /Smith/i);
  });

  await scenario('multi-turn appointment intake', async ({ say }) => {
    let r = await say('add an appointment');
    has(r, /doctor|who/i);
    r = await say('doctor Patel');
    has(r, /day|date|when/i);
  });

  await scenario('shopping list add + read', async ({ say }) => {
    let r = await say('Tira, add milk and eggs to my Target shopping list');
    for (let i = 0; i < 3 && /\?/.test(r.speech) && !/added/i.test(r.speech); i += 1) {
      r = await say('yes');
    }
    has(r, /milk/i);
    r = await say("what's on my Target shopping list");
    has(r, /milk/i);
    has(r, /eggs/i);
  });

  await scenario('to-do list add + read', async ({ say }) => {
    let r = await say('add call the pharmacy to my errands to do list');
    for (let i = 0; i < 3 && /\?/.test(r.speech) && !/added/i.test(r.speech); i += 1) {
      r = await say('yes');
    }
    r = await say("what's on my errands to do list");
    has(r, /pharmacy/i);
  });

  await scenario('name is remembered', async ({ tira, say }) => {
    await say('my name is Rohit');
    const r = await tira.launch();
    has(r, /Rohit/);
  });

  await scenario('help menu', async ({ say }) => {
    has(await say('help'), /appointments/i);
  });

  await scenario('ride: save transport then request ride dials phone', async ({ say }) => {
    let r = await say('my transport is City Rides number 617 555 0100');
    for (let i = 0; i < 3 && /\?/.test(r.speech) && !/saved/i.test(r.speech); i += 1) {
      r = await say('yes');
    }
    r = await say('request a ride to the library tomorrow at 10 am');
    for (let i = 0; i < 8 && calls.length === 0; i += 1) {
      if (/say yes to connect/i.test(r.speech)) { r = await say('yes'); continue; }
      if (/what is your phone number/i.test(r.speech)) r = await say('617 555 0199');
      else if (/what time|pick ?up time/i.test(r.speech)) r = await say('10 am');
      else if (/what day|which day|date/i.test(r.speech)) r = await say('tomorrow');
      else if (/\?/.test(r.speech)) r = await say('yes');
      else break;
    }
    assert.deepStrictEqual(calls, ['+16175550100'], `last speech: ${r.speech}`);
  });

  await scenario('stop ends the session', async ({ say }) => {
    const r = await say('Tira, stop');
    assert.strictEqual(r.endSession, true);
  });

  await scenario('cancel mid-dialogue keeps session open', async ({ say, tira }) => {
    await say('add an appointment');
    assert.strictEqual(tira.isMidDialogue(), true);
    const r = await say('cancel');
    assert.strictEqual(r.endSession, false);
    assert.strictEqual(tira.isMidDialogue(), false);
  });

  await scenario('daily briefing summarizes today', async ({ say }) => {
    await say('my name is Sam');
    let r = await say('add milk to my Target list');
    for (let i = 0; i < 2 && /\?/.test(r.speech) && !/added/i.test(r.speech); i += 1) r = await say('yes');
    await say('no');
    r = await say("Tira, what's my day");
    has(r, /^Good (morning|afternoon|evening), Sam\. Today is/);
    has(r, /no appointments today/i);
    has(r, /1 item to buy/);
  });

  await scenario("what's next names the next appointment", async ({ say }) => {
    let r = await say('add an appointment with doctor Kim tomorrow at 3 pm');
    r = await say('skip the rest');
    r = await say("what's next");
    has(r, /Doctor Kim/);
  });

  await scenario('time, date, and thanks', async ({ say }) => {
    has(await say('what time is it'), /^It's \d{1,2}(:\d{2})? (AM|PM)\.$/);
    has(await say("what's the date"), /^Today is \w+day, \w+ \d{1,2}, \d{4}\.$/);
    has(await say('thank you'), /welcome/i);
  });

  await scenario('repeat works mid-question and keeps the question open', async ({ say, tira }) => {
    const first = await say('add an appointment');
    const again = await say('repeat that');
    assert.strictEqual(again.speech, first.speech);
    assert.strictEqual(tira.isMidDialogue(), true);
    has(await say('doctor Patel'), /date/i);
  });

  // ── Tester feedback (Nov 2026) ─────────────────────────────────────────────
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dayFromNow = (n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  };

  await scenario('feedback 1: appointments are not only with doctors', async ({ say }) => {
    has(await say('add an appointment'), /who or what is the appointment with/i);
    has(await say('it is a hairdresser'), /with the hairdresser\?/i);
    await say(dayFromNow(10));
    await say('10 am');
    let r = await say('skip the rest');
    has(r, /appointment with the hairdresser/i);
    assert.doesNotMatch(r.speech, /it is a/i);
    r = await say(`add an MRI appointment on ${dayFromNow(12)} at 10 am`);
    has(r, /appointment for your MRI/i);
  });

  await scenario('feedback 2: overlapping (not just identical) times are conflicts, including reschedules', async ({ say }) => {
    await say('add an appointment with doctor Smith tomorrow at 10 am');
    await say('skip the rest');
    has(await say('add an appointment with doctor Lee tomorrow at 10:30 am'), /overlap/i);
    await say('cancel');
    await say('add an appointment with doctor Lee tomorrow at 2 pm');
    await say('skip the rest');
    await say('reschedule my appointment with doctor Lee');
    await say('tomorrow at 10:30 am');
    has(await say('yes'), /overlap/i);
  });

  await scenario('feedback 3: "tomorrow" only lists tomorrow', async ({ say }) => {
    await say('add an appointment with doctor Smith tomorrow at 10 am');
    await say('skip the rest');
    await say(`add an appointment with doctor Lee on ${dayFromNow(9)} at 2 pm`);
    await say('skip the rest');
    const r = await say('do I have any appointments tomorrow');
    has(r, /^Tomorrow, .* you have 1 appointment: Doctor Smith at 10 AM/);
    assert.doesNotMatch(r.speech, /Lee/);
    has(await say('what appointments do I have today'), /no appointments today/i);
  });

  await scenario('feedback 4: reminders are written to be spoken', async ({ say }) => {
    await say(`add an appointment with doctor Patel on ${dayFromNow(5)} at 3 pm`);
    await say('skip location');
    await say('default');
    await say('1 hour');
    assert.strictEqual(reminders.length, 1);
    assert.match(reminders[0].title, /^Appointment with doctor Patel$|^Appointment with Patel$/i);
    assert.match(reminders[0].body, /in 1 hour/);
  });

  await scenario('feedback 5: shopping list understands delete commands', async ({ say }) => {
    await say("add milk and eggs to my Trader Joe's shopping list");
    has(await say('I delete that one'), /removed eggs/i);
    has(await say("what's on my Trader Joe's list"), /1 item.*milk/i);
    has(await say("delete everything from my Trader Joe's list"), /Remove the 1 item.*yes or no/i);
    has(await say('yes'), /now empty/i);
  });

  await scenario('feedback 6: appointments cannot be added in the past', async ({ say }) => {
    has(await say('add an appointment with doctor Smith yesterday at 10 am'), /has already passed/i);
  });

  await scenario('feedback 7: questions are not added to the to-do list', async ({ say }) => {
    await say('add call the pharmacy to my to do list');
    await say('no thank you');
    const r = await say("what's on my to do list");
    has(r, /1 item.*call the pharmacy/i);
    assert.doesNotMatch(r.speech, /added/i);
  });

  await scenario('feedback 8: "move the appointment to 11 pm" keeps its day', async ({ say }) => {
    await say(`add an appointment with the hairdresser on ${dayFromNow(9)} at 11 am`);
    await say('skip the rest');
    has(await say('move the appointment to 11 pm'), new RegExp(`to \\w+day, ${dayFromNow(9)} at 11 P\\.M\\.`));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
