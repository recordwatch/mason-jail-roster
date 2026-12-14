// Guards the roster diff in /api/run against a short or unreadable roster PDF.
//
// Releases are found by diffing: a booking # in the previous roster that is
// missing from this one is logged as released. So a partial download, a
// maintenance PDF or a layout change that the parser can't read would release
// everyone it misses, save the short roster as the new baseline, and log the
// same people as new bookings once the PDF reads again.
//
// Mason holds about 50 people and one day can release 9 (2026-12-07, the
// largest day in the 7 days the live history page showed on 2026-12-12), so
// the limit is loose, like Jefferson's: stop only when MORE than half AND
// more than 10 of the previous roster are missing. A broken PDF loses most of
// the roster; a real day doesn't come close. A roster that parses to nobody is
// always refused. ALLOW_LARGE_DROP=1 (a Railway variable) accepts a real large
// drop; take it off again after the run.

export const MAX_DROP_RATIO = 0.5;
export const MAX_DROP_PEOPLE = 10;

// previous, current: Maps keyed by booking # (from extractBookings).
// previous is null on a first run.
export function rosterDropCheck(previous, current) {
  const listed = current.size;
  if (listed === 0) return { ok: false, reason: 'empty', listed, was: previous ? previous.size : 0, missing: previous ? previous.size : 0 };
  if (!previous) return { ok: true, listed, was: 0, missing: 0 };
  const was = previous.size;
  const missing = [...previous.keys()].filter(id => !current.has(id)).length;
  const tooMany = was > 0 && missing > MAX_DROP_PEOPLE && missing / was > MAX_DROP_RATIO;
  return tooMany ? { ok: false, reason: 'drop', listed, was, missing } : { ok: true, listed, was, missing };
}
