import fs from 'fs';
import PDFParser from 'pdf-parse';
import { parseBookingDate, toIsoDateTime, extractLabeledDate } from './utils.js';
import { RELEASE_STATS_URL, RELEASE_STATS_HISTORY_FILE, RELEASE_TYPE_NAMES } from './config.js';
import { insertRelease } from './events.js';
import { archiveRawPdf } from './pdf-archive.js';

// Lines in the release PDF that belong to the report, not to a release.
const RELEASE_PDF_BOILERPLATE = /^(Total Bail Payment|Report Includes|Mason County Emergency Communications|Bail and Release Information|Date\/Time Out)/i;

// A name suffix (Jr, Sr, II, III, IV) sits right before the release type in the
// PDF, so it gets glued onto it. Old format: "SMITH, JOHN D. JR" + "RPR" reads
// "...JRRPR" (that is the JR suffix plus RPR, not a "Jail Release Record" code).
// New format: "...JrAdult, Released to Own Custody". Both used to be stored with
// the suffix inside the release type and missing from the name, so the release
// could not be matched to its booking by name.
const NAME_SUFFIX_OLD = /^(.+?)[\s.]+(JR|SR|IV|III|II)\.?\s*(R[A-Z]{2,3}|BM)$/;

// The roster writes initials without a period ("DOE, JANE A"), so the period
// before a suffix goes too: "SMITH, JOHN D. JR" -> "SMITH, JOHN D JR".
function joinNameSuffix(head, suffix) {
  return head.replace(/[.\s]+$/, '') + ' ' + suffix.toUpperCase();
}

// Turns the release PDF's text into a Map of name -> release details.
// Kept separate from the fetch so it can be tested on plain text.
function parseReleaseStatsText(text) {
  const releaseMap = new Map();
  const lines = text.split('\n').map(l => l.trim()).filter(l => l);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Look for lines starting with date/time
    const dateMatch = line.match(/^(\d{2}\/\d{2}\/\d{2})\s+(\d{2}:\d{2}:\d{2})(.*)$/);
    if (!dateMatch) continue;

    const date = dateMatch[1];
    const time = dateMatch[2];
    let rest = dateMatch[3].trim();

    // Accumulate subsequent lines that are part of this record
    let fullText = rest;
    let j = i + 1;

    // Keep adding lines until we hit another date, the report's own text
    // (the closing "Total Bail Payment" line, or a page or report header),
    // or run out. Without the boilerplate stop, "Total Bail Payment: $x"
    // was glued onto the last release, which then failed to parse and was
    // dropped: a PDF with one release read as zero.
    while (j < lines.length && !/^\d{2}\/\d{2}\/\d{2}/.test(lines[j]) && !RELEASE_PDF_BOILERPLATE.test(lines[j])) {
      fullText += ' ' + lines[j];
      j++;
    }

    // Parse the complete record. Two formats exist:
    //
    // Old (pre-Oct 2026): NAME + 2-5 uppercase code + time + bail
    //   "BARNACASCEL, LEON D.RNF3 d 3 h 27 m$0.00"
    //
    // New (Oct 2026+): NAME (all caps) + full English type (mixed case) + time + bail
    //   "BENTLEY, JONATHAN T.Adult, Released to Own Custody 1 d 2 h 14 m$0.00"
    //
    // Detect by searching for the first capital→lowercase transition in the
    // name+type portion: names are ALL CAPS, so the first Cap+lower pair
    // marks the start of the new-style release type text.

    // Strip time+bail from the end first.
    const timeBailMatch = fullText.match(/^(.+?)\s*(\d+\s*d\s*\d+\s*h\s*\d+\s*m)\s*\$?([\d,]+\.\d{2})\s*$/);
    if (!timeBailMatch) continue;

    const nameAndType = timeBailMatch[1];
    const timeServed  = timeBailMatch[2];
    const bail        = timeBailMatch[3];

    let cleanName, releaseType;
    const releaseTypeStart = nameAndType.search(/[A-Z][a-z]/);
    if (releaseTypeStart !== -1) {
      // New format: split at the capital→lowercase transition.
      cleanName   = nameAndType.slice(0, releaseTypeStart).replace(/[.\s]+$/, '').trim();
      releaseType = nameAndType.slice(releaseTypeStart).trim();
      // "Jr"/"Sr" is itself capital→lowercase, so it starts the "type" ("JrAdult, ...").
      const sfx = releaseType.match(/^(Jr|Sr)(?=[A-Z][a-z])/);
      if (sfx) {
        cleanName   = joinNameSuffix(cleanName, sfx[1]);
        releaseType = releaseType.slice(sfx[1].length);
      } else if (/(?:^|[\s.])(?:IV|III|II)$/.test(cleanName)) {
        // II/III/IV are all caps, so they stay on the name already; just drop
        // the period before them.
        cleanName = cleanName.replace(/[.\s]+(IV|III|II)$/, ' $1');
      }
    } else {
      const suffixed = nameAndType.match(NAME_SUFFIX_OLD);
      if (suffixed) {
        // Old format with a name suffix: JR/SR/II/III/IV + the real code.
        cleanName   = joinNameSuffix(suffixed[1], suffixed[2]);
        releaseType = suffixed[3];
      } else {
        // Old format: 2-5 uppercase code at the end of the name+type portion.
        const oldCode = nameAndType.match(/^(.+?)\s*([A-Z]{2,5})$/);
        if (!oldCode) continue;
        cleanName   = oldCode[1].trim().replace(/\.\s*$/, '');
        releaseType = oldCode[2];
      }
    }

    if (!cleanName) continue;

    releaseMap.set(cleanName, {
      releaseDateTime: toIsoDateTime(date, time),
      releaseType,
      timeServed: timeServed.replace(/\s+/g, ''),
      bail: `$${bail}`
    });

    // Skip the lines we consumed.
    i = j - 1;
  }

  return releaseMap;
}

