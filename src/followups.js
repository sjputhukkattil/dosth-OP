// "Needs a human": calls a person on the team should return (2026-12-12).
// Types: booking_unfinished, ai_error, ai_silent, reminder_failed, emergency.
// One open item per key, so a retry or a second report never makes a duplicate.

import * as D from './dates.js';

export const LABELS = {
  booking_unfinished: 'Booking not finished',
  ai_error: 'AI error',
  ai_silent: 'AI went silent',
  reminder_failed: 'Reminder call failed',
  emergency: 'Emergency words',
  needs_help: 'Dosth could not understand: call back to book',
  booking_limit: 'Booking limit reached (3 upcoming)',
};

export function raise(store, { key, type, phone = null, name = null, reason = '', at = null, ref = null }) {
  if (key && store.list('followups').some((f) => f.key === key)) return null;
  return store.add('followups', {
    key: key || null, type, phone, name, reason: String(reason).slice(0, 400),
    at: at || D.nowIST(), ref, status: 'open', doneAt: null, doneBy: null, note: null, bookingId: null,
  });
}

// A booking for this number closes its open "booking not finished" / error items.
export function closeForBooking(store, phone, bookingId, by) {
  for (const f of store.list('followups')) {
    if (f.status === 'open' && f.phone === phone && f.type !== 'emergency' && f.type !== 'reminder_failed') {
      store.update('followups', f.id, { status: 'done', doneAt: D.nowIST(), doneBy: by, bookingId, note: f.note || 'booked' });
    }
  }
}
