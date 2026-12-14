const db = require('../db/knex');
const signupsDb = require('../db/queries/signups');
const weeksDb = require('../db/queries/weeks');
const { normalizeTime } = require('../utils/time');
const sheetsSync = require('../services/sheetsSync');
const emailService = require('../services/email');
const groupme = require('../services/groupme');
const { checkClaimAllowed } = require('../services/claimRules');

/**
 * Port of spotUp() from Code.gs:212-242.
 */
async function spotUp(monday, dayIndex, name, time) {
  const timeNorm = normalizeTime(time);
  const signup = await signupsDb.findSignup(monday, dayIndex, name, timeNorm, '');
  if (!signup) return { error: 'Signup not found' };

  const offered = await signupsDb.updateBooking(signup, {
    spot_up_status: 'spotup',
    spot_up_orig_name: name,
    spot_up_claimed_by: '',
    spotted_up_at: new Date()
  });
  if (!offered) return { error: 'This booking has changed. Refresh and try again.' };

  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));

  // Get week config for day/meal context (used by both email and GroupMe)
  let dayMeal = 'a meal';
  try {
    const weekCfg = await weeksDb.getConfig(monday);
    const weekConfig = weekCfg ? weekCfg.config : null;
    const dayName = weekConfig && weekConfig[dayIndex] ? (weekConfig[dayIndex].day || '') : '';
    const mealType = weekConfig && weekConfig[dayIndex] ? (weekConfig[dayIndex].meal || '') : '';
    const dateStr = weekConfig && weekConfig[dayIndex] ? (weekConfig[dayIndex].date || '') : '';
    if (dayName && mealType) {
      let datePart = '';
      if (dateStr) {
        const [, mm, dd] = dateStr.split('-');
        datePart = ` (${parseInt(mm)}/${parseInt(dd)})`;
      }
      dayMeal = `${dayName} ${mealType}${datePart}`;
    }

    await emailService.sendSpotUpEmails(monday, dayIndex, name, timeNorm, weekConfig);
    sheetsSync.syncClaimTokens().catch(e => console.error('Sheets sync error (claim tokens):', e.message));
  } catch (e) {
    console.error('Spot-up email error:', e.message);
  }

  // Post to GroupMe (fire-and-forget)
  // Keep it short — "spots" command gives the full list
  const allSpots = await signupsDb.findAllAvailableSpotUps().catch(() => []);
  if (allSpots.length > 1) {
    // Find this spot's position in the list (ordered by spotted_up_at asc)
    const idx = allSpots.findIndex(s => s.id === signup.id);
    const num = idx >= 0 ? idx + 1 : allSpots.length;
    groupme.postToTopic(`${name} spotted up for ${dayMeal} — reply "claim ${num}" to claim it (${allSpots.length} spots open, "spots" to see all)`);
  } else {
    groupme.postToTopic(`${name} spotted up for ${dayMeal} — reply "claim" to claim it`);
  }

  return { status: 'ok' };
}

/**
 * Port of claimSpotUp() from Code.gs:248-279.
 * Uses SELECT ... FOR UPDATE for concurrency control.
 */
async function claimSpotUp(monday, dayIndex, originalName, time, claimerName) {
  const timeNorm = normalizeTime(time);

  const result = await db.transaction(async (trx) => {
    const signup = await signupsDb.findSpotUpForUpdate(trx, monday, dayIndex, originalName, timeNorm);
    if (!signup) return { error: 'Spot up not found or already claimed' };

    const blocked = await checkClaimAllowed(trx, signup, claimerName);
    if (blocked) return { error: blocked };

    await trx('signups').where('id', signup.id).update({
      name: claimerName,
      spot_up_status: 'claimed',
      spot_up_orig_name: signup.spot_up_orig_name || originalName,
      spot_up_claimed_by: claimerName
    });

    return { status: 'ok' };
  });

  if (result.status === 'ok') {
    sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  }
  return result;
}

/**
 * Port of unclaimSpotUp() from Code.gs:285-312.
 */
