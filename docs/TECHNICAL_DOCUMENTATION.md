# Tira: Technical Documentation

**Version:** 1.0.0 (Android version code 5 on Google Play internal testing; changes listed in §13 are not built yet)
**Package:** `com.ustechbridge.tira` · **Publisher:** UsTechBridge (Google Play organization account)
**Repository:** github.com/aira333/tira · **Expo project:** `saumiinturis-team/tira` (`b0df8130-7a7c-475a-9233-1cba535bc184`)

This document explains how Tira works inside: what each part does, how data moves, and how to build, release and debug it.
For first-time setup, see the [README](../README.md). For Google sign-in and the database, see [CLOUD_SETUP.md](CLOUD_SETUP.md).

---

## Contents

1. [What Tira is](#1-what-tira-is)
2. [Architecture](#2-architecture)
3. [Project structure](#3-project-structure)
4. [How one conversation turn works](#4-how-one-conversation-turn-works)
5. [The dialogue engine](#5-the-dialogue-engine)
6. [Voice: speech in and out](#6-voice-speech-in-and-out)
7. [Screens and user interface](#7-screens-and-user-interface)
8. [Data storage and cloud sync](#8-data-storage-and-cloud-sync)
9. [Sign-in and accounts](#9-sign-in-and-accounts)
10. [Device features: reminders and calls](#10-device-features-reminders-and-calls)
11. [Configuration reference](#11-configuration-reference)
12. [Build and release](#12-build-and-release)
13. [Testing and debugging](#13-testing-and-debugging)
14. [Known issues and limits](#14-known-issues-and-limits)
15. [Security and privacy](#15-security-and-privacy)
16. [How to extend Tira](#16-how-to-extend-tira)
17. [Relationship to Audio Buddy (the Alexa skill)](#17-relationship-to-audio-buddy-the-alexa-skill)

---

## 1. What Tira is

Tira is a voice-first Android app (React Native / Expo) for appointments, reminders, shopping lists, to-do lists and ride
requests. People talk to it ("Tira, what's my day?") or type. It is designed for people with low vision: large text, strong
contrast, every reply spoken aloud, screen-reader labels throughout.

Tira reuses the dialogue engine of **Audio Buddy** (formerly Day Buddy), the team's Alexa skill. Alexa-specific parts were
replaced by phone equivalents (see §17).

| Capability | How |
|---|---|
| Understand requests | Rule-based classifier + date parsing (`chrono-node`), on the phone. No AI service or network needed. |
| Hear the user | Android's speech recognition service (Google), via `expo-speech-recognition` |
| Talk back | Phone text-to-speech, via `expo-speech` |
| Remember data | Phone storage (AsyncStorage); synced to Supabase when signed in |
| Accounts | Google sign-in (and Sign in with Apple on iPhone) through Supabase Auth (optional; guest mode keeps everything on the phone) |
| Reminders | Local notifications (`expo-notifications`) |
| Rides | Opens the phone dialer (`tel:` link) |

---

## 2. Architecture

```
┌──────────────────────────── Phone (Expo / React Native, Hermes) ────────────────────────────┐
│                                                                                              │
│  Screens (expo-router)          App glue (src/tira)                 Engine (src/engine)      │
│  ┌──────────────┐   uses   ┌──────────────────────────┐  turn()  ┌──────────────────────┐   │
│  │ Talk         │────────► │ TiraProvider              │────────► │ createTira()          │   │
│  │ My Day       │          │  voice loop, messages,    │ ◄────────│  extras → classifier  │   │
│  │ Settings     │          │  status, briefing         │  reply   │  → dialogue flows     │   │
│  │ Sign-in      │          ├──────────────────────────┤          │  → domain services    │   │
│  └──────────────┘          │ AuthProvider              │ adapter  │  → store (tables)     │   │
│                            │  guest / Google account   │────────► └─────────┬────────────┘   │
│                            ├──────────────────────────┤                     │ getItem/setItem│
│                            │ voice.js  device.js       │          ┌─────────▼────────────┐   │
│                            └───┬───────────┬───────────┘          │ cloud.js adapters     │   │
│                                │           │                      │  phone cache first    │   │
│                     speech in/out   notifications, dialer         └─────────┬────────────┘   │
└────────────────────────────────┼───────────┼────────────────────────────────┼───────────────┘
                                 ▼           ▼                                ▼ (signed in only)
                     Android speech &     Android OS                 Supabase (Postgres + Auth)
                     text-to-speech                                  profiles, user_data, RLS
```

Design principles:

- **The engine is plain JavaScript** with no React or Expo imports. It runs on Node too, which is how the tests and the
  terminal chat work.
- **Phone first.** Every save lands in phone storage immediately; the cloud copy follows in the background. The app works
  offline and without an account.
- **Device features are injected.** The engine calls `platform.placeCall()` / `scheduleReminder()`; the app supplies the
  real implementations at startup (`configurePlatform`). Tests supply fakes.

---

## 3. Project structure

```
tira/
├── app.json                 Expo config: name, package ID, permissions, plugins, EAS project
├── eas.json                 Cloud build profiles (Node 24.18.1 pinned), Play submit settings
├── .env                     Supabase URL + anon key (NOT in git; uploaded to EAS via .easignore)
├── .env.example             Template for .env
├── .easignore               Like .gitignore but keeps .env so cloud builds get the keys
├── supabase/schema.sql      Database tables, row-level security, delete_my_account()
├── assets/                  Icons, splash, Play Store icon
├── docs/                    This file, cloud setup, Play listing, privacy & deletion pages (GitHub Pages)
├── test/
│   ├── conversation.test.js 24 scripted conversations (incl. 8 from tester feedback)
│   ├── scenarios.test.js    125 table-driven cases: "everything a person might say"
│   ├── cloud.test.js        6 sync tests with a fake Supabase
│   └── chat.js              Terminal chat with spoken replies
└── src/
    ├── app/                 Screens (file-based routing)
    │   ├── _layout.js       Fonts, providers, sign-in gate
    │   ├── sign-in.js       Continue with Google / without an account
    │   ├── auth/callback.js Google redirect landing page
    │   └── (tabs)/          Talk (index.js), My Day (today.js), Settings (settings.js), tab bar (_layout.js)
    ├── tira/                App glue
    │   ├── TiraProvider.js  Conversation state, voice loop, briefing, settings
    │   ├── AuthProvider.js  Session, guest mode, which storage adapter is active
    │   ├── supabase.js      Supabase client, Google OAuth, profile upsert, account deletion
    │   ├── cloud.js         Guest/account storage adapters, sign-in pull, guest migration
    │   ├── voice.js         Speech recognition + text-to-speech
    │   ├── device.js        Notifications, dialer
    │   ├── useKeyboardOverlap.js  Keeps the typing bar above the keyboard
    │   ├── theme.js         Colors (neutral + phthalo green), fonts, sizes
    │   ├── config.js        Reads EXPO_PUBLIC_SUPABASE_* from .env
    │   ├── confirm.js       Yes/no dialogs (phone + web)
    │   └── components/      MicOrb (animated mic), Wordmark ("tira." logo)
    └── engine/              Ported Audio Buddy engine (runs on Node too)
        ├── index.js         createTira(): text in → reply out; wake word; speech cleanup
        ├── extras.js        Daily briefing, what's next, time/date, repeat, thanks
        ├── brand.js         Name and wake-word variants
        ├── ask.js           Stand-in for the Alexa SDK helpers the engine uses
        ├── platform.js      Injected device capabilities
        ├── store/           On-device tables (db.js) + Audio-Buddy-compatible API (index.js)
        ├── dialogue/        Classifier, dispatcher, multi-turn flows
        └── modules/         Appointment, shopping, to-do, ride, profile services
```

---

## 4. How one conversation turn works

```
User speaks or types
   │
   ▼
TiraProvider.send(text)
   ├─ add the user's bubble to the chat
   ├─ engine: tira.turn(text)
   │     1. stripWakeWord: "Tira, add milk" → "add milk"  (also "Tiara", "Tyra", …)
   │     2. extras.handleExtras: briefing / next / time / date / repeat / thanks
   │     3. otherwise build a fake Alexa request (FreeForm intent with the text)
   │        and run DialogueTurnHandler → classifier → flow → services → store
   │     4. toPlainSpeech: drop SSML, ISO dates → "Monday, September 28", 14:00 → "2 PM"
   ├─ add Tira's bubble, refresh My Day data
   ├─ speak the reply (if "Speak replies" is on)
   ├─ open the dialer if a ride call was queued
   └─ if Tira asked a question (or hands-free is on), listen again automatically
```

Multi-turn questions ("What time?") are tracked in the engine's session state (`dialogue.step`). While a question is open,
the next utterance is treated as its answer unless it clearly switches topic. "Cancel" drops the question; "repeat that"
replays it.

---

## 5. The dialogue engine

The engine in `src/engine` is Audio Buddy's code with a thin compatibility layer.

| File | Role |
|---|---|
| `index.js` | `createTira({ userId })` returns `launch()`, `turn(text)`, `reset()`, `isMidDialogue()`, `briefing()`. Builds Alexa-shaped requests so the original handlers run unchanged. |
| `ask.js` | Replaces `ask-sdk-core`: `getSlotValue`, `getIntentName`, `getRequestType`, a response builder. |
| `dialogue/classify.js`, `classifyParsers.js` | Turn free text into actions (`add_appointment`, `get_shopping`, `request_ride_location`, …) with slots. |
| `dialogue/*Flow.js` | Multi-step intake: appointments (doctor → date → time → location → duration → reminder), lists, rides, reschedule, delete. |
| `dialogue/turnRouter.js` | Decides: continue the open question, switch topic, or classify fresh. |
| `extras.js` | Phone-only skills that run before the engine: briefing, what's next, **day questions** ("do I have anything tomorrow / on Friday / next week"), time, date, repeat, thanks. |
| `editCommands.js` | Changing saved things: "change call to call Derek" / "replace milk with oat milk" (rename a list item), "remove milk" with no list named (also while Tira is collecting items), "update WTA number to …", "change my ride service to …", "what is my ride number". |
| `listCommands.js` | List commands run before the engine: "delete that one" / "undo" (removes what was just added), "delete everything from my X list" (asks yes/no first), and ending item collection when a question or list command is said. |
| `subject.js` | Who/what an appointment is with: doctor ("Dr. Smith"), procedure ("your MRI"), or service ("the hairdresser"). Cleans answers like "it is a hairdresser"; provides labels for screens and phrasing for speech. |
| `dialogue/pastCheck.js` | Refuses dates/times that have passed (phone's local clock), for adding and rescheduling. |
| `modules/*/…service.js` | Business logic, unchanged from Audio Buddy except where noted below. |
| `store/` | Replaces DynamoDB. Same exported function names as Audio Buddy's `libs/aws-utils`, so services didn't change. |

**Changes from the Audio Buddy engine** (all intentional, all covered by tests):

- Pickup dates use the phone's local calendar, not UTC (the Lambda ran in UTC).
- Ride destination parsing splits "the library tomorrow at 10 am" into destination, date and time.
- "add X to my Target shopping list" (store and items in one sentence) is understood.
- The Alexa-only rewrite that appended "list" to sentences containing "to" was narrowed; it garbled ride requests.
- Rides call the transport service directly from the phone; the rider's own number is optional.
- Spoken text says "Tira" and "on this phone" instead of Alexa wording.
- **Appointments aren't only with doctors** (tester feedback): the first question is "Who or what is the appointment
  with?"; "an MRI appointment", "with the hairdresser" are understood; screens only add "Dr." for people.
- **No appointments in the past**: adding or moving to a passed date/time is refused with a reason. This covers
  relative days ("yesterday", "2 days ago", "last Monday") **and** explicit dates: chrono's `forwardDate` used to roll
  "November 10" (said on November 18) to next year and book it silently. Now a month/day without a year that passed in
  the last 90 days is treated as this year (or last year, across New Year) and refused; older ones go to next year and
  the year is spoken back. Rides refuse past pickup days the same way.
- **Date parsing fixes:** "day after tomorrow" (was read as tomorrow), "this morning/evening" and "tonight" (could roll
  to tomorrow), "the 10th" (next 10th), "half past 2", "quarter to 11", and a bare hour 1–6 ("at 3", "book a haircut
  at 5") means PM. A time alone ("10 am") is never taken as a date: at the date question Tira keeps the time and asks
  for the day.
- **More ways of asking:** "I have an appointment with …", "set up an MRI on …" (no word "appointment"), "push /
  postpone …", "cancel my appointment tomorrow" (by day), "delete all my appointments" (asks first), "when is my
  appointment with Dr. Lee" / "when is my dentist appointment" / "when do I see the dentist" (only that one), "…with a
  reminder 1 day before" in the first sentence.
- **Lists:** "no" / "any store" at "which store?" makes a general *grocery* list (it used to create a store called
  "no"); "my grocery list" needs no store question; "put apples on my Costco list"; "I bought the milk" / "got eggs"
  ticks it off; "remind me to call mom" adds a to-do; "delete all my shopping lists" (asks first).
- **Speech:** names are capitalized ("Smith", not "smith"); lists say "Doctor Smith", "the dentist", "your MRI";
  "what time is it" in the middle of a question is answered and the question asked again; "Tira, Tira, …" works.
- **Date + time at the date question** now runs the overlap check (it was skipped).
- **Rescheduling:** with no name and one upcoming appointment it picks it; with several it offers a numbered choice;
  "move it to 11 pm" keeps the original day; a full date+time at the time question uses both; "move … to yesterday" is a
  reschedule, not a history question.
- **Lists:** "add to my to do list" no longer adds an item called "to my"; questions such as "what's on my to do list"
  are never rewritten into an add.

**Wake word:** `brand.js` lists `tira` plus common speech-to-text mishearings. Requests may start with "Tira", "Hey Tira",
"OK Tira", etc. Tapping the mic does not require the wake word.

---

## 6. Voice: speech in and out

### Speech recognition (`src/tira/voice.js`)

- Uses Android's `SpeechRecognizer` through `expo-speech-recognition`. Not available in Expo Go; the installed app (APK/AAB)
  is required.
- **Service selection:** Android phones ship several speech services. Tira tries, in order: the Google app
  (`com.google.android.googlequicksearchbox`), the phone's default service, Android System Intelligence, then any other
  installed service, then Android's own default. It moves to the next only for errors that mean "this service can't do it"
  (`service-not-allowed`, `language-not-supported`, `client`, `busy`).
  On the Samsung A56 test phone the service actually used is `com.google.android.tts` (Google's speech service).
- **Results:** partial words appear faintly in the chat while you talk. Tira finishes as soon as the service reports
  end-of-speech (plus 350 ms for the last partial), instead of waiting about 1.5 s for the service's final result.
- **Known Android quirk (handled):** Google's service often sends an **empty final result** after the partials
  (`onResults(), results: []`). Tira keeps the last non-empty transcript.
- **Mic button while listening = "done, send it"** (`finishListening`): it sends what was heard. Only "Type" or switching
  away cancels.
- **Errors** are shown and spoken in plain language (permission, no internet, no speech service…). Permission problems show
  an **Open settings** button.
- **Settings → Check microphone** reports permission state, installed speech services and the default service.

### Hands-free mode

With hands-free on and the app in the foreground, Tira listens in a loop and responds only to utterances that start with
the wake word. It pauses when the app goes to the background (brief "inactive" blips are ignored). After Tira asks a
question, the mic reopens without needing the wake word.

### Text-to-speech

`expo-speech` with the phone's default voice, en-US, rate 0.8 / 1.0 / 1.2 (Settings → Speaking speed). Speaking stops when
the user taps the mic or sends a new message.

---

## 7. Screens and user interface

| Screen | File | Contents |
|---|---|---|
| Sign-in | `src/app/sign-in.js` | Welcome panel, **Continue with Google**, **Continue without an account** |
| Talk | `src/app/(tabs)/index.js` | Wordmark, profile photo + sync dot, greeting with first name, **Up next** card, chat, quick-action chips, **Repeat**, mic, **Type** |
| My Day | `src/app/(tabs)/today.js` | Today / Coming up appointments (delete cancels the reminder), shopping and to-do lists with progress bars (tap = done, long-press = remove) |
| Settings | `src/app/(tabs)/settings.js` | Account (sign out, delete account, sync status), Voice (hands-free, speak replies, speed, test voice, check microphone), About you, Data (clear chat, erase all), About |
| Google redirect | `src/app/auth/callback.js` | Finishes sign-in, then goes home |

**Two input modes on Talk:**
- *Voice mode (default):* chips + big mic.
- *Typing mode:* tap **Type**. A compact bar (small mic, text box, send) sits directly above the keyboard. The tab bar
  hides while typing. Closing the keyboard with nothing typed returns to voice mode.

**Keyboard handling:** Expo SDK 57 draws edge-to-edge on Android, so the window no longer shrinks for the keyboard and
`KeyboardAvoidingView` doesn't help. `useKeyboardOverlap` measures how much of the screen the keyboard covers and pads the
screen by exactly that amount.

**Text box is uncontrolled:** the keyboard owns the text; Tira reads it on Send and then clears it. A controlled box
(`value={state}`) lost characters on Android while the screen was re-rendering.

**Design system** (`src/tira/theme.js`): warm stone neutrals (`#F4F3EF` background, white cards) with phthalo green
(`#123524`) as the only highlight. Wordmark and headings in Bricolage Grotesque; body text in Atkinson Hyperlegible (made by
the Braille Institute for low-vision readers). Icons: Ionicons.

---

## 8. Data storage and cloud sync

### On the phone

The engine stores four tables as JSON in AsyncStorage: `appointments`, `shopping`, `todo`, `users` (name, list style, ride
contacts). Keys:

| Mode | Key format |
|---|---|
| Guest | `tira.table.<name>` |
| Signed in | `tira.acct.<supabase-user-id>.tira.table.<name>` |

`store/db.js` keeps tables in memory and writes through to the adapter. Reads wait until `initStore()` has loaded the
tables (prevents a cold-start race that showed empty lists).

### In the cloud (Supabase, signed-in users only)

| Table | Contents |
|---|---|
| `profiles` | One row per customer: id, email, full name, first name, photo URL, created, last seen |
| `user_data` | One row per customer per engine table: `(user_id, table_name)` → `data` (JSON), `updated_at` |

Row-level security: a customer can read and write only rows where `user_id = auth.uid()`. `delete_my_account()` (security
definer) deletes the auth user; rows cascade.

### Sync rules (`src/tira/cloud.js`)

- **Save:** write to the phone cache, then upsert the changed table to `user_data` after 0.8 s (debounced). Failures stay
  queued and retry on the next save or when the app goes to the background.
- **Sign-in:** download the customer's rows; the cloud copy wins.
- **First sign-in on a phone with guest data:** guest data is uploaded into the new account (only if the account is empty),
  then removed from the guest slot so the next person can't inherit it.
- **Sign-out:** pending changes flush, the account's phone cache is removed, reminders are cancelled.
- **Conflict model:** last write wins **per table** (whole JSON blob). Fine for one person on one or two phones; not suitable
  for simultaneous edits from Alexa and the app (see §17 and the AWS report).

---

## 9. Sign-in and accounts

```
Continue with Google
  → supabase.auth.signInWithOAuth(google, redirectTo = tira://auth/callback, PKCE)
  → system browser → Google account picker → Supabase callback
  → tira://auth/callback?code=… → exchangeCodeForSession(code)
  → AuthProvider: pull user_data, upsert profiles, switch storage adapter to the account
  → TiraProvider reboots the engine for that account, adopts Google first name if none saved
```

- The Google OAuth client is a **Web application** client (Supabase receives the callback); no Android SHA-1 fingerprints are
  needed.
- Redirect URLs allowed in Supabase: `tira://auth/callback`, `exp://**` (Expo Go), `http://localhost:8081/**` and
  `:8082/**` (web).
- Google consent screen: **In production**; authorized domains `uwhxwiorfufbtjvpaoor.supabase.co` and `aira333.github.io`.
- The engine reboots only when the account changes (guest ↔ signed in, or a different user), keyed by `adapter.key`.

---

## 10. Device features: reminders and calls

**Reminders** (`device.js` → `expo-notifications`): scheduled as local date-trigger notifications on the
`appointment-reminders-v2` channel (max importance, sound, strong vibration, visible on the lock screen). Android
channel settings can't change after creation, hence "v2". Reminders are **spoken**: if Tira is open when one fires it
reads it aloud, and tapping the notification opens Tira and reads it. The notification ID is stored on the appointment (field `alexaReminderId`, kept from Audio
Buddy) so deleting or rescheduling cancels it. The exact-alarm permission is deliberately blocked (Play restricts it to
alarm apps), so reminders may arrive a few minutes late.

**Calls:** the ride flow queues a `tel:` URL; Tira finishes speaking, then opens the dialer. Tira never places or records
calls itself.

---

## 11. Configuration reference

| Setting | Where | Value |
|---|---|---|
| App name / wake word | `src/engine/brand.js`, `app.json` → `name` | Tira / `tira` |
| Android package / iOS bundle | `app.json` | `com.ustechbridge.tira` (permanent on Play) |
| EAS owner / project | `app.json` → `owner`, `extra.eas.projectId` | `saumiinturis-team`, `b0df8130-…` |
| Supabase | `.env` | `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` |
| Node for cloud builds | `eas.json` → `build.base.node` | `24.18.1` (Supabase packages need Node ≥ 22) |
| Permissions | `app.json` | `RECORD_AUDIO`; blocked: `SCHEDULE_EXACT_ALARM`, `USE_EXACT_ALARM` |
| Colors / fonts | `src/tira/theme.js` | Neutral stone + phthalo `#123524`; Bricolage Grotesque + Atkinson Hyperlegible |

---

## 12. Build and release

**Build** (Expo EAS, in the cloud). The robot account `tira-builder` (Developer role on `saumiinturis-team`) authenticates
with a token:

```bash
cd C:\Users\rohit\Desktop\tira
$env:EXPO_TOKEN = "robot-token"          # once per PowerShell window
npx eas-cli@latest build --platform android --profile production   # .aab for Play
npx eas-cli@latest build --platform android --profile preview      # .apk for direct install
```

Version codes increase automatically (`appVersionSource: remote`, `autoIncrement`). The signing keystore lives on EAS.

**Release** (Google Play Console → UsTechBridge → Tira):

1. **Internal testing → Create new release** (or **Edit release** if a draft exists) → upload `.aab` → Save and publish.
2. Testers update from the Play Store (link on the Testers tab).
3. **Production → Create release → Add from library** → pick the tested version → **Publishing overview → Send for review**.

Store text, Data safety answers and graphics: [`docs/play-store/LISTING.md`](play-store/LISTING.md). Privacy and deletion
pages: `https://aira333.github.io/tira/privacy/` and `/delete-account/` (GitHub Pages from `/docs`).

| Version code | Contents |
|---|---|
| 3 | First internal test build |
| 4 | Mic service fallback, plain-language voice errors, typing mode above the keyboard, Check microphone |
| 5 | Keep transcript when final result is empty; uncontrolled text box; ignore "inactive" app state; reboot only on account change |
| next (not built) | Mic button while listening sends instead of cancelling; reply as soon as speech ends; all fixes from the November tester feedback (non-doctor appointments, day questions, past dates, reschedule, list commands, spoken reminders) |

---

## 13. Testing and debugging

### Automated tests (Node, no phone)

```bash
npm test            # 24 conversation tests + 125 scenario tests + 6 cloud-sync tests
npm run test:scenarios   # the 125 scenarios with every turn printed
node test/scenarios.test.js past   # only scenarios whose name contains "past"
npm run chat        # talk to the engine in the terminal (spoken replies on Windows)
npm run web         # UI in the browser (no keyboard behaviour, mic only in Chrome)
```

### Reading the phone's log (the fastest way to debug voice problems)

1. Phone: Settings → About phone → Software information → tap **Build number** 7×; Developer options → **USB debugging** on.
   On Samsung, turn **Auto Blocker** off first (Settings → Security and privacy), and back on afterwards.
2. Get Google's Platform-Tools (`adb`), plug in, accept the prompt on the phone.
3. Record while reproducing:

```bash
adb logcat -c
adb logcat -v time > log.txt         # reproduce on the phone, then Ctrl+C
```

Useful filters: `ExpoSpeechService` (Tira's speech calls: start, partial/final results, errors), `RecognitionServiceImpl`
(Google's side), `AndroidRuntime` (crashes). JavaScript `console.log` is not visible in release builds.

**What a good voice turn looks like:**
`Start recognition` → `onPartialResults … transcript=…` → `onEndOfSpeech` → (Tira replies) → `onResults` (may be empty).

---

## 14. Known issues and limits

| Issue | Cause | Workaround / status |
|---|---|---|
| Mic hears nothing | Another app holds the mic (e.g. an Instagram/WhatsApp call) | End the call. Planned: say "another app is using the microphone". |
| Google sign-in "Supabase error" on some Wi-Fi | Network DNS cannot resolve `*.supabase.co` (seen on a campus network) | Mobile data or Private DNS `dns.google`; customers on normal networks unaffected |
| USB debugging blocked | Samsung Auto Blocker | Turn off temporarily |
| Reminders a few minutes late | Exact alarms not used (Play policy) | Accepted |
| Hands-free beeps on some phones | Recognizer restarts after each phrase | Use the mic button |
| Alexa and Tira data are separate | Different databases and user IDs | See the AWS report for a shared design |
| Store name "unreviewed" on Play | First review not done yet | Complete listing → send for review |
| iOS | Not built (needs Apple developer account) | Code is cross-platform; untested on iPhone |

---

## 15. Security and privacy

- The Supabase **anon key** ships in the app by design; row-level security restricts every row to its owner. The
  `service_role` key must never be in the app or the repo.
- `.env` is git-ignored; EAS receives it via `.easignore`.
- No ads, analytics or tracking SDKs. Voice audio is processed by the phone's speech service; Tira stores no audio.
- In-app account deletion (Settings → Delete account) plus a public deletion page, as Google Play requires.
- Guest data never leaves the phone.

---

## 16. How to extend Tira

**Add a new spoken command** (no engine changes): add a regex and handler in `src/engine/extras.js`, add a test in
`test/conversation.test.js`, run `npm test`.

**Add an Audio-Buddy-style feature:** add the action in `dialogue/classify.js`, handle it in `dialogue/dispatch.js`, put
logic in a `modules/*` service, persist through `store/`. Keep the store's function names identical to Audio Buddy's
`libs/aws-utils` so both products can share code.

**Change colors or fonts:** `src/tira/theme.js` only.

**Rename the assistant:** `src/engine/brand.js` + `app.json` → `name`.

---

## 17. Relationship to Audio Buddy (the Alexa skill)

| Audio Buddy (Alexa) | Tira (phone) |
|---|---|
| "Alexa, open audio buddy" | "Tira, …" or tap the mic |
| Alexa NLU picks intents and slots | Full transcript goes to the engine's local classifier |
| AWS Lambda (Node 22, 1024 MB) | Runs on the phone |
| DynamoDB tables keyed by Alexa user ID; one item per appointment / list | AsyncStorage + Supabase; one JSON blob per table, keyed by Supabase user ID |
| Alexa Reminders API | Local notifications |
| Twilio bridge call | Phone dialer |

The two products currently share **code** (the engine) but not **data**. Whether to put both on one database, and what it
would cost on AWS versus Supabase, is analysed in [reports/AWS_VS_SUPABASE.md](reports/AWS_VS_SUPABASE.md).
