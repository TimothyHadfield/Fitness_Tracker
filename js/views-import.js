// Importing a file exported from another app.
//
// docs/integrations-plan.md §5, Phase 1. The whole argument for doing this
// before any live sync: reading a file the user exported and handed over needs
// no OAuth, no client secret, no server, no paid Firebase tier and no partner
// approval, and it breaks nobody's terms of service. It works today, on a
// static site, which live Strava sync cannot.
//
// ⚠️ THE SHAPE IS inspectBackup()'S, AND ON PURPOSE: read the whole file,
// work out exactly what would happen, SAY IT, and only then write. The restore
// path learned that the hard way on 2026-08-24 — a half-import used to be
// reachable, and a file with nothing usable in it used to toast "restored".
//
// ⚠️ AND NOTHING HERE HAS EVER SEEN A REAL EXPORT FILE. The column names are
// from published documentation, not from a file this project has parsed, which
// is why every step is a preview the user confirms rather than a schema that
// claims to know. If a column is guessed wrong, the preview is where they see
// it — before anything is written, not after.

import { store } from './store.js';
import { el, screenShell, toast, confirmSheet, setChildren, icon, refreshRoute, helpDot } from './ui.js';
import * as ui from './ui.js';
import * as imp from './import-file.js';
import * as lift from './lift-import.js';

const go = (hash) => { location.hash = hash; };

/* A plain sentence for a failure. `friendlyError` is ui.js's (overhaul
 * contract); guarded so this screen still works on a ui.js without it. */
const plainError = (err, fallback) => (typeof ui.friendlyError === 'function'
  ? ui.friendlyError(err) : (err && err.message)) || fallback;

/** A line of text with its ? right after its last word (Rule 9: the ? says
 * WHY, beside its text — inline, so a wide screen can't push it to the edge). */
const lineWithWhy = (text, why, label) => el('div', { class: 'field-help' },
  text + ' ', helpDot(why, { label }));

/* ⚠️ SETTING THE HASH YOU ARE ALREADY ON FIRES NO EVENT, so `go('#/import')`
 * from the import screen did precisely nothing — "Choose a different file" was
 * a dead button and so was the one after a finished import. Found by driving
 * the screen rather than by reading it. ⚠️ It used to bounce through `#/blank`
 * like the Account screen did; that pushed two history entries and broke the
 * back arrow once back meant "the previous screen" (2026-09-02). */
function reopen() {
  refreshRoute('#/import');
}

export async function ImportView() {
  const body = el('div', { class: 'list' });

  const fileInput = el('input', {
    type: 'file', accept: '.csv,text/csv,text/plain', style: 'display:none',
    onChange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (file.size > lift.MAX_FILE_BYTES) {
          setChildren(body, problem('That file is too big.', 'Files up to 20 MB can be read.'));
          return;
        }
        const text = await file.text();
        // 🆕 O-19 (2026-09-27): a file with an exercise column is lifting
        // history (Strong, Hevy, a spreadsheet); anything else goes the
        // activities / weigh-ins way below, unchanged.
        const lifting = lift.readLiftFile(text);
        if (lifting.format) { await showLiftPlan(body, file.name, lifting); return; }
        await showPlan(body, file.name, text);
      } catch (err) {
        toast(plainError(err, 'That file could not be read.'), { error: true });
      }
    },
  });

  setChildren(body, intro(() => fileInput.click()), fileInput);

  return screenShell({
    title: 'Import from a file',
    back: () => go('#/account'),
    scroll: body,
  });
}

/* Overhaul W-20 (2026-09-27): four paragraphs (123 words) became one line, the
 * button, and a list of where each app keeps its export. "What comes in" moved
 * behind the ? beside the line; it is still said, one tap away. */
