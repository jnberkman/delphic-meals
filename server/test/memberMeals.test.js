'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const meals = require('../src/handlers/meals');
const weeks = require('../src/db/queries/weeks');
const signups = require('../src/db/queries/signups');
const sheets = require('../src/services/sheetsSync');
const { buildDefaultConfig } = require('../src/utils/weekHelpers');

const monday = '2099-01-05';
const actor = { isAdmin: false };
const entry = { name: 'Casey', dayIndex: 0, time: '12:30 PM' };

function mockWeek(t) {
  t.mock.method(weeks, 'getConfig', async () => ({
    config: buildDefaultConfig(monday),
    caps: { slot12: 1, slot1230: 10 }
  }));
  t.mock.method(sheets, 'syncWeek', async () => {});
}

test('a time edit preserves hidden diet, accepts guest removal and reports only saved days', async t => {
  mockWeek(t);
  const existing = { id: 3, time: '11:30 AM', allergies: 'almonds', diet: 'Vegan' };
  t.mock.method(signups, 'findSignupByDayAndName', async (_, i) => i === 0 ? existing : null);
  t.mock.method(signups, 'countPartyByTime', async () => 1);
  const update = t.mock.method(signups, 'updateBooking', async () => 1);
  const insert = t.mock.method(signups, 'insert', async () => {});
  const result = await meals.addSignups(monday, [
    { ...entry, previousTime: existing.time, guests: [], keepDietary: true },
    { ...entry, dayIndex: 1, time: '12:00 PM' }
  ], { slot12: 50 }, actor);
  assert.deepEqual(result.savedDays, [0]);
  assert.equal(result.full, 1);
  assert.equal(insert.mock.callCount(), 0);
  const [target, fields] = update.mock.calls[0].arguments;
  assert.equal(target.id, existing.id);
  assert.equal(fields.time, entry.time);
  assert.equal(fields.guests, '[]');
  assert.equal(fields.allergies, existing.allergies);
  assert.equal(Object.hasOwn(fields, 'diet'), false);
});

test('a stale time change is not silently turned into a new booking', async t => {
  mockWeek(t);
  t.mock.method(signups, 'findSignupByDayAndName', async () => null);
  const insert = t.mock.method(signups, 'insert', async () => {});
  const result = await meals.addSignups(monday, [{ ...entry, previousTime: '12:00 PM' }], {}, actor);
  assert.deepEqual(result.changedDays, [0]);
  assert.deepEqual(result.savedDays, []);
  assert.equal(insert.mock.callCount(), 0);
});

test('member cancellation targets the ordinary booking at that time, even alongside a claim', async t => {
  mockWeek(t);
  const remove = t.mock.method(signups, 'removeBooking', async () => 1);
  await meals.removeSignup(monday, 0, entry.name, entry.time, actor, 'claimed', 'Taylor');
  assert.deepEqual(remove.mock.calls[0].arguments.slice(0, 5), [monday, 0, entry.name, entry.time, '']);
});

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function frontendFunction(name) {
  const match = html.match(new RegExp('^(?:async )?function ' + name + '[(][^]*?^}', 'm'));
  assert.ok(match, name);
  return match[0];
}

test('week drafts keep guests and notes separate and respect an explicitly cleared guest list', () => {
  const notes = { value: 'Late arrival' };
  const context = vm.createContext({
    document: { getElementById: () => notes }, toggleGeneralNotes() {},
    draftWeek: monday, mealDrafts: new Map(), expandedDay: 0,
    selectedDays: new Set([0]), selectedTimes: { 0: entry.time }, dayOptions: { 0: { guests: [] } }
  });
  vm.runInContext(frontendFunction('switchDraft'), context);
  context.switchDraft('2099-01-12');
  assert.equal(context.selectedDays.size, 0);
  assert.equal(notes.value, '');
  context.switchDraft(monday);
  assert.equal(notes.value, 'Late arrival');
  assert.equal(context.selectedTimes[0], entry.time);
  assert.deepEqual(context.dayOptions[0].guests, []);
});

