// src/tira/voice.js
// Speech in (expo-speech-recognition) and speech out (expo-speech).
//
// Speech recognition is a native module, so it is missing in Expo Go. In that
// case `recognizer.available` is false and the app falls back to typing, while
// Tira still talks back out loud.
//
// Android phones ship different speech services (Google, Samsung, Android
// System Intelligence…). Some reject options or aren't really usable even when
// listed, so Tira prefers Google's service and falls back to the others when
// one fails, instead of trusting isRecognitionAvailable() alone.

import * as Speech from 'expo-speech';
import { Linking, Platform } from 'react-native';

import brand from '../engine/brand';

let SR = null;
try {
  // eslint-disable-next-line global-require
  SR = require('expo-speech-recognition').ExpoSpeechRecognitionModule;
} catch {
  SR = null;
}

const GOOGLE_APP = 'com.google.android.googlequicksearchbox';
const ANDROID_SYSTEM_INTELLIGENCE = 'com.google.android.as';

/** Errors that mean "this service can't do it; try another one". */
const RETRY_WITH_OTHER_SERVICE = new Set([
  'service-not-allowed',
  'language-not-supported',
  'client',
  'busy',
  'not-allowed-service',
]);

const FRIENDLY = {
  'not-allowed':
    'Tira needs microphone permission. Open Settings → Apps → Tira → Permissions and allow Microphone.',
  'audio-capture': 'Tira could not use the microphone. Another app may be using it; close it and try again.',
  network:
    "Speech recognition couldn't reach the internet. Check your connection (or try mobile data) and tap the mic again.",
  'service-not-allowed':
    'No speech recognition service is available. Install or update the Google app from the Play Store, then try again.',
  'language-not-supported':
    'Your phone’s speech service doesn’t support English (US). Update the Google app, or set Google as the voice input in phone settings.',
  busy: 'The speech service is busy. Wait a moment and tap the mic again.',
  client: 'The speech service had a problem starting. Tap the mic again.',
};

function friendlyMessage(code, fallback) {
  return FRIENDLY[code] || fallback || `Tira had trouble hearing you (${code || 'unknown error'}).`;
}

/** Ordered list of Android speech services to try. */
function androidServiceCandidates() {
  let installed = [];
  let fallbackDefault = '';
  try {
    installed = SR.getSpeechRecognitionServices?.() || [];
  } catch {
    installed = [];
  }
  try {
    fallbackDefault = SR.getDefaultRecognitionService?.()?.packageName || '';
  } catch {
    fallbackDefault = '';
  }
  const ordered = [GOOGLE_APP, fallbackDefault, ANDROID_SYSTEM_INTELLIGENCE, ...installed].filter(Boolean);
  const unique = [...new Set(ordered)].filter((p) => installed.length === 0 || installed.includes(p));
  // `undefined` = let Android pick its default; always the last resort.
  return [...unique, undefined];
}

/** Ask for microphone + speech permission. */
export async function ensureVoicePermission() {
  if (!SR) return { granted: false, canAskAgain: false };
  const current = await SR.getPermissionsAsync?.().catch(() => null);
  if (current?.granted) return current;
  return SR.requestPermissionsAsync();
}

export function openAppSettings() {
  Linking.openSettings().catch(() => {});
}

/**
 * One recognition attempt with a specific service.
 * Resolves '' on silence, the transcript on success; rejects with { code }.
 */