async function fetchReleaseStats() {
  try {
    const response = await fetch(RELEASE_STATS_URL);
    if (!response.ok) return new Map();

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    await archiveRawPdf(buffer, RELEASE_STATS_URL, response);
    const result = await PDFParser(buffer);

    const releaseMap = parseReleaseStatsText(result.text);

    console.log(`✓ Parsed ${releaseMap.size} releases from PDF`);

    // Save new entries to history file (dedup by name+releaseDateTime)
    try {
      let history = [];
      if (fs.existsSync(RELEASE_STATS_HISTORY_FILE)) {
        history = JSON.parse(fs.readFileSync(RELEASE_STATS_HISTORY_FILE, 'utf-8'));
      }
      const existingKeys = new Set(history.map(e => e.name + '|' + e.releaseDateTime));
      let newCount = 0;
      for (const [name, info] of releaseMap.entries()) {
        const key = name + '|' + info.releaseDateTime;
        if (!existingKeys.has(key)) {
          history.push({ name, ...info });
          existingKeys.add(key);
          newCount++;
        }
      }
      if (newCount > 0) {
        fs.writeFileSync(RELEASE_STATS_HISTORY_FILE, JSON.stringify(history, null, 2));
        console.log(`✓ Saved ${newCount} new releases to history (total: ${history.length})`);
      }
    } catch (e) {
      console.error('Error saving release stats history:', e);
    }

    // Dual-write: also insert into SQLite. The releases table's UNIQUE
    // constraint on (name, release_date_time) handles dedup, same as the
    // existingKeys check above does for the JSON file.
    try {
      for (const [name, info] of releaseMap.entries()) {
        insertRelease({ name, releaseDateTime: info.releaseDateTime, releaseType: info.releaseType, timeServed: info.timeServed, bail: info.bail });
      }
    } catch (e) {
      console.error('Error saving release stats to SQLite:', e);
    }

    return releaseMap;
  } catch (error) {
    console.error('Error fetching release stats:', error);
    return new Map();
  }
}