function intro(pick) {
  // ⚠️ Named services, because "export a CSV" is not an instruction anybody
  // can follow. D8 — teach at the moment of use.
  const source = (name, path) => el('div', { class: 'field-help' },
    el('strong', { text: name }), ' ' + path);
  return el('div', { class: 'card' },
    lineWithWhy('Bring in lifting history, activities or weigh-ins. The file never leaves this device.',
      'Lifting history becomes your past workouts and builds your strength map. Activities land on '
        + 'your calendar and feed. Weigh-ins join your body-weight history.',
      'What comes in'),
    el('button', { class: 'btn primary block', onClick: pick }, icon('plus'), 'Choose a CSV file'),
    el('div', { class: 'section-label', text: 'Getting the file' }),
    source('Strong', 'Settings › Export Strong Data'),
    source('Hevy', 'Profile › Settings › Export & Import Data › Export Workouts'),
    source('Strava', 'Settings › My Account › Download or Delete Your Account › Request your '
      + 'archive (activities.csv)'),
    source('MacroFactor', 'Settings › Data Export'),
    source('Cronometer', 'Settings › Account › Export Data'),
    source('Apple Health', 'profile › Export All Health Data'),
    source('Spreadsheet', 'first row names the columns (lifting: date, exercise, weight, reps)'),
  );
}

/**
 * The middle step, and the one that matters: what WOULD happen.
 *
 * ⚠️ It counts against what is already stored, so the number on the button is
 * the number of rows that will actually be added. "Import 214 activities" when
 * 190 are already on the calendar is a sentence that teaches somebody not to
 * read the next one.
 */
async function showPlan(body, fileName, text) {
  const rows = imp.parseCSV(text);
  const { headers, records } = imp.toRecords(rows);

  if (!records.length) {
    setChildren(body, problem('That file has no rows in it.',
      'It may be empty, or it may not be a CSV. The first line should name the columns.'));
    return;
  }

  const cols = imp.detectColumns(headers);
  if (!cols.date) {
    setChildren(body, problem('No date column found.',
      `Every row needs a date. The columns in this file are: ${headers.filter(Boolean).join(', ')}.`));
    return;
  }

  const hasActivity = Boolean(cols.distance || cols.duration);
  const hasWeight = Boolean(cols.weight);
  if (!hasActivity && !hasWeight) {
    setChildren(body, problem('Nothing recognisable to import.',
      'This file has dates but no distance, time or weight column. Those are the things this app '
      + `can read. The columns in this file are: ${headers.filter(Boolean).join(', ')}.`));
    return;
  }

  // ⚠️ THE DATE ORDER IS SETTLED BEFORE ANYTHING IS READ, and refused rather
  // than guessed when the column cannot settle it. 03/04/2026 is the 3rd of
  // April to most of the world and the 4th of March in the US, and a guess is
  // wrong half the time SILENTLY — every imported session would sit on the
  // wrong day forever, and nothing on screen would ever look wrong.
  const order = imp.dateOrderOf(records.map((r) => r[cols.date]));
  if (order === 'ambiguous') {
    setChildren(body, askDateOrder(body, fileName, headers, records, cols));
    return;
  }

  await renderPlan(body, fileName, headers, records, cols, { dateOrder: order });
}

function askDateOrder(body, fileName, headers, records, cols) {
  const sample = records.slice(0, 3).map((r) => r[cols.date]).filter(Boolean);
  const choose = async (dateOrder) => {
    await renderPlan(body, fileName, headers, records, cols, { dateOrder });
  };
  return el('div', { class: 'card' },
    el('div', { class: 'section-label', text: 'Which way round are the dates?' }),
    lineWithWhy(`Dates like ${sample.join(', ')} could be either order. Which is it?`,
      'Nothing in the file says which, and getting it wrong would put every record on the '
      + 'wrong day without ever looking wrong — so it is worth one tap.',
      'Why this is asked'),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn', text: 'Day / Month', onClick: () => choose('dmy') }),
      el('button', { class: 'btn', text: 'Month / Day', onClick: () => choose('mdy') }),
    ),
  );
}

