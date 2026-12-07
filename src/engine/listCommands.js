// src/engine/listCommands.js
// List commands that Audio Buddy's list flow didn't handle, run before the engine:
//   • "delete that one" / "undo"            → remove what was just added
//   • "delete everything from my X list"    → clear the whole list (asks first)
//   • any other command said while Tira is collecting items ("what's on my list",
//     "remove milk", "mark eggs done") ends the "anything else?" question instead
//     of being added as an item.

const shopping = require('./modules/shopping/shopping.service');
const todo = require('./modules/todo/todo.service');
const store = require('./store');

const CLEAR_ALL_RE =
  /^(?:i\s+(?:want to|wanna|need to)\s+)?(?:please\s+)?(?:delete|remove|clear|erase|empty|wipe)\s+(?:out\s+)?(?:everything|all(?:\s+(?:of\s+)?(?:the\s+)?(?:items|things))?|every\s+(?:item|thing)|the\s+(?:whole|entire)\s+list)(?:\s+(?:from|on|in|off)\s+(?:my\s+|the\s+)?(.+?))?[.!?]*$/i;
const CLEAR_NAMED_RE = /^(?:please\s+)?(?:clear|empty|wipe)\s+(?:out\s+)?(?:my\s+|the\s+)?(.+?)\s+list[.!?]*$/i;
const REMOVE_LAST_RE =
  /^(?:i\s+)?(?:(?:want to|wanna|need to)\s+)?(?:please\s+)?(?:delete|remove|take off|take out|scratch|drop|cancel|get rid of)\s+(?:that|that one|it|this|this one|those|them|these|the last one|the last item|the last thing|what i just (?:added|said))(?:\s+(?:from|off)\s+.+)?[.!?]*$|^(?:undo|undo that|oops undo that)[.!?]*$/i;
const DELETE_ALL_LISTS_RE =
  /^(?:please\s+)?(?:delete|remove|clear|erase|get rid of)\s+(?:all\s+(?:of\s+)?(?:my|the)|every|all|my)\s+(shopping|grocery|to[\s-]?do|todo)?\s*lists[.!?]*$/i;
const BOUGHT_RE =
  /^(?:i\s+)?(?:just\s+|already\s+)?(?:bought|got|picked up|grabbed|purchased)\s+(?!an?\s+appointment)(.+?)(?:\s+(?:from|at)\s+.+)?[.!]*$/i;
const DELETE_ALL_APPTS_RE =
  /^(?:please\s+)?(?:delete|cancel|remove|clear|erase)\s+(?:all|every|everything)\s+(?:of\s+)?(?:my\s+|the\s+)?(?:upcoming\s+|future\s+)?(?:appointments?|appointment)[.!?]*$/i;