function attempt(servicePackage, opts, register) {
  let subs = [];
  let finalText = '';
  let latest = '';
  let settled = false;

  const cleanup = () => {
    subs.forEach((s) => s?.remove?.());
    subs = [];
  };

  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };

    subs.push(
      SR.addListener('result', (event) => {
        const text = (event?.results?.[0]?.transcript || '').trim();
        // Some Android services end with an empty "final" result after the
        // partials; never let that wipe out what we already heard.
        if (text) latest = text;
        if (event?.isFinal) {
          if (text) finalText = text;
          // A final result is the answer; don't wait for 'end' (some services are slow to send it).
          if (finalText || latest) finish(resolve, finalText || latest);
        } else if (text) {
          opts.onPartial?.(text);
        }
      }),
    );
    subs.push(
      SR.addListener('error', (event) => {
        const code = event?.error;
        // Already heard something? Use it, whatever the service says afterwards.
        if (finalText || latest) {
          finish(resolve, finalText || latest);
          return;
        }
        // Silence and "no match" are normal outcomes, not failures.
        if (code === 'no-speech' || code === 'speech-timeout' || code === 'aborted' || code === 'no-match') {
          finish(resolve, '');
          return;
        }
        const err = new Error(event?.message || code || 'speech error');
        err.code = code;
        finish(reject, err);
      }),
    );
    subs.push(SR.addListener('nomatch', () => finish(resolve, finalText || latest)));
    subs.push(SR.addListener('end', () => finish(resolve, (finalText || latest).trim())));
    subs.push(
      SR.addListener('speechend', () => {
        // The last partial usually lands a few ms after end-of-speech.
        setTimeout(() => {
          if (finalText || latest) {
            finish(resolve, finalText || latest);
            try {
              SR.stop();
            } catch {
              /* already stopped */
            }
          }
        }, 350);
      }),
    );

    register({
      cancel: () => finish(resolve, null), // throw away what was heard
      done: () => finish(resolve, finalText || latest), // use what was heard so far
    });

    const options = {
      lang: 'en-US',
      interimResults: true,
      continuous: false,
      maxAlternatives: 1,
      addsPunctuation: false,
    };
    if (Platform.OS === 'android') {
      if (servicePackage) options.androidRecognitionServicePackage = servicePackage;
      // Give people a little longer to finish a sentence before cutting off.
      options.androidIntentOptions = { EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 1500 };
    } else {
      options.iosTaskHint = 'dictation';
      // Bias the recognizer toward the wake word and domain words (iOS handles this best).
      options.contextualStrings = [brand.displayName, 'appointment', 'shopping list', 'to do list', 'reschedule', 'ride'];
    }

    try {
      SR.start(options);
    } catch (e) {
      const err = new Error(e?.message || 'start failed');
      err.code = 'client';
      finish(reject, err);
    }
  });
}

/**
 * Listen for one utterance.
 * Resolves with the final transcript ('' on silence, null if cancelled).
 * Rejects with an Error whose .code / .friendly explain what went wrong.
 *
 * @param {{ onPartial?: (text: string) => void }} [opts]
 * @returns {{ promise: Promise<string|null>, stop: () => void, abort: () => void }}
 */
function listenOnce(opts = {}) {
  let controls = { cancel: () => {}, done: () => {} };
  let aborted = false;

  const promise = (async () => {
    const perm = await ensureVoicePermission();
    if (!perm?.granted) {
      const err = new Error('Microphone permission denied');
      err.code = 'not-allowed';
      err.canAskAgain = perm?.canAskAgain !== false;
      err.friendly = friendlyMessage('not-allowed');
      throw err;
    }

    const candidates = Platform.OS === 'android' ? androidServiceCandidates() : [undefined];
    let lastErr = null;
    for (const service of candidates) {
      if (aborted) return null;
      try {
        return await attempt(service, opts, (c) => {
          controls = c;
        });
      } catch (e) {
        lastErr = e;
        if (!RETRY_WITH_OTHER_SERVICE.has(e.code)) break;
      }
    }
    if (lastErr) lastErr.friendly = friendlyMessage(lastErr.code, lastErr.message);
    throw lastErr || Object.assign(new Error('Speech recognition failed'), { code: 'client' });
  })();

  return {
    promise,
    stop: () => {
      controls.done();
      try {
        SR.stop();
      } catch {
        /* already stopped */
      }
    },
    abort: () => {
      aborted = true;
      try {
        SR.abort();
      } catch {
        /* already stopped */
      }
      controls.cancel();
    },
  };
}

/** What the phone reports about speech input (for the Settings "Check microphone" button). */
export async function voiceDiagnostics() {
  if (!SR) return { module: false };
  const safe = (fn, d) => {
    try {
      return fn();
    } catch {
      return d;
    }
  };
  const perm = await SR.getPermissionsAsync?.().catch(() => null);
  return {
    module: true,
    platform: Platform.OS,
    available: safe(() => SR.isRecognitionAvailable(), null),
    services: Platform.OS === 'android' ? safe(() => SR.getSpeechRecognitionServices(), []) : [],
    defaultService: Platform.OS === 'android' ? safe(() => SR.getDefaultRecognitionService()?.packageName, '') : '',
    onDevice: safe(() => SR.supportsOnDeviceRecognition(), null),
    permission: perm ? (perm.granted ? 'granted' : perm.canAskAgain === false ? 'blocked' : 'not yet') : 'unknown',
  };
}

export const recognizer = {
  /** True when the native module is present (an installed build, not Expo Go). */
  get available() {
    return Boolean(SR);
  },
  listenOnce,
};

/**
 * Speak text; resolves when finished or interrupted.
 * @param {string} text
 * @param {{ rate?: number }} [opts]
 */
export function speak(text, opts = {}) {
  return new Promise((resolve) => {
    if (!text) {
      resolve();
      return;
    }
    Speech.stop();
    Speech.speak(text, {
      language: 'en-US',
      rate: opts.rate || 1.0,
      onDone: resolve,
      onStopped: resolve,
      onError: resolve,
    });
  });
}

export function stopSpeaking() {
  Speech.stop();
}