// Compute actual time served from book date string → release date string.
// Both dates are in our ISO storage format ("YYYY-MM-DDTHH:MM:SS").
// We calculate this ourselves rather than trusting the PDF's own time-served field,
// which tracks time in the current booking stint and can be far shorter than reality.
function computeTimeServed(bookDateStr, releaseDateTimeStr) {
  try {
    const booked = parseBookingDate(bookDateStr);
    const released = parseBookingDate(releaseDateTimeStr);
    if (!booked || !released || isNaN(booked) || isNaN(released)) return null;
    const diffMs = released - booked;
    if (diffMs <= 0) return null;
    const totalMins = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMins / 1440);
    const hours = Math.floor((totalMins % 1440) / 60);
    const mins = totalMins % 60;
    return `${days}d${hours}h${mins}m`;
  } catch (e) {
    return null;
  }
}

// The release PDF is matched to a booking by name only, so a match is used
// only when its release time is a real date and time (YYYY-MM-DDTHH:MM:SS
// that survives a round trip, so "2026-13-45T..." doesn't roll over into a
// different day) and is not before the booking. Anything else (a date with
// no time, unparseable text, or a same-name release from an earlier stay)
// returns null, and the caller falls back to the time we noticed the
// release. With no usable book date there's nothing to compare against, so
// a parseable time is accepted.
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function usableReleaseInfo(releaseInfo, bookDate) {
  if (!releaseInfo || typeof releaseInfo.releaseDateTime !== 'string') return null;
  const m = releaseInfo.releaseDateTime.match(ISO_DATE_TIME);
  if (!m) return null;
  const released = parseBookingDate(releaseInfo.releaseDateTime);
  if (!released || isNaN(released)) return null;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  if (released.getFullYear() !== y || released.getMonth() + 1 !== mo || released.getDate() !== d ||
      released.getHours() !== h || released.getMinutes() !== mi || released.getSeconds() !== se) {
    return null;
  }
  const booked = (bookDate && bookDate !== 'Unknown') ? parseBookingDate(bookDate) : null;
  if (booked && !isNaN(booked) && released < booked) return null;
  return releaseInfo;
}

// Format functions
function formatBooked(b) {
  const chargeText = b.charges && b.charges.length > 0 ? b.charges.join(", ") : "None listed";
  return b.name + " | Booked: " + b.bookDate + " | Charges: " + chargeText;
}
function formatReleased(b, stats, isPending = false) {
  const chargeText = b.charges && b.charges.length > 0 ? b.charges.join(", ") : "None listed";
  const releaseInfo = usableReleaseInfo(stats.get(b.name), b.bookDate);
  if (releaseInfo) {
    const bailAmount = parseFloat(releaseInfo.bail.replace(/[$,]/g, ''));
    const bailText = bailAmount > 0 ? " | Bail Posted: " + releaseInfo.bail : "";

    // Compute time served from the roster's actual book date → PDF's release date/time.
    // The PDF's own time-served field tracks time in the current stint only and is often wrong.
    const computed = (b.bookDate && b.bookDate !== 'Unknown')
      ? computeTimeServed(b.bookDate, releaseInfo.releaseDateTime)
      : null;
    const timeServedStr = computed || releaseInfo.timeServed;

    return {
      text: b.name + " | Released: " + releaseInfo.releaseDateTime +
            " | Time served: " + timeServedStr +
            bailText +
            " (" + (RELEASE_TYPE_NAMES[releaseInfo.releaseType] || releaseInfo.releaseType) + ")" +
            " | Charges: " + chargeText,
      hasPendingDetails: false
    };
  }

  // No match in release PDF — compute time served from book date to detection time.
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const releaseDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const computedNoMatch = (b.bookDate && b.bookDate !== 'Unknown')
    ? computeTimeServed(b.bookDate, releaseDate)
    : null;
  const timeServedSuffix = computedNoMatch ? ' | Time served: ' + computedNoMatch : '';

  return {
    text: b.name + " | Released: " + releaseDate + timeServedSuffix + " | Charges: " + chargeText,
    hasPendingDetails: false
  };
}

