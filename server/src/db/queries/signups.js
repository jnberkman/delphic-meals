const db = require('../knex');

async function getByMonday(monday) {
  return db('signups').where('monday', monday).orderBy('id');
}

async function getByMondayAndDay(monday, dayIndex) {
  return db('signups').where({ monday, day_index: dayIndex }).orderBy('id');
}

async function findSignup(monday, dayIndex, name, time, status) {
  const query = db('signups')
    .where({ monday, day_index: dayIndex })
    .whereRaw('LOWER(name) = ?', [name.toLowerCase()])
    .where('time', time);
  if (status !== undefined) query.where('spot_up_status', status);
  return query.first();
}

async function findSignupByDayAndName(monday, dayIndex, name) {
  return db('signups')
    .where({ monday, day_index: dayIndex, spot_up_status: '' })
    .whereRaw('LOWER(name) = ?', [name.toLowerCase()])
    .first();
}

// A member can have an ordinary booking and separate lunch claims on the same day.
async function updateBooking(existing, fields) {
  return db('signups').where({
    id: existing.id, time: existing.time, spot_up_status: existing.spot_up_status
  }).update(fields);
}

async function removeBooking(monday, dayIndex, name, time, status, originalName) {
  const query = db('signups').where({ monday, day_index: dayIndex, time, spot_up_status: status })
    .whereRaw('LOWER(name) = ?', [name.toLowerCase()]);
  if (status === 'claimed') query.where('spot_up_orig_name', originalName);
  return query.del();
}

async function insert(signup) {
  const [row] = await db('signups').insert(signup).returning('*');
  return row;
}

async function deleteByDayAndName(monday, dayIndex, name) {
  return db('signups')
    .where({ monday, day_index: dayIndex })
    .whereRaw('LOWER(name) = ?', [name.toLowerCase()])
    .del();
}

async function update(id, fields) {
  await db('signups').where('id', id).update(fields);
}

async function countByTime(monday, dayIndex, time) {
  const [{ count }] = await db('signups')
    .where({ monday, day_index: dayIndex, time })
    .count('* as count');
  return parseInt(count, 10);
}

async function countPartyByTime(monday, dayIndex, time, excludeId) {
  let query = db('signups')
    .where({ monday, day_index: dayIndex, time });

  if (excludeId) query = query.whereNot('id', excludeId);

  const rows = await query.select('guests');
  return rows.reduce((total, row) => {
    const guests = normalizeGuests(row.guests);
    return total + 1 + guests.length;
  }, 0);
}

function normalizeGuests(guests) {
  if (!guests) return [];
  if (Array.isArray(guests)) return guests.map(g => String(g || '').trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(guests);
    if (Array.isArray(parsed)) return parsed.map(g => String(g || '').trim()).filter(Boolean);
  } catch (e) {}
  return String(guests).split(',').map(g => g.trim()).filter(Boolean);
}

/**
 * Find a spot-up signup row for claiming.
 * Uses SELECT ... FOR UPDATE for concurrency control.
 */
async function findSpotUpForUpdate(trx, monday, dayIndex, originalName, time) {
  return trx('signups')
    .where({ monday, day_index: dayIndex, time, spot_up_status: 'spotup' })
    .where(function () {
      this.whereRaw('LOWER(spot_up_orig_name) = ?', [originalName.toLowerCase()])
        .orWhereRaw('LOWER(name) = ?', [originalName.toLowerCase()]);
    })
    .forUpdate()
    .first();
}

/**
 * Find a claimed signup row for unclaiming.
 */
async function findClaimedForUpdate(trx, monday, dayIndex, originalName, time) {
  return trx('signups')
    .where({ monday, day_index: dayIndex, time, spot_up_status: 'claimed' })
    .whereRaw('LOWER(spot_up_orig_name) = ?', [originalName.toLowerCase()])
    .forUpdate()
    .first();
}

/**
 * Find the oldest unclaimed spot-up within 2 hours for GroupMe claiming.
 * Uses SELECT ... FOR UPDATE for concurrency control.
 */
async function findOldestSpotUpForUpdate(trx) {
  return trx('signups')
    .where('spot_up_status', 'spotup')
    .whereNotNull('spotted_up_at')
    .whereRaw("spotted_up_at > NOW() - INTERVAL '2 hours'")
    .orderBy('spotted_up_at', 'asc')
    .forUpdate()
    .first();
}

/**
 * Find all unclaimed spot-ups within 2 hours.
 * Ordered by closest meal date first, then oldest spotted_up_at within the same date.
 */
async function findAllAvailableSpotUps() {
  return db('signups')
    .where('spot_up_status', 'spotup')
    .whereNotNull('spotted_up_at')
    .whereRaw("spotted_up_at > NOW() - INTERVAL '2 hours'")
    .orderByRaw("(monday::date + day_index * INTERVAL '1 day') ASC, spotted_up_at ASC");
}

/**
 * Find a specific spot-up by ID for claiming with row lock.
 */
async function findSpotUpByIdForUpdate(trx, id) {
  return trx('signups')
    .where({ id, spot_up_status: 'spotup' })
    .forUpdate()
    .first();
}

module.exports = {
  getByMonday, getByMondayAndDay, findSignup, findSignupByDayAndName,
  insert, deleteByDayAndName, updateBooking, removeBooking, update, countByTime, countPartyByTime,
  findSpotUpForUpdate, findClaimedForUpdate, findOldestSpotUpForUpdate,
  findAllAvailableSpotUps, findSpotUpByIdForUpdate
};
