const weeksDb = require('../db/queries/weeks');
const signupsDb = require('../db/queries/signups');
const { normalizeTime, getLunchSlot } = require('../utils/time');
const { buildDefaultConfig, DEFAULT_CAPS } = require('../utils/weekHelpers');
const mealFreeze = require('../utils/mealFreeze');
const { presentWeek } = require('../utils/weekView');
const sheetsSync = require('../services/sheetsSync');

function normalizeGuests(guests) {
  if (!guests) return [];
  if (typeof guests === 'string') {
    try {
      const parsed = JSON.parse(guests);
      if (Array.isArray(parsed)) guests = parsed;
    } catch (e) {}
  }
  const list = Array.isArray(guests)
    ? guests
    : String(guests).split(',');

  return list
    .map(name => String(name || '').trim())
    .filter(Boolean);
}

function getCapForEntry(weekCfg, caps, dayIdx, timeStr) {
  const day = weekCfg && weekCfg.config && weekCfg.config[dayIdx];
  const customSlot = day && Array.isArray(day.slots)
    ? day.slots.find(slot => normalizeTime(slot.time || slot) === timeStr)
    : null;
  if (customSlot && customSlot.cap != null && Number(customSlot.cap) > 0) {
    return Number(customSlot.cap);
  }

  const weekCaps = (weekCfg && weekCfg.caps) || {};
  const capFor = key => weekCaps[key] || caps[key] || DEFAULT_CAPS[key] || 50;

  if (timeStr === '7:30 PM') return capFor('dinner');
  const lunch = getLunchSlot(timeStr);
  return capFor(lunch ? lunch.cap : 'slot12');
}

function getGuestLimitPerSignup(weekCfg, caps) {
  const configured = weekCfg && weekCfg.caps && weekCfg.caps.guestLimitPerSignup != null
    ? weekCfg.caps.guestLimitPerSignup
    : caps.guestLimitPerSignup;
  const limit = parseInt(configured || '0', 10);
  return Number.isFinite(limit) && limit > 0 ? limit : 0;
}

/**
 * Port of getWeek() from Code.gs:870-886.
 */
async function getWeek(monday, audience) {
  const weekCfg = await weeksDb.getConfig(monday);
  const config = weekCfg ? weekCfg.config : buildDefaultConfig(monday);
  const caps = weekCfg ? weekCfg.caps : DEFAULT_CAPS;
  const freeze = mealFreeze.forWeek(monday, weekCfg);

  const rows = await signupsDb.getByMonday(monday);
  const signups = {};
  for (const row of rows) {
    const dayIdx = row.day_index;
    if (!signups[dayIdx]) signups[dayIdx] = [];
    signups[dayIdx].push({
      name: row.name || '',
      diet: row.diet || 'No Dietary Restrictions',
      allergies: row.allergies || '',
      time: normalizeTime(row.time),
      early: row.early,
      notes: row.notes || '',
      guests: normalizeGuests(row.guests),
      timestamp: row.timestamp ? row.timestamp.toISOString() : '',
      gradGasman: row.grad_gasman,
      spotUpStatus: row.spot_up_status || '',
      spotUpOrigName: row.spot_up_orig_name || '',
      spotUpClaimedBy: row.spot_up_claimed_by || '',
      servedStatus: row.served_status || ''
    });
  }

  const week = presentWeek({
    monday,
    config,
    signups,
    caps,
    freezeDate: freeze.override,
    freezeAt: freeze.at.toISOString()
  }, audience);
  return { ...week, spotUpEnabled: audience?.spotUpEnabled !== false };
}

/**
 * Port of addSignups() from Code.gs:889-930.
 */