async function renderPlan(body, fileName, headers, records, cols, opts) {
  const sourceName = fileName.replace(/\.[^.]+$/, '').slice(0, 40);
  const parts = [];

  const [sessions, weights] = await Promise.all([
    store.getSessions(), store.getBodyWeights(),
  ]);

  // Activities
  let actPlan = null;
  let needsDistanceUnit = false;
  if (cols.distance || cols.duration) {
    const read = imp.readActivities(records, cols, { ...opts, sourceName });
    if (read.needsDistanceUnit) needsDistanceUnit = true;
    else {
      actPlan = imp.planImport(read.rows, sessions, (r) => `${r.date}|${(r.workoutName || '').toLowerCase()}`);
      actPlan.problems = read.problems;
    }
  }

  // Weigh-ins. The unit is asked for rather than inferred when the header does
  // not say — reading kg as pounds would turn a 75 kg person into a 75 lb one.
  let weightPlan = null;
  let needsWeightUnit = false;
  if (cols.weight) {
    const unit = opts.weightUnit || imp.weightUnitIn(records, cols);
    const read = imp.readWeights(records, cols, { ...opts, weightUnit: unit, sourceName });
    if (read.needsUnit) needsWeightUnit = true;
    else {
      weightPlan = imp.planImport(read.rows, weights, (r) => r.date, { keepSameDay: true });
      weightPlan.problems = read.problems;
      weightPlan.unit = unit;
    }
  }

  parts.push(el('div', { class: 'card' },
    el('div', { class: 'section-label', text: fileName }),
    el('div', { class: 'field-help', text:
      `${records.length} rows, ${headers.filter(Boolean).length} columns. `
      + `Read as: ${Object.entries(cols).map(([k, v]) => `${k} → “${v}”`).join(', ')}.` }),
  ));

  if (needsDistanceUnit) {
    parts.push(el('div', { class: 'card' },
      el('div', { class: 'section-label', text: 'Miles or kilometres?' }),
      lineWithWhy(`Which unit is “${cols.distance}” in?`,
        'The column does not say which unit it is in. Strava exports kilometres, most American '
        + 'apps export miles, and reading one as the other would make every distance wrong by '
        + '61 % without ever looking wrong.',
        'Why this is asked'),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', text: 'Miles', onClick: () =>
          renderPlan(body, fileName, headers, records, cols, { ...opts, distanceUnit: 'mi' }) }),
        el('button', { class: 'btn', text: 'Kilometres', onClick: () =>
          renderPlan(body, fileName, headers, records, cols, { ...opts, distanceUnit: 'km' }) }),
      ),
    ));
  }

  if (needsWeightUnit) {
    parts.push(el('div', { class: 'card' },
      el('div', { class: 'section-label', text: 'Pounds or kilograms?' }),
      lineWithWhy(`Which unit is “${cols.weight}” in?`,
        'The column does not say which unit it is in, and the app cannot tell from the numbers — '
        + 'reading kilograms as pounds would record you as a third of your real weight, and every '
        + 'pull-up you have ever logged would be re-rated against it.',
        'Why this is asked'),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', text: 'Pounds', onClick: () =>
          renderPlan(body, fileName, headers, records, cols, { ...opts, weightUnit: 'lb' }) }),
        el('button', { class: 'btn', text: 'Kilograms', onClick: () =>
          renderPlan(body, fileName, headers, records, cols, { ...opts, weightUnit: 'kg' }) }),
      ),
    ));
  }

  if (actPlan) parts.push(planCard('Activities', actPlan, 'activity', 'activities'));
  if (weightPlan) parts.push(planCard(`Weigh-ins (${weightPlan.unit === 'kg' ? 'kg' : 'lbs'})`,
    weightPlan, 'weigh-in', 'weigh-ins'));

  const willAdd = (actPlan ? actPlan.fresh.length : 0) + (weightPlan ? weightPlan.fresh.length : 0);
  // ⚠️ A question still on screen is not the same as nothing to import, and
  // saying so would be a wrong answer to a question the app itself just asked.
  const pending = needsDistanceUnit || needsWeightUnit;

  // The buttons live in a card, so they keep its gutter on a phone (as direct
  // children of `.list` they ran edge to edge).
  parts.push(el('div', { class: 'card' },
    !willAdd && !pending ? el('div', { class: 'field-help', text: 'Nothing new — importing twice is safe.' }) : null,
    willAdd ? el('button', {
      class: 'btn primary block',
      text: `Import ${willAdd} ${willAdd === 1 ? 'record' : 'records'}`,
      onClick: () => confirmImport(body, actPlan, weightPlan),
    }) : null,
    el('button', { class: 'btn ghost block', text: 'Choose a different file', onClick: reopen }),
  ));

  setChildren(body, ...parts);
}