async function unclaimSpotUp(monday, dayIndex, originalName, time) {
  const timeNorm = normalizeTime(time);

  const { result, signup } = await db.transaction(async (trx) => {
    const signup = await signupsDb.findClaimedForUpdate(trx, monday, dayIndex, originalName, timeNorm);
    if (!signup) return { result: { error: 'Claimed spot not found' }, signup: null };

    await trx('signups').where('id', signup.id).update({
      name: signup.spot_up_orig_name,
      spot_up_status: 'spotup',
      spot_up_claimed_by: '',
      spotted_up_at: new Date()
    });

    return { result: { status: 'ok' }, signup };
  });

  if (result.status === 'ok') {
    sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));

    // Re-notify GroupMe that the spot is available again
    const weekCfg = await weeksDb.getConfig(monday);
    const cfg = weekCfg ? weekCfg.config : null;
    const dayInfo = cfg && cfg[dayIndex] ? cfg[dayIndex] : {};
    let dayMeal = 'a meal';
    if (dayInfo.day && dayInfo.meal) {
      let datePart = '';
      if (dayInfo.date) {
        const [, mm, dd] = dayInfo.date.split('-');
        datePart = ` (${parseInt(mm)}/${parseInt(dd)})`;
      }
      dayMeal = `${dayInfo.day} ${dayInfo.meal}${datePart}`;
    }
    const allSpots = await signupsDb.findAllAvailableSpotUps().catch(() => []);
    if (allSpots.length > 1) {
      const idx = allSpots.findIndex(s => s.id === signup.id);
      const num = idx >= 0 ? idx + 1 : allSpots.length;
      groupme.postToTopic(`${signup.spot_up_orig_name}'s ${dayMeal} spot is available again — reply "claim ${num}" to claim it (${allSpots.length} spots open, "spots" to see all)`);
    } else {
      groupme.postToTopic(`${signup.spot_up_orig_name}'s ${dayMeal} spot is available again — reply "claim" to claim it`);
    }
  }

  return result;
}

/**
 * Port of cancelSpotUp() from Code.gs:318-343.
 */
async function cancelSpotUp(monday, dayIndex, name, time) {
  const timeNorm = normalizeTime(time);
  const signup = await signupsDb.findSignup(monday, dayIndex, name, timeNorm, 'spotup');
  if (!signup || signup.spot_up_status !== 'spotup') {
    return { error: 'Spot up not found or already claimed' };
  }

  const withdrawn = await signupsDb.updateBooking(signup, {
    spot_up_status: '',
    spot_up_orig_name: '',
    spot_up_claimed_by: '',
    spotted_up_at: null
  });
  if (!withdrawn) return { error: 'Spot up not found or already claimed' };

  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));

  // Notify GroupMe so stale "claim #" numbers don't confuse people
  try {
    const weekCfg = await weeksDb.getConfig(monday);
    const cfg = weekCfg ? weekCfg.config : null;
    const dayInfo = cfg && cfg[dayIndex] ? cfg[dayIndex] : {};
    let dayMeal = 'a meal';
    if (dayInfo.day && dayInfo.meal) {
      let datePart = '';
      if (dayInfo.date) {
        const [, mm, dd] = dayInfo.date.split('-');
        datePart = ` (${parseInt(mm)}/${parseInt(dd)})`;
      }
      dayMeal = `${dayInfo.day} ${dayInfo.meal}${datePart}`;
    }
    const remaining = await signupsDb.findAllAvailableSpotUps().then(s => s.length).catch(() => 0);
    if (remaining > 0) {
      groupme.postToTopic(`${name}'s ${dayMeal} spot-up was cancelled (${remaining} spot${remaining > 1 ? 's' : ''} remaining, "spots" to refresh)`);
    } else {
      groupme.postToTopic(`${name}'s ${dayMeal} spot-up was cancelled — no spots available`);
    }
  } catch (e) {
    // fire-and-forget
  }

  return { status: 'ok' };
}

/**
 * Port of markServed() from Code.gs:370-390.
 */
async function markServed(monday, dayIndex, name, time, served) {
  const timeNorm = normalizeTime(time);
  const signup = await signupsDb.findSignup(monday, dayIndex, name, timeNorm);
  if (!signup) return { error: 'Signup not found' };

  await signupsDb.update(signup.id, {
    served_status: served ? 'served' : ''
  });

  sheetsSync.syncWeek(monday).catch(e => console.error('Sheets sync error (week):', e.message));
  return { status: 'ok' };
}

module.exports = { spotUp, claimSpotUp, unclaimSpotUp, cancelSpotUp, markServed };
