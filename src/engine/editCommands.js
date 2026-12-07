// src/engine/editCommands.js
// Changing things that were already saved (tester feedback, Nov 2026):
//   • "change call to call Derek", "update milk to almond milk on my Target list"
//   • "remove milk" / "delete eggs" with no list named (also while Tira is collecting items)
//   • "update WTA number to 248 854 1137", "change my ride service to Uber",
//     "what is my ride number"
// Runs before the engine, like listCommands.js. Returns null when it doesn't apply.

const store = require('./store');
const shopping = require('./modules/shopping/shopping.service');
const todo = require('./modules/todo/todo.service');
const ride = require('./modules/ride/ride.service');

// Words that mean the sentence is about something other than a list item.
const NOT_AN_ITEM = /\b(appointments?|appt|doctor|dr\.?|ride|rides|transport|number|phone|name|reminders?|time|date|location|duration|mode|voice|list verbosity)\b/i;

const RENAME_RE =
  /^(?:please\s+)?(?:can you\s+)?(?:update|change|rename|edit|replace|correct|fix)\s+(?:the\s+item\s+|item\s+)?(.+?)\s+(?:to|with|into|as)\s+(.+?)[.!?]*$/i;
const REMOVE_ITEM_RE =
  /^(?:please\s+)?(?:can you\s+)?(?:remove|delete|take off|take out|scratch|scratch off|cross off|get rid of)\s+(.+?)[.!?]*$/i;
const LIST_SUFFIX_RE = /\s+(?:on|in|from|off)\s+(?:my\s+|the\s+)?(.+?)\s+list$/i;

const RIDE_WORD = /^(?:my\s+|the\s+)?(?:ride|rides|transport|transportation|ride service|transport service|ride share|rideshare|taxi|cab)$/i;
const TRANSPORT_NUMBER_RE =
  /^(?:please\s+)?(?:update|change|edit|correct|fix|set|replace|save)\s+(?:my\s+|the\s+)?(.*?)\s*(?:phone\s+)?(?:number|phone)\s+(?:to|as|with|is)?\s*(.+)$/i;
const TRANSPORT_SERVICE_RE =
  /^(?:please\s+)?(?:change|update|switch|replace)\s+(?:my\s+|the\s+)?(?:ride|transport|transportation)(?:\s+service|\s+contact|\s+company)?\s+to\s+(.+?)[.!?]*$/i;
