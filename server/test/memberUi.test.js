'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// The page keeps its week model in one fenced block of index.html.
function loadModel() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const block = html.match(/\/\/ <member-model>([\s\S]*?)\/\/ <\/member-model>/);
  assert.ok(block, 'index.html has a member-model block');
  return vm.runInContext(
    block[1] + '\n;({ editorFor, chooseTime, isDirty, editorEntries, weekRangeLabel, guestCost });',
    vm.createContext({})
  );
}

// Values made in the vm context have its prototypes; compare as plain data.
const plain = value => JSON.parse(JSON.stringify(value));
const model = loadModel();

const FUTURE = '2099-01-02T19:00:00.000Z';
const PAST = '2000-01-07T19:00:00.000Z';
const robby = { name: 'Robby Meek', diet: 'Vegan', allergies: 'peanuts', gradGasman: true };

function week(overrides = {}) {
  const meals = ['Lunch', 'Lunch', 'Lunch', 'Lunch', 'Dinner'];
  return Object.assign({
    monday: '2026-12-21',
    freezeAt: FUTURE,
    caps: {},
    config: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day, i) => ({
      day, date: '2026-12-2' + (1 + i), meal: meals[i], enabled: true
    })),
    signups: {}
  }, overrides);
}

test('choosing the selected time again clears it', () => {
  const editor = model.editorFor(week(), 0, robby);
  assert.equal(editor.time, null);
  const picked = model.chooseTime(editor, '12:30 PM');
  assert.equal(picked.time, '12:30 PM');
  assert.equal(model.chooseTime(picked, '1:00 PM').time, '1:00 PM');
  assert.equal(model.chooseTime(picked, '12:30 PM').time, null);
});

test('a new signup is a draft once a time is chosen, and not before', () => {
  const editor = model.editorFor(week(), 0, robby);
  assert.equal(model.isDirty(editor), false);
  assert.equal(model.isDirty(model.chooseTime(editor, '12:00 PM')), true);
  assert.equal(model.isDirty(model.chooseTime(model.chooseTime(editor, '12:00 PM'), '12:00 PM')), false);
});

test('a saved meal is a draft only while it differs from what was saved', () => {
  const w = week({ signups: { 1: [{ name: 'robby meek ', time: '1:00 PM', early: true, guests: [], notes: 'window' }] } });
  const editor = model.editorFor(w, 1, robby);
  assert.equal(editor.time, '1:00 PM');
  assert.equal(model.isDirty(editor), false);
  const moved = model.chooseTime(editor, '11:30 AM');
  assert.equal(model.isDirty(moved), true);
  assert.equal(model.isDirty(model.chooseTime(moved, '1:00 PM')), false);
  assert.equal(model.isDirty(Object.assign({}, editor, { early: false })), true);
  assert.equal(model.isDirty(Object.assign({}, editor, { alsoDays: [3] })), true);
});

test('a dinner with one time starts with that time and is not a draft', () => {
  const editor = model.editorFor(week(), 4, robby);
  assert.equal(editor.time, '7:30 PM');
  assert.equal(model.isDirty(editor), false);
});

test('repeat signups skip closed days and days already mine, and guests stay on the chosen day', () => {
  const w = week({
    freezeAt: PAST,
    signups: { 1: [{ name: 'Robby Meek', time: '12:00 PM', guests: [] }] }
  });
  w.config.forEach((day, i) => { day.reopenSignups = i !== 3; });
  const editor = Object.assign(model.chooseTime(model.editorFor(w, 0, robby), '12:30 PM'), {
    alsoDays: [1, 2, 3, 4],
    guests: ['Sam Guest', ' '],
    early: true,
    accommodations: ' no cheese '
  });
  const entries = plain(model.editorEntries(editor, w, robby));
  assert.deepEqual(entries.map(e => [e.dayIndex, e.time]), [[0, '12:30 PM'], [2, '12:30 PM'], [4, '7:30 PM']]);
  assert.deepEqual(entries.map(e => e.guests), [['Sam Guest'], [], []]);
  assert.deepEqual(entries[0], {
    dayIndex: 0, day: 'Monday', date: '2026-12-21', meal: 'Lunch', time: '12:30 PM',
    name: 'Robby Meek', diet: 'Vegan', allergies: 'no cheese', early: true,
    notes: '', guests: ['Sam Guest'], gradGasman: true
  });
});

test('saving a saved meal keeps its notes', () => {
  const w = week({ signups: { 2: [{ name: 'Robby Meek', time: '12:00 PM', notes: 'late train', guests: ['Pat'] }] } });
  const entries = plain(model.editorEntries(model.chooseTime(model.editorFor(w, 2, robby), '1:30 PM'), w, robby));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].time, '1:30 PM');
  assert.equal(entries[0].notes, 'late train');
  assert.deepEqual(entries[0].guests, ['Pat']);
});

test('week labels name the month once, or both months across a boundary', () => {
  assert.equal(model.weekRangeLabel('2026-12-14'), 'December 14–18');
  assert.equal(model.weekRangeLabel('2026-12-28'), 'December 28–January 1');
  assert.equal(model.weekRangeLabel('2026-11-30'), 'November 30–December 4');
  assert.equal(model.weekRangeLabel('2027-03-01'), 'March 1–5');
});

test('a guest plate costs $20', () => {
  assert.equal(model.guestCost(1), 20);
  assert.equal(model.guestCost(3), 60);
});