const REMIND_RE =/^(?:please\s+)?remind\s+me\s+to\s+(.+?)[.!]*$/i;
// Only clear commands end item collection. To-do items often start with verbs
// ("call mom", "check the mail", "book flights"), so a bare verb isn't enough.
const QUESTION_RE = /^(?:what|what's|whats|which|how|is|are|do|does|did|when|where|who|any|show me|read me|tell me)\b/i;
const LIST_ACTION_RE =
  /^(?:i\s+(?:want to|wanna|need to)\s+)?(?:delete|remove|take|mark|cross|check|clear|erase)\b.*\b(?:from|off|on)\s+(?:my\s+|the\s+)?.*\blist\b|^(?:mark|cross|check)\b.*\b(?:done|complete|completed|finished|off)\b/i;
const OTHER_FEATURE_RE = /\b(?:appointments?|reschedule|ride|reminder|help)\b/i;
function isCommand(t) {
  return QUESTION_RE.test(t) || LIST_ACTION_RE.test(t) || OTHER_FEATURE_RE.test(t);
}

function cleanListName(raw) {
  return String(raw || '')
    .replace(/\s+(?:shopping|grocery)\s+list$/i, '')
    .replace(/\s+(?:to[\s-]?do|todo)\s+list$/i, '')
    .replace(/\s+list$/i, '')
    .trim();
}

function isTodoName(raw) {
  return /\b(to[\s-]?do|todo|errands?|tasks?|chores?)\b/i.test(String(raw || ''));
}

async function findList(userId, rawName, preferDomain) {
  const name = cleanListName(rawName);
  const tryShopping = async () => {
    const l = name ? await shopping.getListByStore(userId, name) : null;
    return l ? { domain: 'shopping', list: l, name: l.storeName } : null;
  };
  const tryTodo = async () => {
    const l = await todo.getListByName(userId, name || 'to do');
    return l ? { domain: 'todo', list: l, name: l.listName } : null;
  };
  if (preferDomain === 'todo' || isTodoName(rawName)) return (await tryTodo()) || tryShopping();
  return (await tryShopping()) || tryTodo();
}

function listWord(domain, name) {
  return domain === 'todo' ? `${name} to do list`.replace(/^to do to do/, 'to do') : `${name} list`;
}

function reply(speech) {
  return { speech, reprompt: 'What would you like to do?', endSession: false, needsNotificationPermission: false };
}

/**
 * @param {string} text  utterance without the wake word
 * @param {{ userId: string, dialogue: object|null }} ctx
 * @returns {Promise<null | { reply, pending?, clearDialogue?, dialoguePatch? }>}
 */
async function handleListCommand(text, ctx) {
  const t = text.trim();
  const d = ctx.dialogue && ctx.dialogue.step ? ctx.dialogue : null;
  const inList = d && (d.domain === 'shopping' || d.domain === 'todo');
  const collecting = inList && d.slots?.mode === 'add';

  // 1) Clear a whole list (always confirm first).
  const all = t.match(CLEAR_ALL_RE);
  const named = !all && t.match(CLEAR_NAMED_RE);
  if ((all || named) && !/\b(completed|done|checked|finished|crossed)\b/i.test(t)) {
    const rawName = all ? all[1] : named[1];
    let target = null;
    if (rawName) target = await findList(ctx.userId, rawName, inList ? d.domain : null);
    else if (inList) {
      const nm = d.domain === 'shopping' ? d.slots.storeName : d.slots.listName;
      target = await findList(ctx.userId, nm || '', d.domain);
    }
    if (!target) {
      return {
        reply: reply(rawName
          ? `I couldn't find a list called ${cleanListName(rawName)}. What else can I help you with?`
          : 'Which list should I clear? For example, say: delete everything from my Target list.'),
        clearDialogue: true,
      };
    }
    const count = (target.list.items || []).length;
    if (!count) {
      return { reply: reply(`Your ${listWord(target.domain, target.name)} is already empty. What else can I help you with?`), clearDialogue: true };
    }
    return {
      reply: reply(`Remove ${count === 1 ? 'the 1 item' : `all ${count} items`} from your ${listWord(target.domain, target.name)}? Say yes or no.`),
      pending: { type: 'clear_list', domain: target.domain, listId: target.list.listId, name: target.name },
      clearDialogue: true,
    };
  }

  // 2) "delete that one" right after adding.
  if (REMOVE_LAST_RE.test(t)) {
    const last = (inList && d.slots?.lastAdded) || [];
    const listName = inList ? (d.domain === 'shopping' ? d.slots.storeName : d.slots.listName) : null;
    if (!last.length || !listName) {
      return {
        reply: reply('Which item should I remove? For example, say: remove milk from my Target list.'),
        clearDialogue: true,
      };
    }
    const svc = d.domain === 'shopping' ? shopping : todo;
    // "that one" / "it" = the last item; "those" / "them" / "undo" = everything just added.
    const plural = /\b(those|them|these|undo|what i just)\b/i.test(t);
    const targets = plural ? last : [last[last.length - 1]];
    const removed = [];
    for (const name of targets) {
      const r = await svc.removeItem(ctx.userId, listName, name).catch(() => null);
      if (r && r.success !== false) removed.push(name);
    }
    const what = removed.length ? removed.join(' and ') : targets.join(' and ');
    return {
      reply: reply(`Okay, I removed ${what} from your ${listWord(d.domain, listName)}. Anything else for your ${listWord(d.domain, listName)}?`),
      dialoguePatch: { lastAdded: last.filter((n) => !targets.includes(n)) },
    };
  }

  // 3a) "delete all my appointments" (confirm first; upcoming ones only).
  if (DELETE_ALL_APPTS_RE.test(t)) {
    const { getUpcomingAppointments } = require('./modules/appointment/appointment.service');
    const apts = await getUpcomingAppointments(ctx.userId);
    if (!apts.length) return { reply: reply('You have no upcoming appointments. What else can I help you with?'), clearDialogue: true };
    return {
      reply: reply(`Delete ${apts.length === 1 ? 'your 1 upcoming appointment' : `all ${apts.length} of your upcoming appointments`}? This can't be undone. Say yes or no.`),
      pending: { type: 'delete_appointments' },
      clearDialogue: true,
    };
  }

  // 3) "delete all my shopping lists" / "delete all my lists" (confirm first).
  const allLists = t.match(DELETE_ALL_LISTS_RE);
  if (allLists) {
    const kind = /shopping|grocery/i.test(allLists[1] || '') ? 'shopping' : /to[\s-]?do|todo/i.test(allLists[1] || '') ? 'todo' : 'both';
    const shop = kind === 'todo' ? [] : await store.getAllShoppingLists(ctx.userId);
    const todos = kind === 'shopping' ? [] : await store.getAllTodoLists(ctx.userId);
    const n = shop.length + todos.length;
    const label = kind === 'shopping' ? 'shopping list' : kind === 'todo' ? 'to do list' : 'list';
    if (!n) return { reply: reply(`You don't have any ${label}s. What else can I help you with?`), clearDialogue: true };
    return {
      reply: reply(`Delete ${n === 1 ? `your 1 ${label}` : `all ${n} of your ${label}s`}? This can't be undone. Say yes or no.`),
      pending: { type: 'delete_lists', kind },
      clearDialogue: true,
    };
  }

  // 4) "I bought the milk", "got eggs": tick it off whichever shopping list has it.
  const bought = t.match(BOUGHT_RE);
  if (bought) {
    const want = bought[1].replace(/^(?:the|some|a|an)\s+/i, '').trim().toLowerCase();
    const lists = await store.getAllShoppingLists(ctx.userId);
    for (const list of lists) {
      const items = list.items || [];
      const idx = items.findIndex((i) => String(i.name).toLowerCase() === want);
      const j = idx >= 0 ? idx : items.findIndex((i) => !i.completed && String(i.name).toLowerCase().includes(want));
      if (j >= 0) {
        const name = items[j].name;
        if (!items[j].completed) {
          items[j] = { ...items[j], completed: true, completedAt: new Date().toISOString() };
          await store.saveShoppingList(ctx.userId, { ...list, items });
        }
        const left = items.filter((i) => !i.completed).length;
        return {
          reply: reply(`Nice. I checked off ${name} on your ${listWord('shopping', list.storeName)}. ${left ? `${left} still to get.` : 'That was the last item.'} What else can I help you with?`),
          clearDialogue: true,
        };
      }
    }
    // Not on any list: let the engine have it ("I got a new appointment …").
  }

  // 5) "remind me to call mom" → a to-do item.
  const remind = t.match(REMIND_RE);
  if (remind && !/\b(appointment|appointments|ride)\b/i.test(t)) {
    return { rewrite: `add ${remind[1]} to my to do list`, clearDialogue: true };
  }

  // 6) A different command while Tira is collecting items: stop collecting.
  if (collecting && isCommand(t)) {
    return { reply: null, clearDialogue: true };
  }

  return null;
}

/** Run a confirmed pending action. */
async function runPending(pending, userId) {
  if (pending?.type === 'clear_list') {
    const getter = pending.domain === 'shopping' ? store.getShoppingList : store.getTodoList;
    const saver = pending.domain === 'shopping' ? store.saveShoppingList : store.saveTodoList;
    const list = await getter(userId, pending.listId);
    if (!list) return reply(`I couldn't find that list anymore. What else can I help you with?`);
    await saver(userId, { ...list, items: [] });
    return reply(`Done. Your ${listWord(pending.domain, pending.name)} is now empty. What else can I help you with?`);
  }
  if (pending?.type === 'delete_appointments') {
    const { getUpcomingAppointments, deleteUserAppointment } = require('./modules/appointment/appointment.service');
    const { cancelReminderForAppointment } = require('./libs/remindersClient');
    const apts = await getUpcomingAppointments(userId);
    for (const a of apts) {
      await cancelReminderForAppointment(null, a).catch(() => null);
      await deleteUserAppointment(userId, a.appointmentId);
    }
    return reply(`Done. I deleted ${apts.length === 1 ? '1 appointment' : `${apts.length} appointments`}. What else can I help you with?`);
  }
  if (pending?.type === 'delete_lists') {
    let n = 0;
    if (pending.kind !== 'todo') {
      for (const l of await store.getAllShoppingLists(userId)) { await store.deleteShoppingList(userId, l.listId); n += 1; }
    }
    if (pending.kind !== 'shopping') {
      for (const l of await store.getAllTodoLists(userId)) { await store.deleteTodoList(userId, l.listId); n += 1; }
    }
    return reply(`Done. I deleted ${n === 1 ? '1 list' : `${n} lists`}. What else can I help you with?`);
  }
  return reply('Okay. What else can I help you with?');
}

module.exports = { handleListCommand, runPending };