test('a late week response cannot overwrite the newly selected week', async () => {
  const input = { value: monday };
  const requests = {};
  const painted = [];
  const context = vm.createContext({
    currentUser: { name: 'Casey' }, currentWeekData: null, clearMemberWeek() {}, weekRequest: 0, viewMonday: '', viewEnabledDays: [],
    document: { getElementById: id => id === 'weekSelect' ? input : { style: {}, replaceChildren() {} } },
    apiCall: (_, { monday }) => new Promise(resolve => { requests[monday] = resolve; }),
    switchDraft() {}, storedWeek() {}, rememberWeek: () => true, updateSubmitButton() {},
    renderMemberWeek: week => painted.push(week.monday)
  });
  vm.runInContext(frontendFunction('loadWeekData'), context);
  const first = context.loadWeekData();
  input.value = '2099-01-12';
  const second = context.loadWeekData();
  requests[input.value]({ monday: input.value });
  await second;
  requests[monday]({ monday });
  await first;
  assert.deepEqual(painted, [input.value]);
});

test('reverting a booking removes its draft while edits to guests or accommodations still count', () => {
  const ctx = vm.createContext({});
  for (const name of ['normalizeGuestNames', 'mealOptions', 'mealChanged']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  const saved = { time: '12:30 PM', guests: ['Taylor'], early: true };
  const opts = ctx.mealOptions(saved);
  assert.equal(ctx.mealChanged(opts, '12:00 PM', saved), true);
  assert.equal(ctx.mealChanged(opts, saved.time, saved), false);
  for (const change of [{ guests: [] }, { guests: ['Morgan'] }, { accommodations: 'No nuts' },
    { early: false }, { replaceDietary: true }]) {
    assert.equal(ctx.mealChanged({ ...opts, ...change }, saved.time, saved), true);
  }
  assert.equal(ctx.mealChanged({ ...opts, guests: [' Taylor ', ''] }, saved.time, saved), false);
  assert.equal(ctx.mealChanged(ctx.mealOptions(), undefined, undefined), false);
});

test('repeat lunch is opt-in, reversible, and skips other bookings, drafts and unavailable times', () => {
  const config = Array.from({ length: 5 }, () => ({ date: monday, enabled: true, meal: 'Lunch' }));
  const ctx = vm.createContext({
    currentWeekData: { config }, todayEastern: () => monday, selectedDays: new Set([0]), selectedTimes: { 0: entry.time },
    dayOptions: { 0: { early: true, guests: ['Taylor'], accommodations: 'No nuts' } },
    myMeals: i => i === 1 ? [entry] : [], canBook: i => i !== 2,
    getDayTimes: day => day.times || [entry.time], slotRemaining: i => i === 3 ? 0 : 1,
    updateMealState() {}
  });
  for (const name of ['normalizeGuestNames', 'mealOptions', 'resetMeal', 'repeatTargets', 'toggleRepeatTime']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  const targets = () => Array.from(ctx.repeatTargets(0, entry.time));
  assert.deepEqual(targets(), [4]);
  for (const override of [{ date: '2099-01-04' }, { enabled: false }, { meal: 'Dinner' }, { times: ['1:00 PM'] }]) {
    const original = config[4];
    config[4] = { ...original, ...override };
    assert.deepEqual(targets(), []);
    config[4] = original;
  }
  const toggle = () => ctx.toggleRepeatTime(0, 4, { setAttribute() {} });
  toggle();
  assert.equal(ctx.selectedTimes[4], entry.time);
  assert.equal(ctx.dayOptions[4].early, false);
  assert.equal(ctx.dayOptions[4].guests.length, 0);
  assert.equal(ctx.dayOptions[4].accommodations, '');
  toggle();
  assert.deepEqual([...ctx.selectedDays], [0]);
  assert.equal(ctx.dayOptions[4], undefined);
  ctx.selectedDays.add(4);
  ctx.dayOptions[4] = ctx.mealOptions();
  ctx.selectedTimes[4] = '1:00 PM';
  toggle();
  assert.equal(ctx.selectedTimes[4], '1:00 PM');
  assert.deepEqual(targets(), []);
});

test('a time without room for the entire party is disabled and explains the seat shortage', () => {
  const ctx = vm.createContext({
    currentWeekData: { config: [{}] }, DAYS: ['Monday'],
    selectedTimes: { 0: '12:30 PM' }, dayOptions: { 0: { guests: ['Taylor'] } },
    getDayTimes: () => ['12:30 PM', '1:00 PM'], slotRemaining: (_, time) => time === '12:30 PM' ? 1 : 2
  });
  for (const name of ['normalizeGuestNames', 'escapeHtml', 'renderTimeOptions']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  const choices = ctx.renderTimeOptions(0);
  assert.match(choices, /need 2 seats/);
  assert.match(choices, /data-slot="0"[^>]*disabled/);
  assert.doesNotMatch(choices, /data-slot="1"[^>]*disabled/);
});

test('landing week follows the Eastern meal week even when the device is abroad', () => {
  const ctx = vm.createContext({});
  for (const name of ['todayEastern', 'localDateKey', 'offsetDate', 'getMonday', 'getCurrentMonday', 'getNextMonday', 'landingMonday']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  for (const [instant, expected] of [
    ['2026-12-11T18:59:00Z', '2026-12-07'],
    ['2026-12-11T19:00:00Z', '2026-12-14'],
    ['2026-12-13T18:00:00Z', '2026-12-14'],
    ['2026-12-14T14:00:00Z', '2026-12-14'],
    ['2026-06-12T18:00:00Z', '2026-06-15']
  ]) {
    ctx.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [instant])); }
    };
    assert.equal(ctx.landingMonday(), expected, instant);
  }
});