function planCard(title, plan, one, many) {
  const lines = [];
  lines.push(`${plan.fresh.length} new ${plan.fresh.length === 1 ? one : many} to add.`);
  if (plan.repeat) {
    lines.push(`${plan.repeat} already imported from a file before — they will be left alone.`);
  }
  if (plan.kept) {
    lines.push(`${plan.kept} fall on a day you already have a ${one} — yours is kept.`);
  }
  if (plan.collides) {
    lines.push(`⚠️ ${plan.collides} fall on a day you already have something recorded with the `
      + 'same name. They will be added as well, so check for repeats afterwards.');
  }
  const p = plan.problems || {};
  const rowWord = (n) => (n === 1 ? '1 row' : `${n} rows`);
  if (p.undated) {
    lines.push(`${rowWord(p.undated)} ${p.undated === 1 ? 'has' : 'have'} no readable date `
      + 'and will be skipped.');
  }
  if (p.empty) {
    lines.push(`${rowWord(p.empty)} ${p.empty === 1 ? 'records' : 'record'} nothing at all `
      + 'and will be skipped.');
  }
  if (p.implausible) {
    lines.push(`${p.implausible} weights are outside 40–800 lbs and will be skipped — `
      + 'that usually means the column is in different units than it says.');
  }

  return el('div', { class: 'card' },
    el('div', { class: 'section-label', text: title }),
    ...lines.map((t) => el('div', { class: 'field-help', text: t })),
    ...preview(plan.fresh, one),
  );
}

/** Three real rows, so somebody can see the columns were read correctly. */
function preview(rows, kind) {
  if (!rows.length) return [];
  return [
    el('div', { class: 'field-help', text: 'First few:' }),
    ...rows.slice(0, 3).map((r) => el('div', { class: 'row' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: r.workoutName || `${r.weight} lbs` }),
        el('div', { class: 'row-sub', text: describeRow(r, kind) }),
      ),
    )),
  ];
}

function describeRow(r, kind) {
  if (kind === 'weigh-in') return r.date;
  const set = (r.entries && r.entries[0] && r.entries[0].sets && r.entries[0].sets[0]) || {};
  const bits = [r.date];
  if (set.distance) bits.push(`${set.distance} mi`);
  if (set.time) bits.push(`${Math.round(set.time / 60)} min`);
  return bits.join(' · ');
}

/* ------------------------------------------------------------------ *
 * 🆕 Lifting history (O-19, docs/import-plan.md, 2026-09-27)
 *
 * Same shape as the rest of this screen: read everything, ask the two things a
 * file cannot say (date order, kg or lb), show one line of what would happen,
 * then one Import button. Unmatched exercise names get a pick-list; a change
 * there updates the line and the button in place — nothing is rebuilt, so
 * nothing moves under the thumb.
 * ------------------------------------------------------------------ */

async function showLiftPlan(body, fileName, file) {
  const st = {
    fileName,
    file,
    sourceName: fileName.replace(/\.[^.]+$/, '').slice(0, 40),
    dateOrder: null,
    weightUnit: null,
    distanceUnit: null,
    keepCollisions: false,
    picks: {},
  };
  const order = lift.liftDateOrder(file.records, file.format);
  if (order === 'ambiguous') {
    const col = file.format.cols.date;
    const sample = file.records.slice(0, 3).map((r) => r[col]).filter(Boolean);
    const choose = (dateOrder) => { st.dateOrder = dateOrder; renderLift(body, st); };
    setChildren(body, el('div', { class: 'card' },
      el('div', { class: 'section-label', text: 'Which way round are the dates?' }),
      lineWithWhy(`Dates like ${sample.join(', ')} could be either order.`,
        'Nothing in the file says which. A wrong guess puts every workout on the wrong day.',
        'Why this is asked'),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn', text: 'Day / Month', onClick: () => choose('dmy') }),
        el('button', { class: 'btn', text: 'Month / Day', onClick: () => choose('mdy') }),
      ),
    ));
    return;
  }
  st.dateOrder = order === 'dmy' || order === 'mdy' ? order : null;
  await renderLift(body, st);
}