const TRANSPORT_QUESTION_RE =
  /^(?:what(?:'s| is)|who(?:'s| is)|tell me|read me)\s+(?:my\s+|the\s+)?(?:ride|transport|transportation)(?:\s+service|\s+contact|\s+company)?(?:'s)?(?:\s+(?:phone\s+)?number)?[?.!]*$|^what (?:number|ride service|transport) (?:do you have|is saved|did i save)[?.!]*$/i;

function reply(speech) {
  return { speech, reprompt: 'What would you like to do?', endSession: false, needsNotificationPermission: false };
}

function stripArticles(s) {
  return String(s || '').replace(/^(?:the|my|a|an|some)\s+/i, '').replace(/["'“”]/g, '').trim();
}

function listWord(domain, name) {
  return domain === 'todo' ? `${name} to do list`.replace(/^to do to do/, 'to do') : `${name} list`;
}

/** 10 digits (or 11 starting with 1) anywhere in the text → "+1XXXXXXXXXX". */
function phoneFrom(text) {
  const digits = String(text || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

function spokenPhone(e164) {
  const d = String(e164 || '').replace(/\D/g, '').slice(-10);
  return d.length === 10 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : e164;
}

/** Lists to search, the one Tira is working on first. */
async function candidateLists(userId, ctx, listHint) {
  const shop = (await store.getAllShoppingLists(userId)).map((l) => ({ domain: 'shopping', list: l, name: l.storeName }));
  const todos = (await store.getAllTodoLists(userId)).map((l) => ({ domain: 'todo', list: l, name: l.listName }));
  let all = [...shop, ...todos];
  const hint = listHint
    ? String(listHint).replace(/\s+(?:shopping|grocery|to[\s-]?do|todo)$/i, '').replace(/^(?:to[\s-]?do|todo)$/i, 'to do').toLowerCase()
    : null;
  if (hint) {
    const named = all.filter((c) => String(c.name).toLowerCase() === hint);
    if (named.length) all = named;
  }
  const d = ctx.dialogue;
  if (d && (d.domain === 'shopping' || d.domain === 'todo')) {
    const current = String((d.domain === 'shopping' ? d.slots?.storeName : d.slots?.listName) || '').toLowerCase();
    all.sort((a, b) => Number(String(b.name).toLowerCase() === current && b.domain === d.domain) - Number(String(a.name).toLowerCase() === current && a.domain === d.domain));
  }
  return all;
}

function findIn(items, want) {
  const w = want.toLowerCase();
  let i = items.findIndex((it) => String(it.name).toLowerCase() === w);
  if (i < 0) i = items.findIndex((it) => String(it.name).toLowerCase().includes(w));
  if (i < 0 && w.length >= 3) i = items.findIndex((it) => w.includes(String(it.name).toLowerCase()));
  return i;
}

async function findItem(userId, ctx, want, listHint) {
  for (const c of await candidateLists(userId, ctx, listHint)) {
    const idx = findIn(c.list.items || [], want);
    if (idx >= 0) return { ...c, idx };
  }
  return null;
}

async function saveList(userId, c) {
  if (c.domain === 'shopping') await store.saveShoppingList(userId, c.list);
  else await store.saveTodoList(userId, c.list);
}

function splitItems(raw) {
  return String(raw || '')
    .split(/\s*,\s*|\s+and\s+/i)
    .map(stripArticles)
    .filter(Boolean);
}

/**
 * @param {string} text  utterance without the wake word
 * @param {{ userId: string, dialogue: object|null }} ctx
 */
async function handleEditCommand(text, ctx) {
  const t = text.trim();
  const d = ctx.dialogue && ctx.dialogue.step ? ctx.dialogue : null;
  const inList = d && (d.domain === 'shopping' || d.domain === 'todo');

  // ── Ride contact ────────────────────────────────────────────────────────
  if (TRANSPORT_QUESTION_RE.test(t)) {
    const info = await ride.getTransportInfoForUser(ctx.userId);
    if (!info || (!info.transportName && !info.transportPhone)) {
      return { reply: reply('You haven\'t saved a ride service yet. Say: set my transport to, then the name and number.'), clearDialogue: true };
    }
    const num = info.transportPhone ? ` at ${spokenPhone(info.transportPhone)}` : ', with no number saved';
    return {
      reply: reply(`Your ride service is ${info.transportName || 'saved'}${num}. To change it, say: update ${info.transportName || 'ride'} number to, then the new number.`),
      clearDialogue: true,
    };
  }

  const numberChange = t.match(TRANSPORT_NUMBER_RE);
  if (numberChange) {
    const who = stripArticles(numberChange[1]).replace(/'s$/i, '').trim();
    const saved = await ride.getTransportInfoForUser(ctx.userId);
    const savedName = saved?.transportName || '';
    const isRide = RIDE_WORD.test(who) || (savedName && who.toLowerCase() === savedName.toLowerCase());
    // "update my number", "change my phone number": that's the rider's own number (engine handles it).
    const isMine = !who || /^(?:my|own|cell|mobile|home|callback|my cell|my own)$/i.test(who);
    if (isRide || (!isMine && who && !NOT_AN_ITEM.test(who))) {
      const phone = phoneFrom(numberChange[2]);
      const name = isRide ? savedName || 'My Ride' : who;
      if (!phone) {
        return {
          reply: reply(`I didn't catch the new number. Say all ten digits, for example: update ${name} number to 248 555 0100.`),
          clearDialogue: true,
        };
      }
      await ride.setTransportInfo(ctx.userId, name, phone);
      const was = savedName && savedName.toLowerCase() !== name.toLowerCase() ? ` It replaces ${savedName}.` : '';
      return {
        reply: reply(`Done. ${name}'s number is now ${spokenPhone(phone)}.${was} What else can I help you with?`),
        clearDialogue: true,
      };
    }
  }

  const serviceChange = t.match(TRANSPORT_SERVICE_RE);
  if (serviceChange) {
    // "change my ride service to Uber 555 …" → the setup flow asks for anything missing.
    return { rewrite: `set my transport to ${serviceChange[1]}`, clearDialogue: true };
  }

  // ── Change an item: "change call to call Derek" ────────────────────────
  const rename = t.match(RENAME_RE);
  if (rename) {
    let from = rename[1];
    let to = rename[2];
    let listHint = null;
    let m = from.match(LIST_SUFFIX_RE) || to.match(LIST_SUFFIX_RE);
    if (m) {
      listHint = m[1];
      from = from.replace(LIST_SUFFIX_RE, '');
      to = to.replace(LIST_SUFFIX_RE, '');
    }
    from = stripArticles(from);
    to = stripArticles(to);
    if (from && to && !NOT_AN_ITEM.test(from)) {
      const hit = await findItem(ctx.userId, ctx, from, listHint);
      if (hit) {
        const old = hit.list.items[hit.idx].name;
        hit.list.items[hit.idx] = { ...hit.list.items[hit.idx], name: to };
        await saveList(ctx.userId, hit);
        return {
          reply: reply(`Done. I changed ${old} to ${to} on your ${listWord(hit.domain, hit.name)}. What else can I help you with?`),
          clearDialogue: true,
        };
      }
      if (inList || listHint) {
        return { reply: reply(`I couldn't find ${from} on your lists. Say: what's on my list, to hear what's there.`), clearDialogue: true };
      }
    }
  }

  // ── Remove an item with no list named: "remove milk", "delete eggs and bread" ──
  const rm = t.match(REMOVE_ITEM_RE);
  if (rm && !/\blists?\b/i.test(t) && !NOT_AN_ITEM.test(rm[1]) && !/\b(that|it|this|those|them|these|everything|all)\b/i.test(rm[1])) {
    const wanted = splitItems(rm[1]);
    const removed = [];
    const missing = [];
    let where = null;
    for (const want of wanted) {
      const hit = await findItem(ctx.userId, ctx, want, null);
      if (!hit) {
        missing.push(want);
        continue;
      }
      const name = hit.list.items[hit.idx].name;
      const svc = hit.domain === 'shopping' ? shopping : todo;
      const r = await svc.removeItem(ctx.userId, hit.name, name).catch(() => null);
      if (r && r.success !== false) {
        removed.push(name);
        where = where || hit;
      } else missing.push(want);
    }
    if (removed.length) {
      const miss = missing.length ? ` I couldn't find ${missing.join(' or ')}.` : '';
      return {
        reply: reply(`Removed ${removed.join(' and ')} from your ${listWord(where.domain, where.name)}.${miss} What else can I help you with?`),
        clearDialogue: true,
      };
    }
    const hasLists = inList || (await candidateLists(ctx.userId, ctx, null)).length > 0;
    if (hasLists && wanted.length) {
      return { reply: reply(`I couldn't find ${wanted.join(' or ')} on your lists. What else can I help you with?`), clearDialogue: true };
    }
  }

  return null;
}

module.exports = { handleEditCommand, phoneFrom };