// Releases stored before 2026-12-27 can carry codes like JRRCB, SRRPR or IIRBM.
// These are not "Jail Release Record" / "Sheriff Release Record" codes: they are
// the person's name suffix (JR, SR, II) glued onto the real code (RCB, RPR, RBM)
// by the old PDF parser. The parser now keeps the suffix on the name. This still
// strips the prefix so those older rows count under the plain code in stats.
function resolveReleaseTypeCode(code) {
  if (!code) return code;
  const upper = code.toUpperCase().trim();
  for (const prefix of ['JRR', 'SRR', 'IIR']) {
    if (upper.startsWith(prefix) && upper.length > prefix.length) {
      const base = 'R' + upper.slice(prefix.length);
      if (Object.prototype.hasOwnProperty.call(RELEASE_TYPE_NAMES, base)) return base;
    }
  }
  return upper;
}

// Normalize release type codes into consolidated buckets
function normalizeReleaseType(code) {
  if (!code) return 'UNK';
  const upper = resolveReleaseTypeCode(code);
  if (['RPR', 'ROA'].includes(upper)) return 'PR';
  if (['RBB', 'RCB'].includes(upper)) return 'BAIL';
  if (['RNHM', 'MIS'].includes(upper)) return 'NO_HOLD';
  return upper;
}

// Normalize charge strings to collapse near-duplicates
function normalizeCharge(charge) {
  if (!charge) return '';
  // Strip a leading RCW-style statute citation — e.g. "46.61.021", "9A.56.360",
  // "9a.56.360" (lowercase title letter), optionally followed by a subsection
  // like "(6)(A)", with or without a space before the offense text — and
  // separately strip a bare leading parenthetical qualifier like "(O)" when
  // there's no statute code at all (e.g. "(O)Traffic Accident"). Real
  // production data has all of these variants.
  let c = charge.trim()
    .replace(/^\d+[A-Za-z]?(\.\d+)*(\([^)]*\))*\s*/, '')
    .replace(/^\([^)]*\)\s*/, '')
    .trim();
  const u = c.toUpperCase();

  // Below, several categories fold together charges that read as distinct
  // offenses but are, per the site operator's own review of the data,
  // the same real-world category — often two fragments of one offense
  // description that wrapped across lines in the source PDF (see the
  // continuation-joining fix in parser.js), other times just inconsistent
  // labeling of the same charge across records.
  if (/^PROBATION$|PROBATION.*(VIOL|VIO)|PAROLE.*(VIOL|VIO)/.test(u))                   return 'PROBATION VIOLATION';
  // "Assault, Simple" is one real charge (a comma-qualified degree, seen
  // directly in production roster PDF text), but the charges field is
  // comma-split into individual charges upstream, so "Simple" arrives here
  // as its own fragment -- it means "Simple Assault", not a drug charge.
  if (/^ASSAULT|SIMPLE ASSAULT|^KNIFE$|^SIMPLE$/.test(u))                               return 'ASSAULT';
  if (/CONTROLLED SUBSTANCE|SIMPLE POSSESSION|^POSESSION$|^CONT SUBST$|PARAPHENALIA|PARAPHERNALIA/.test(u)) return 'DRUG POSSESSION';
  if (/^PROTECT$|VIOLATION.*(NO.CONTACT|NCO)|NO.CONTACT.*(VIOL|VIO)|PROPECT|PROTECT.*ORDER|PROTECTION.*ORDER/.test(u)) return 'PROTECTION ORDER VIOLATION';
  if (/FAILURE.TO.APPEAR|WARRANT.ARREST/.test(u))                                        return 'FAILURE TO APPEAR';
  if (/SEX OFFENSE|SEX.*OFFENDER/.test(u))                                               return 'SEX OFFENSE';
  if (/STRONGARM/.test(u))                                                               return 'Robbery/Burglary (Strongarm)';
  if (/^RESISTING$|INTERFERING.*POLICE|OBSTRUCTING.*JUSTICE|^POLICE$/.test(u))           return 'RESISTING/OBSTRUCTING LAW ENFORCEMENT';
  if (/^BURGLARY|^RESIDENT$|UNLAWF.*ENT/.test(u))                                        return 'BURGLARY';
  if (/^THEFT$|^PROPERTY$/.test(u))                                                      return 'THEFT';
  if (/^THREATENING|^INTIMIDATION/.test(u))                                              return 'THREATENING/INTIMIDATION';
  if (/^KIDNAPPING|^ABDUCTION/.test(u))                                                  return 'KIDNAPPING';
  if (/^RECEIVE$|POSESS.*STOLEN|POSSESS.*STOLEN/.test(u))                                return 'RECEIVING/POSSESSING STOLEN PROPERTY';
  if (/FRAUD|FORGERY|^CREDIT CARD$|IMPERSONATION/.test(u))                               return 'FRAUD';
  if (/\bDUI\b|^ALCOHOL OFFENSE$/.test(u))                                               return 'DUI / ALCOHOL OFFENSE';
  if (/^VEHICLE:\s*AUTOMOBILE$|FROM MTR VEH/.test(u))                                    return 'THEFT FROM MOTOR VEHICLE';
  if (/^ALL OTHER$|^OTHER$|^NOT CLASSIFIED$/.test(u))                                    return 'OTHER';

  return c.trim();
}