async function renderLift(body, st) {
  const [exercises, sessions] = await Promise.all([store.getExercises(), store.getSessions()]);
  const readOpts = () => ({
    exercises, picks: st.picks, dateOrder: st.dateOrder || undefined,
    weightUnit: st.weightUnit || undefined, distanceUnit: st.distanceUnit || undefined, delimiter: st.file.delimiter, sourceName: st.sourceName,
  });
  let read = lift.readLifting(st.file.records, st.file.format, readOpts());
  const again = () => el('button', { class: 'btn ghost block', text: 'Choose a different file', onClick: reopen });

  // The two things a file may not say, asked one at a time. The buttons sit
  // INSIDE the card, so they keep its gutter on a phone.
  const ask = (title, question, why, choices) => setChildren(body, el('div', { class: 'card' },
    el('div', { class: 'section-label', text: title }),
    lineWithWhy(question, why, 'Why this is asked'),
    el('div', { class: 'btn-row' },
      ...choices.map(([text, onClick]) => el('button', { class: 'btn', text, onClick }))),
    again(),
  ));

  // kg or lb, asked when the header does not say (Strong's bare "Weight").
  if (read.needsWeightUnit) {
    const choose = (u) => { st.weightUnit = u; renderLift(body, st); };
    ask('Pounds or kilograms?', `Which unit is “${st.file.format.cols.weight}” in?`,
      'The file does not say. Reading kilograms as pounds would halve your whole history.',
      [['Pounds', () => choose('lb')], ['Kilograms', () => choose('kg')]]);
    return;
  }
  // Miles or km, asked when the header does not say (Strong's bare "Distance").
  if (read.needsDistanceUnit) {
    const choose = (u) => { st.distanceUnit = u; renderLift(body, st); };
    ask('Miles or kilometres?', `Which unit is “${st.file.format.cols.distance}” in?`,
      'The file does not say. Reading kilometres as miles makes every run 61% too long.',
      [['Miles', () => choose('mi')], ['Kilometres', () => choose('km')]]);
    return;
  }

  // ⚠️ A day already logged by hand under the same workout name is SKIPPED by
  // default: adding it too would count that workout twice in every chart and
  // in the strength map. One tap brings them in anyway.
  const keyOf = (r) => `${r.date}|${(r.workoutName || '').toLowerCase()}`;
  const logged = new Set(sessions.map(keyOf));
  let plan = imp.planImport(read.sessions, sessions, keyOf);
  const toAdd = () => (st.keepCollisions ? plan.fresh : plan.fresh.filter((r) => !logged.has(keyOf(r))));

  const line = el('div', { class: 'field-help lift-preview' });
  const extra = el('div', { class: 'field-help' });
  const collideText = el('span');
  const collideBtn = el('button', { type: 'button', class: 'btn ghost small', style: 'margin-left:6px', onClick: () => {
    st.keepCollisions = !st.keepCollisions; paint();
  } });
  const collideLine = el('div', { class: 'field-help lift-collides' }, collideText, ' ',
    helpDot('Same day and name as a workout already here. Adding both counts it twice.',
      { label: 'Why skipped' }), ' ', collideBtn);
  const importBtn = el('button', { class: 'btn primary block', onClick: () => doImport() });
  const nothing = el('div', { class: 'field-help', text: 'Nothing new. Importing twice is safe.' });

  const paint = () => {
    line.textContent = lift.previewLine(read);
    const bits = [];
    if (plan.repeat) bits.push(`${plan.repeat} already imported.`);
    const p = read.problems;
    const skipped = p.undated + p.empty + p.implausible;
    if (skipped) bits.push(`${skipped} ${skipped === 1 ? 'set' : 'sets'} skipped.`);
    if (read.trimmed) bits.push(`Newest ${lift.MAX_WORKOUTS} kept.`);
    extra.textContent = bits.join(' ');
    // style.display, not `hidden`: `.btn` is inline-flex, which beats [hidden].
    extra.style.display = bits.length ? '' : 'none';
    const c = plan.collides;
    collideText.textContent = `${c} ${c === 1 ? 'day' : 'days'} already logged — `
      + `${st.keepCollisions ? 'added too' : 'skipped'}.`;
    collideBtn.textContent = st.keepCollisions ? 'Skip them' : 'Add them anyway';
    collideLine.style.display = c ? '' : 'none';
    const n = toAdd().length;
    importBtn.textContent = `Import ${n} ${n === 1 ? 'workout' : 'workouts'}`;
    importBtn.style.display = n ? '' : 'none';
    nothing.style.display = n ? 'none' : '';
  };
  const recount = () => {
    read = lift.readLifting(st.file.records, st.file.format, readOpts());
    plan = imp.planImport(read.sessions, sessions, keyOf);
    paint();
  };

  // One pick-list per unmatched name, biggest first. The options are the whole
  // list (library + custom), alphabetical; a native select is the phone's wheel.
  const sorted = exercises.slice().sort((a, b) => a.name.localeCompare(b.name));
  const unmatchedCard = read.unmatched.length ? el('div', { class: 'card' },
    el('div', { class: 'section-label', text: 'Unmatched' }),
    lineWithWhy('Pick a match, or leave it on Skip.',
      'These names are not in the app’s list. Skipped sets stay out of your history and strength map.',
      'Why pick'),
    ...read.unmatched.map(({ name, sets }) => el('div', { class: 'row' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title', text: name }),
        el('div', { class: 'row-sub', text: `${sets} ${sets === 1 ? 'set' : 'sets'}` })),
      el('select', {
        class: 'input', 'aria-label': `Match for ${name}`, style: 'width:auto;max-width:50%;flex:0 1 auto',
        onChange: (e) => { st.picks[name] = e.target.value; recount(); },
      },
      el('option', { value: '', text: 'Skip' }),
      ...sorted.map((x) => el('option', { value: x.id, text: x.name }))),
    )),
  ) : null;

  async function doImport() {
    if (importBtn.disabled) return;
    importBtn.disabled = true;
    try {
      const r = await store.importRows('sessions', toAdd());
      toast(`Imported ${r.added} ${r.added === 1 ? 'workout' : 'workouts'}`);
      setChildren(body, el('div', { class: 'card' },
        el('div', { class: 'section-label', text: 'Imported' }),
        el('div', { class: 'field-help', text:
          `${r.added} ${r.added === 1 ? 'workout' : 'workouts'} added${r.replaced ? `, ${r.replaced} updated` : ''}.` }),
        el('a', { class: 'btn primary block', href: '#/graphs', text: 'Open Data' }),
        el('a', { class: 'btn ghost block', href: '#/calendar', text: 'Open the calendar' }),
      ));
    } catch (err) {
      importBtn.disabled = false;
      toast(plainError(err, 'That import could not be saved.'), { error: true });
    }
  }

  paint();
  setChildren(body,
    el('div', { class: 'card' },
      el('div', { class: 'section-label', text: `Lifting history · ${st.fileName}` }),
      line, extra, collideLine, nothing, importBtn, again()),
    unmatchedCard,
  );
}

