// The 2026-12-29 import fixes, on the real header rows of Strava, Cronometer
// and Fitbod exports (taken from public sample files; the rows are made up).
// Every case was seen failing on the code before it.
//
// Run:  node tests/import-1229.test.mjs

process.env.TZ = 'America/Denver';

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS  ' : 'FAIL  ') + msg); if (!cond) fails++; };

const imp = await import('../js/import-file.js');
const lift = await import('../js/lift-import.js');
const { BUILT_IN_EXERCISES } = await import('../js/exercises.js');

const open = (text) => {
  const { headers, records } = imp.toRecords(imp.parseCSV(text));
  return { headers, records, cols: imp.detectColumns(headers) };
};

/* ---- Strava ---- */

const STRAVA = 'Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Distance,'
  + 'Max Heart Rate,Relative Effort,Commute,Activity Private Note,Activity Gear,Filename,Athlete Weight,Bike Weight,'
  + 'Elapsed Time,Moving Time,Distance,Max Speed\n';
const stravaRow = (date, name, shown, metres) =>
  `1,"${date}",${name},Run,"",1955,${shown},165.0,24,false,,"",a.fit.gz,,,1955.0,1780.0,${metres},4.86\n`;
{
  const f = open(STRAVA + stravaRow('Aug 24, 2026, 6:47:26 PM', 'Lunch Run', '4.55', '4551.31982421875')
    + stravaRow('Aug 26, 2026, 3:10:00 AM', 'Evening Run', '10.02', '10021.4')
    + stravaRow('Aug 27, 2026, 2:00:00 PM', 'Morning Swim', '"1,500"', '1500.0'));
  const read = imp.readActivities(f.records, f.cols, {});
  const got = (i) => read.rows[i] && read.rows[i].entries[0].sets[0];
  ok(!read.needsDistanceUnit, 'the metres column settles the unit, so nothing is asked');
  ok(got(0) && got(0).distance === 2.83, `a 4.55 km run is 2.83 miles (${got(0) && got(0).distance})`);
  ok(got(1) && got(1).distance === 6.23, `and 10.02 km is 6.23 (${got(1) && got(1).distance})`);
  ok(got(2) && got(2).distance === 0.93, `a 1,500 m swim is 0.93 (${got(2) && got(2).distance})`);
  ok(got(0) && got(0).time === 1780, 'the time is still the moving time');
  ok(read.rows[1] && read.rows[1].date === '2026-08-25', `an evening run in Utah stays on its own day (${read.rows[1] && read.rows[1].date})`);
  ok(read.rows[0] && read.rows[0].date === '2026-08-24', 'a midday one does not move');
  const asked = imp.readActivities(f.records, f.cols, { distanceUnit: 'km' });
  ok(asked.rows[0].entries[0].sets[0].distance === 2.83, 'and answering "Kilometres" gives the same 2.83');
}
{
  // An account set to miles: the first column is miles, the second still metres.
  const f = open(STRAVA + stravaRow('Aug 24, 2026, 6:47:26 PM', 'Lunch Run', '2.83', '4551.3'));
  ok(imp.readActivities(f.records, f.cols, {}).rows[0].entries[0].sets[0].distance === 2.83, 'a file showing miles reads the same run the same');
}
{
  // Two distance columns that do not agree: ask, as before.
  const f = open('Date,Name,Distance,Distance\n2026-08-24,Run,4.55,77\n');
  ok(imp.readActivities(f.records, f.cols, {}).needsDistanceUnit === true, 'two columns that make no sense together are still asked about');
  ok(imp.readActivities(f.records, f.cols, { distanceUnit: 'km' }).rows[0].entries[0].sets[0].distance === 2.83, 'and the first one is the one read');
}
{
  const f = open('Activity Date,Activity Name,Distance (km),Moving Time\n"Aug 26, 2026, 3:10:00 AM",Run,5,1500\n');
  ok(imp.readActivities(f.records, f.cols, {}).rows[0].date === '2026-08-26', 'a file that is not Strava\'s keeps its date as written');
}

/* ---- Cronometer ---- */
{
  const f = open('Day,Group,Metric,Unit,Amount\n2026-11-22,,Weight,lbs,180.4\n2026-11-22,,Body Fat,%,18.2\n'
    + '2026-11-23,,Weight,kg,81.5\n2026-11-23,,Heart Rate,bpm,58\n');
  ok(Boolean(f.cols.weight), 'a Cronometer biometrics file has weigh-ins in it');
  ok(!f.cols.duration && !f.cols.distance, 'and no activities');
  const read = imp.readWeights(f.records, f.cols, {});
  ok(read.rows.map((r) => `${r.date} ${r.weight}`).join('; ') === '2026-11-22 180.4; 2026-11-23 179.68',
    `only the Weight rows, each in its own unit (${read.rows.map((r) => `${r.date} ${r.weight}`).join('; ')})`);
  ok(read.problems && read.problems.empty === 0 && read.problems.implausible === 0, 'and body fat is not reported as a broken row');
  ok(imp.weightUnitIn && imp.weightUnitIn(f.records, f.cols) === 'lb', 'the unit is in the file, so it is not asked');
}
{
  const f = open('Day,Metric,Unit,Amount\n2017-5-26,"Weight",lbs,175.0\n2017-11-3,"Weight",lbs,174.0\n');
  const read = imp.readWeights(f.records, f.cols, {});
  ok(read.rows.map((r) => r.date).join() === '2017-05-26,2017-11-03', `the older format, with 2017-5-26 dates (${read.rows.map((r) => r.date).join()})`);
}
{
  const f = open('Date,Weight\n2026-11-22,180\n');
  ok(imp.readWeights(f.records, f.cols, {}).needsUnit === true, 'a bare Weight column is still asked about');
}

/* ---- Fitbod ---- */
{
  const text = 'Date,Exercise,Reps,Weight(kg),Duration(s),Distance(m),Incline,Resistance,isWarmup,Note,multiplier\n'
    + '2026-12-01 17:00:00 +0000,Back Squat,10,20,0,0,0,0,true,,1.0\n'
    + '2026-12-01 17:00:00 +0000,Back Squat,5,100,0,0,0,0,false,,1.0\n'
    + '2026-12-01 17:00:00 +0000,Back Squat,5,100,0,0,0,0,false,,1.0\n';
  const file = lift.readLiftFile(text);
  const read = lift.readLifting(file.records, file.format, { exercises: BUILT_IN_EXERCISES });
  const e = read.sessions[0].entries[0];
  ok(e.sets.length === 2 && e.sets.every((s) => Math.round(s.weight) === 220), `the warm-up is not a working set (${e.sets.length} sets)`);
  ok((e.warmups || []).length === 1 && e.warmups[0].reps === 10, 'and is kept as a warm-up');
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