test('one available claim after closing is direct, while a booked member sees their time first', () => {
  const day = { date: monday, day: 'Monday', meal: 'Lunch', menu: 'Chili & cornbread' };
  let mine = [];
  const ctx = vm.createContext({
    currentWeekData: { config: [day] }, expandedDay: null, selectedDays: new Set(), DAYS: ['Monday'],
    myMeals: () => mine, canBook: () => false,
    claimableSpots: () => [{ name: 'Jordan', time: '12:30 PM' }]
  });
  for (const name of ['escapeHtml', 'normalizeGuestNames', 'dayState', 'mealHeading', 'scheduleRow']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  const direct = ctx.scheduleRow(day, 0, monday);
  assert.match(direct, /direct-claim/);
  assert.match(direct, /Claim 12:30 PM/);
  assert.match(direct, /Chili &amp; cornbread/);
  mine = [entry];
  const booked = ctx.scheduleRow(day, 0, monday);
  assert.doesNotMatch(booked, /direct-claim/);
  assert.match(booked, /class="booked"/);
});

test('the date picker keeps the selected week and shows shortcuts to other weeks', () => {
  const nav = {};
  const ctx = vm.createContext({
    document: { getElementById: () => nav },
    getCurrentMonday: () => '2026-11-30', getNextMonday: () => '2026-12-07'
  });
  vm.runInContext(frontendFunction('renderWeekSwitcher'), ctx);
  ctx.renderWeekSwitcher('2026-11-30');
  assert.match(nav.innerHTML, /Nov 30–Dec 4/);
  assert.match(nav.innerHTML, /value="2026-11-30"/);
  assert.match(nav.innerHTML, /Next week/);
  assert.doesNotMatch(nav.innerHTML, /This week/);
  ctx.renderWeekSwitcher('2026-12-07');
  assert.match(nav.innerHTML, /December 7–11/);
  assert.match(nav.innerHTML, /This week/);
  assert.doesNotMatch(nav.innerHTML, /Next week/);
  ctx.renderWeekSwitcher('2026-12-28');
  assert.match(nav.innerHTML, /Dec 28–Jan 1/);
  assert.match(nav.innerHTML, /This week/);
  assert.match(nav.innerHTML, /Next week/);
});

test('a claim stays on the list while the editor opens with only times and one disclosure', () => {
  const day = { date: monday, meal: 'Lunch', menu: 'Soup & salad', guestsAllowed: true };
  const ctx = vm.createContext({
    currentUser: {}, currentWeekData: { config: [day] }, isDayOpenForSignups: () => true,
    expandedDay: null, selectedDays: new Set(), selectedTimes: {}, dayOptions: {}, DAYS: ['Monday'],
    myMeals: () => [], canBook: () => true, getDayTimes: () => ['12:00 PM', '12:30 PM'],
    getMyExistingSignup: () => null, getGuestLimitPerSignup: () => 2, slotRemaining: () => 2,
    repeatTargets: () => [], claimableSpots: () => [{ name: 'Jordan', time: '12:30 PM' }]
  });
  for (const name of ['escapeHtml', 'dayState', 'mealHeading', 'scheduleRow', 'renderEditor',
    'normalizeGuestNames', 'mealOptions', 'mealOptionsLabel', 'renderTimeOptions', 'renderRepeatTimes', 'renderGuestRowsHtml']) {
    vm.runInContext(frontendFunction(name), ctx);
  }
  const closed = ctx.scheduleRow(day, 0, monday);
  assert.match(closed, /signup-option/);
  assert.match(closed, /aria-label="(Claim 12:30 PM), Jordan’s spot on Monday">\1<\/button>/);
  assert.doesNotMatch(closed, /direct-claim/);
  ctx.expandedDay = 0;
  const expanded = ctx.scheduleRow(day, 0, monday);
  assert.doesNotMatch(expanded, /signup-option|claim-line/);
  assert.match(expanded, /id="resetMeal-0"[^>]* hidden>/);

  ctx.selectedDays.add(0);
  ctx.selectedTimes[0] = '12:00 PM';
  ctx.repeatTargets = () => [1];
  ctx.DAYS.push('Tuesday');
  const draft = ctx.scheduleRow(day, 0, monday);
  assert.doesNotMatch(draft, /claim-line/);
  const [main, extras] = draft.split(/id="dayExtrasPanel_0" hidden>/);
  assert.match(main, /aria-pressed="true"/);
  assert.match(main, /aria-expanded="false" aria-controls="dayExtrasPanel_0"/);
  assert.match(main, /id="optionsLabel-0">Meal options</);
  assert.match(extras, /Add guest .*\$20 each · max 2/);
  ctx.dayOptions[0].guests = ['Taylor'];
  assert.equal(ctx.mealOptionsLabel(0), '1 guest');
  ctx.dayOptions[0].guests = [];
  assert.equal(ctx.mealOptionsLabel(0), 'Meal options');
  assert.doesNotMatch(main, /Early plate|Discard changes|repeat-day|Add guest|Additional accommodations/);
  for (const text of ['Early plate', 'Discard changes', 'repeat-day', 'Add guest', 'Additional accommodations']) {
    assert.ok(extras.includes(text), text);
  }
  ctx.expandedDay = null;
  assert.match(ctx.scheduleRow(day, 0, monday), /Claim 12:30 PM/);
});

test('tapping a chosen time again undoes only that time and never cancels a booking', () => {
  const ctx = vm.createContext({
    currentWeekData: { config: [{}] }, getDayTimes: () => ['12:00 PM', '12:30 PM'],
    selectedTimes: { 1: '1:00 PM' }, dayOptions: { 0: { previousTime: '' } },
    document: { getElementById: () => ({}) }, revealMealControls() {}, markMeal() {}
  });
  vm.runInContext(frontendFunction('selectTime'), ctx);
  ctx.selectTime(0, 1);
  assert.equal(ctx.selectedTimes[0], '12:30 PM');
  ctx.selectTime(0, 1);
  assert.deepEqual(ctx.selectedTimes, { 1: '1:00 PM' });
  ctx.dayOptions[0].previousTime = '12:00 PM';
  ctx.selectTime(0, 0);
  assert.equal(ctx.selectedTimes[0], undefined);
  ctx.selectTime(0, 1);
  ctx.selectTime(0, 1);
  assert.equal(ctx.selectedTimes[0], undefined);
  assert.equal(ctx.dayOptions[0].previousTime, '12:00 PM');
  assert.equal(ctx.selectedTimes[1], '1:00 PM');
});