function problem(title, detail) {
  return el('div', { class: 'card' },
    el('div', { class: 'section-label', text: title }),
    el('div', { class: 'field-help', text: detail }),
    el('button', { class: 'btn ghost block', text: 'Try another file', onClick: reopen }),
  );
}

function confirmImport(body, actPlan, weightPlan) {
  const bits = [];
  if (actPlan && actPlan.fresh.length) bits.push(`${actPlan.fresh.length} activities`);
  if (weightPlan && weightPlan.fresh.length) bits.push(`${weightPlan.fresh.length} weigh-ins`);
  const replacing = weightPlan
    ? weightPlan.fresh.filter((r) => false).length : 0;   // weigh-ins merge by day, counted below

  confirmSheet({
    title: 'Add these to your account?',
    message: `${bits.join(' and ')} will be added. Nothing is deleted; one weigh-in per day.`,
    confirmLabel: 'Import',
    danger: false,
    onConfirm: async () => {
      try {
        const done = { added: 0, replaced: 0 };
        if (actPlan && actPlan.fresh.length) {
          const r = await store.importRows('sessions', actPlan.fresh);
          done.added += r.added; done.replaced += r.replaced;
        }
        if (weightPlan && weightPlan.fresh.length) {
          const r = await store.importRows('bodyWeight', weightPlan.fresh);
          done.added += r.added; done.replaced += r.replaced;
        }
        toast(`Imported ${done.added}${done.replaced ? `, updated ${done.replaced}` : ''}`);
        setChildren(body, el('div', { class: 'card' },
          el('div', { class: 'section-label', text: 'Imported' }),
          el('div', { class: 'field-help', text:
            `${done.added} added${done.replaced ? `, ${done.replaced} updated` : ''}. `
            + 'Activities are on your calendar; weigh-ins are in your body-weight history.' }),
          el('a', { class: 'btn primary block', href: '#/calendar', text: 'Open the calendar' }),
          el('a', { class: 'btn ghost block', href: '#/account', text: 'Back to account' }),
        ));
      } catch (err) {
        // ⚠️ Said on the screen, not swallowed. The 2026-08-22 silent-save
        // lesson: a write that fails and says nothing is worse than one that
        // fails loudly, because the user walks away believing it worked.
        toast(plainError(err, 'That import could not be saved.'), { error: true });
      }
    },
  });
}