async function addSignups(monday, entries, caps, actor) {
  // Ensure week config exists
  let weekCfg = await weeksDb.getConfig(monday);
  if (!weekCfg) {
    const defaultCfg = buildDefaultConfig(monday);
    const mergedCaps = { ...DEFAULT_CAPS, ...caps };
    await weeksDb.upsertConfig(monday, defaultCfg, mergedCaps, '');
    weekCfg = await weeksDb.getConfig(monday);
  }

  const guestLimitPerSignup = getGuestLimitPerSignup(weekCfg, caps);
  const freeze = mealFreeze.forWeek(monday, weekCfg);
  const now = Date.now();

  let added = 0, updated = 0, full = 0, frozen = 0, guestLimit = 0;
  const savedDays = [];
  const changedDays = [];

  for (const entry of entries) {
    const dayIdx = entry.dayIndex;
    if (freeze.closedReason(dayIdx, actor, now)) {
      frozen++;
      continue;
    }

    const guests = normalizeGuests(entry.guests);
    if (guestLimitPerSignup > 0 && guests.length > guestLimitPerSignup) {
      guestLimit++;
      continue;
    }

    const partySize = 1 + guests.length;

    // Check capacity
    const timeStr = normalizeTime(entry.time);
    const existing = await signupsDb.findSignupByDayAndName(monday, dayIdx, entry.name);
    if (entry.previousTime !== undefined && entry.previousTime !== (existing?.time || '')) {
      changedDays.push(dayIdx);
      continue;
    }
    const timeCount = await signupsDb.countPartyByTime(monday, dayIdx, timeStr, existing ? existing.id : null);
    const cap = getCapForEntry(weekCfg, caps, dayIdx, timeStr);

    if (timeCount + partySize > cap) { full++; continue; }

    const fields = {
      monday,
      day_index: dayIdx,
      name: entry.name,
      diet: entry.diet || 'No Dietary Restrictions',
      allergies: entry.allergies || '',
      time: timeStr,
      early: entry.early || false,
      notes: entry.notes || '',
      guests: JSON.stringify(guests),
      grad_gasman: entry.gradGasman || false
    };
    if (existing) {
      // Member rosters deliberately omit diet and allergies. A time change must
      // not replace these private fields with a blank browser profile.
      if (entry.keepDietary) {
        delete fields.diet;
        const extra = String(entry.accommodations || '').trim();
        fields.allergies = [...new Set([existing.allergies, extra].filter(Boolean))].join(', ');
      }
      if (!await signupsDb.updateBooking(existing, fields)) {
        changedDays.push(dayIdx);
        continue;
      }
      updated++;
    } else {
      await signupsDb.insert(fields);
    }
    added++;
    savedDays.push(dayIdx);
  }

  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  if (frozen > 0 && added === 0 && full === 0 && guestLimit === 0) {
    return { added, updated, full, frozen, guestLimit, error: 'Sign-ups are closed for this week' };
  }
  return { added, updated, full, frozen, guestLimit, savedDays, changedDays };
}

/**
 * Port of removeSignup() from Code.gs:932-948.
 */
async function removeSignup(monday, dayIndex, name, time, actor, status = '', originalName = '') {
  const closed = mealFreeze.forWeek(monday, await weeksDb.getConfig(monday))
    .closedReason(dayIndex, actor, Date.now());
  if (closed) return { error: closed };
  const removed = await signupsDb.removeBooking(
    monday, dayIndex, name, normalizeTime(time), actor?.isAdmin ? status : '', originalName
  );
  if (!removed) return { error: 'This booking has changed. Refresh the week and try again.' };
  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  return { removed: true };
}

/**
 * Port of setWeekConfig() from Code.gs:950-966.
 */
async function setWeekConfig(monday, config, caps, freezeDate) {
  const invalid = mealFreeze.checkOverride(freezeDate);
  if (invalid) return { error: invalid };
  await weeksDb.upsertConfig(monday, config, caps, freezeDate);
  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  return { status: 'ok' };
}

/**
 * Admin-only add of a single signup. Skips capacity caps. The freeze gate
 * still runs; an admin actor passes it.
 */
async function adminAddSignup(monday, dayIndex, name, time, actor) {
  if (!name || !String(name).trim()) {
    return { error: 'Name is required' };
  }

  let weekCfg = await weeksDb.getConfig(monday);
  if (!weekCfg) {
    const defaultCfg = buildDefaultConfig(monday);
    await weeksDb.upsertConfig(monday, defaultCfg, DEFAULT_CAPS, '');
    weekCfg = await weeksDb.getConfig(monday);
  }

  const closed = mealFreeze.forWeek(monday, weekCfg).closedReason(dayIndex, actor, Date.now());
  if (closed) return { error: closed };

  const cleanName = String(name).trim();
  const timeStr = normalizeTime(time);

  await signupsDb.deleteByDayAndName(monday, dayIndex, cleanName);

  await signupsDb.insert({
    monday,
    day_index: dayIndex,
    name: cleanName,
    diet: 'No Dietary Restrictions',
    allergies: '',
    time: timeStr,
    early: false,
    notes: '',
    grad_gasman: false
  });

  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  return { added: 1, name: cleanName };
}

module.exports = { getWeek, addSignups, removeSignup, setWeekConfig, adminAddSignup };
