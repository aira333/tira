// src/engine/dialogue/pastCheck.js
// Appointments can't be booked or moved into the past. Uses the phone's local clock.

function localYMD(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function spokenDate(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return `${MONTHS[m - 1]} ${d}`;
}

function spokenTime(hhmm) {
  const [h, min] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(h)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return min ? `${h12}:${String(min).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`;
}

/**
 * @returns {null | { which: 'date'|'time', notice: string }}
 *   'date' → the day itself has passed; 'time' → today, but that time has passed.
 */
function pastProblem(date, time, now = new Date()) {
  if (!date) return null;
  const today = localYMD(now);
  if (date < today) {
    return { which: 'date', notice: `${spokenDate(date)} has already passed.` };
  }
  if (time) {
    const [y, m, d] = date.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    const when = new Date(y, m - 1, d, hh, mm || 0);
    if (when.getTime() <= now.getTime()) {
      return date === today
        ? { which: 'time', notice: `It's already past ${spokenTime(time)} today.` }
        : { which: 'date', notice: `${spokenDate(date)} at ${spokenTime(time)} has already passed.` };
    }
  }
  return null;
}

/** True when the words name a day, so a bare time ("move it to 3 pm") keeps the old date. */
function hasExplicitDate(text) {
  return /\b(today|tonight|tomorrow|yesterday|ago|this morning|this afternoon|this evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|next week|this week|weekend|\d{1,2}(?:st|nd|rd|th)\b|\d{1,2}\/\d{1,2})/i.test(
    String(text || ''),
  );
}

module.exports = { pastProblem, hasExplicitDate, localYMD };