// Broad category for a (normalizeCharge-normalized) charge string, used to
// answer "what share of arrestees had a charge of this general type" — a
// coarser grouping than normalizeCharge's near-duplicate collapsing above.
function categorizeChargeType(charge) {
  if (!charge) return 'Other';
  const u = charge.toUpperCase();

  if (/^ASSAULT$|THREATENING\/INTIMIDATION|^KIDNAPPING$|SEX OFFENSE|^ROBBERY|STRONGARM|DOMESTIC VIOLENCE|NEGLIGENT HOMICIDE|FORCIBLE RAPE/.test(u))
    return 'Violent Crime';
  if (/^THEFT$|^BURGLARY$|RECEIVING\/POSSESSING STOLEN PROPERTY|THEFT FROM MOTOR VEHICLE|^FRAUD$|^VANDALISM$|^TRESPASSING$|CRIMINAL MISCHIEF|^ARSON$|VEHICLE THEFT TOOLS/.test(u))
    return 'Property Crime';
  if (/DRUG POSSESSION/.test(u))
    return 'Drug Offense';
  if (/DUI \/ ALCOHOL OFFENSE|^TRAFFIC OFFENSE$|^TRAFFIC ACCIDENT$|^HIT AND RUN$/.test(u))
    return 'DUI / Traffic';
  if (/^OTHER WEAPON$|^WEAPONS OFFENSE$|^EXPLOSIVES$|INCENDIARY PROBLEM/.test(u))
    return 'Weapons Offense';
  if (/PROBATION VIOLATION|FAILURE TO APPEAR|PROTECTION ORDER VIOLATION|FAILURE COMPLY COND|^COURT COMMITMENT$/.test(u))
    return 'Court / Supervision Violation';
  if (/RESISTING\/OBSTRUCTING LAW ENFORCEMENT/.test(u))
    return 'Resisting/Obstructing Law Enforcement';
  if (/^DISORDERLY CONDUCT$|^PROSTITUTION$|BUSINESS OR LICENSE VIOLATION|ANIMAL PROBLEM/.test(u))
    return 'Public Order';

  return 'Other';
}

// Helper function to extract date from log line
function extractDateFromLine(line) {
  const booked = extractLabeledDate(line, 'Booked');
  if (booked) return booked;

  const released = extractLabeledDate(line, 'Released');
  if (released) return released;

  // If no valid date found, return current date
  return new Date();
}

export {
  fetchReleaseStats,
  computeTimeServed,
  formatBooked,
  formatReleased,
  parseReleaseStatsText,
  usableReleaseInfo,
  normalizeReleaseType,
  resolveReleaseTypeCode,
  normalizeCharge,
  categorizeChargeType,
  extractDateFromLine
};
