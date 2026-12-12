const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../stats.js');

const pars18 = [4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5];
const mkRound = (date, strokes, extra = {}) => ({
  date,
  holes: pars18.map((par, i) => ({ par, strokes: strokes[i] ?? null, putts: 2, fairway: par >= 4 ? i % 2 === 0 : null })),
  ...extra,
});
const evenPar = (date, plus = 0) => mkRound(date, pars18.map((p, i) => p + (i < plus ? 1 : 0)));

test('roundTotals sums strokes, par, putts, fairways, GIR', () => {
  const t = S.roundTotals(evenPar('2026-01-01'));
  assert.equal(t.strokes, 72);
  assert.equal(t.toPar, 0);
  assert.equal(t.putts, 36);
  assert.equal(t.gir, 18); // par with 2 putts is always GIR
  assert.equal(t.fairwayChances, 14);
});

test('partial rounds only count entered holes', () => {
  const r = mkRound('2026-01-01', [5, 4, 3]);
  const t = S.roundTotals(r);
  assert.equal(t.holesPlayed, 3);
  assert.equal(t.toPar, 1);
  assert.equal(S.differential(r), null);
});

test('scoreName', () => {
  assert.equal(S.scoreName(1, 3), 'ace');
  assert.equal(S.scoreName(3, 5), 'eagle');
  assert.equal(S.scoreName(3, 4), 'birdie');
  assert.equal(S.scoreName(6, 4), 'double+');
  assert.equal(S.formatToPar(0), 'E');
  assert.equal(S.formatToPar(3), '+3');
});

test('differential caps holes at double bogey and uses rating/slope', () => {
  const r = evenPar('2026-01-01');
  r.holes[0].strokes = 10; // capped to 6 → +2
  assert.equal(S.differential(r), 2);
  r.rating = 70.0; r.slope = 130;
  assert.equal(S.differential(r), Math.round((113 / 130) * (74 - 70) * 10) / 10);
});

test('handicapIndex needs 3 rounds and applies WHS adjustment', () => {
  assert.equal(S.handicapIndex([evenPar('2026-01-01', 10), evenPar('2026-01-02', 12)]), null);
  // 3 rounds: lowest 1 differential minus 2
  const rounds = [evenPar('2026-01-01', 10), evenPar('2026-01-02', 12), evenPar('2026-01-03', 8)];
  assert.equal(S.handicapIndex(rounds), 6);
});

test('overallStats aggregates', () => {
  const st = S.overallStats([evenPar('2026-01-01', 10), evenPar('2026-01-02', 12), evenPar('2026-01-03', 8)]);
  assert.equal(st.rounds, 3);
  assert.equal(st.best18, 80);
  assert.equal(st.scoringAvg18, 82);
  assert.equal(st.distribution.bogey, 30);
  assert.equal(st.distribution.par, 24);
});

test('penalties are counted by type', () => {
  const r = evenPar('2026-01-01');
  r.holes[0].penalties = [{ type: 'sd' }, { type: 'drop' }];
  r.holes[5].penalties = [{ type: 'drop' }];
  const t = S.roundTotals(r);
  assert.deepEqual([t.penalties, t.penaltiesDrop, t.penaltiesSD], [3, 2, 1]);
  const st = S.overallStats([r, evenPar('2026-01-02')]);
  assert.equal(st.penaltiesPerRound, 1.5);
  assert.equal(st.penaltiesSD, 1);
});

test('rounds saved before penalties existed still work', () => {
  const r = evenPar('2026-01-01');
  r.holes.forEach((h) => delete h.penalties);
  assert.equal(S.roundTotals(r).penalties, 0);
});

test('shot-by-shot holes derive score, putts, fairway and penalties', () => {
  const h = { par: 4, shots: [
    { club: 'Driver', result: 'sd' },     // stroke 1, +1 penalty
    { club: 'Driver', result: 'fairway' },// stroke 3
    { club: '7i', result: 'green' },      // stroke 4
    { club: 'Putter', result: 'green' },  // 5
    { club: 'Putter', result: 'holed' },  // 6
  ] };
  S.applyShots(h);
  assert.equal(h.strokes, 6);
  assert.equal(h.putts, 2);
  assert.equal(h.fairway, false);
  assert.deepEqual(h.penalties, [{ type: 'sd' }]);
  assert.deepEqual(S.strokeNumbers(h.shots), [1, 3, 4, 5, 6]);
  assert.ok(S.isHoled(h));
  const p3 = S.applyShots({ par: 3, shots: [{ club: '7i', result: 'holed' }] });
  assert.equal(p3.strokes, 1);
  assert.equal(p3.fairway, null);
  assert.equal(p3.putts, 0);
});

test('quick-entry holes are left alone by applyShots', () => {
  const h = { par: 4, strokes: 5, putts: 2, fairway: true, penalties: [] };
  assert.deepEqual(S.applyShots({ ...h }), h);
});

test('clubStats counts tee fairways and greens hit per club', () => {
  const round = { holes: [
    { par: 4, shots: [{ club: 'Driver', result: 'fairway' }, { club: '8i', result: 'green' }, { club: 'Putter', result: 'holed' }] },
    { par: 4, shots: [{ club: 'Driver', result: 'rough' }, { club: '8i', result: 'bunker' }, { club: 'SW', result: 'green' }, { club: 'Putter', result: 'holed' }] },
  ] };
  const st = Object.fromEntries(S.clubStats([round]).map((c) => [c.club, c]));
  assert.equal(st.Driver.teeShots, 2);
  assert.equal(st.Driver.teeFairways, 1);
  assert.equal(st['8i'].approach, 2);
  assert.equal(st['8i'].toGreen, 1);
  assert.equal(st.Putter.uses, 2);
  assert.equal(S.clubStats([round])[0].club, 'Driver');
});

test('tee shots on par 4s are not counted as missed greens', () => {
  const round = { holes: [
    { par: 4, shots: [{ club: 'Driver', result: 'fairway' }, { club: '8i', result: 'green' }] },
    { par: 3, shots: [{ club: 'Driver', result: 'green' }] },
  ] };
  const d = S.clubStats([round]).find((c) => c.club === 'Driver');
  assert.equal(d.approach, 1);
  assert.equal(d.toGreen, 1);
});

test('replayed tee shot after OB still counts as a tee shot', () => {
  const round = { holes: [{ par: 4, shots: [{ club: 'Driver', result: 'sd' }, { club: 'Driver', result: 'fairway' }, { club: '9i', result: 'green' }] }] };
  const d = S.clubStats([round]).find((c) => c.club === 'Driver');
  assert.deepEqual([d.teeShots, d.teeFairways, d.approach, d.penalties], [2, 1, 0, 1]);
});

test('a hole being played shot by shot only counts once holed', () => {
  const r = { holes: [
    { par: 4, strokes: 4, putts: 2 },
    S.applyShots({ par: 4, shots: [{ club: 'Driver', result: 'sd' }] }),
  ] };
  assert.equal(S.roundTotals(r).holesPlayed, 1);
  assert.equal(S.roundTotals(r).strokes, 4);
});

test('strike quality: good fairways vs topped fairways, lucky and unlucky', () => {
  const round = { id: 'r', date: '2026-11-01', holes: [
    { par: 4, shots: [{ club: 'Driver', result: 'fairway', strike: 'topped', dir: 'S' }, { club: '7i', result: 'bunker', strike: 'good', dir: 'R' }] },
    { par: 4, shots: [{ club: 'Driver', result: 'fairway', strike: 'good', dir: 'L' }, { club: '9i', result: 'green', strike: 'fat' }, { club: 'Putter', result: 'green', strike: 'good' }] },
  ] };
  const d = S.clubStats([round]).find((c) => c.club === 'Driver');
  assert.deepEqual([d.teeFairways, d.teeStruck, d.teeGoodFairways], [2, 2, 1]);
  assert.deepEqual(d.dirs, { L: 1, S: 1, R: 0 });
  const st = S.strikeSummary([round]);
  assert.equal(st.n, 4); // putter excluded
  assert.equal(st.goodPct, 0.5);
  assert.equal(st.unlucky, 1); // good 7i into the bunker
  assert.equal(st.lucky, 2); // topped drive on fairway, fat 9i on green
  assert.deepEqual(st.perRound, [{ id: 'r', date: '2026-11-01', courseName: undefined, n: 4, good: 2 }]);
});

test('putt misses by pace and line', () => {
  const round = { holes: [{ par: 4, shots: [
    { club: '8i', result: 'green' },
    { club: 'Putter', result: 'green', pace: 'short', dir: 'S' },
    { club: 'Putter', result: 'green', pace: 'long', dir: 'R' },
    { club: 'Putter', result: 'green', pace: 'short' },
    { club: 'Putter', result: 'holed', pace: 'good', dir: 'S' },
  ] }] };
  const p = S.puttSummary([round]);
  assert.equal(p.n, 3);
  assert.equal(p.grid.short.S, 1);
  assert.equal(p.grid.long.R, 1);
  assert.deepEqual(p.pace, { short: 2, good: 0, long: 1 });
  assert.equal(p.lineN, 2);
});

test('shotLies tracks where each shot was played from', () => {
  assert.deepEqual(
    S.shotLies([{ result: 'sd' }, { result: 'fairway' }, { result: 'green' }, { result: 'holed' }]),
    ['tee', 'tee', 'fairway', 'green']
  );
});

test('suggestClubs prefers the same hole, then the same situation', () => {
  const bag = ['Driver', '3W', '6i', '7i', '8i', 'PW', 'Putter'];
  const rounds = [
    { courseId: 'c1', updatedAt: 1, holes: [
      { par: 3, shots: [{ club: '7i', result: 'green' }] },
      { par: 3, shots: [{ club: '8i', result: 'green' }] },
      { par: 4, shots: [{ club: '3W', result: 'fairway' }, { club: 'PW', result: 'green' }] },
    ] },
    { courseId: 'c2', updatedAt: 2, holes: [
      { par: 3, shots: [{ club: '8i', result: 'green' }] },
      { par: 3, shots: [{ club: '8i', result: 'rough' }] },
    ] },
  ];
  // Hole 1 at course c1 (a par 3): 7i was hit there before, so it leads.
  assert.deepEqual(S.suggestClubs(rounds, { courseId: 'c1', hole: 0, par: 3, from: 'tee' }, bag), ['7i', '8i']);
  // A par 3 elsewhere: 8i is the most common par-3 tee club.
  assert.equal(S.suggestClubs(rounds, { courseId: 'c9', hole: 0, par: 3, from: 'tee' }, bag)[0], '8i');
  // Par 4 tee: 3W from history, Driver added as a starting point.
  assert.deepEqual(S.suggestClubs(rounds, { courseId: 'c9', hole: 5, par: 4, from: 'tee' }, bag), ['3W', 'Driver']);
  // On the green with no putting history: Putter.
  assert.deepEqual(S.suggestClubs(rounds, { from: 'green', par: 4 }, bag), ['Putter']);
  // Clubs no longer in the bag are never suggested.
  assert.deepEqual(S.suggestClubs(rounds, { courseId: 'c1', hole: 0, par: 3, from: 'tee' }, ['Driver', 'Putter']), []);
});

test('putting from off the green is not a putt and does not make a GIR', () => {
  // par 4: drive, approach to the fringe, putt on from the fringe, 1 putt
  const h = S.applyShots({ par: 4, shots: [
    { club: 'Driver', result: 'fairway' }, { club: '8i', result: 'fringe' },
    { club: 'Putter', result: 'green' }, { club: 'Putter', result: 'holed' },
  ] });
  assert.equal(h.strokes, 4);
  assert.equal(h.putts, 1);
  assert.equal(S.isGir(h), false);
  // on in regulation, putt runs off the green, putt back on, hole it: still a GIR
  const g = S.applyShots({ par: 4, shots: [
    { club: 'Driver', result: 'fairway' }, { club: '8i', result: 'green' },
    { club: 'Putter', result: 'fringe' }, { club: 'Putter', result: 'green' }, { club: 'Putter', result: 'holed' },
  ] });
  assert.equal(S.isGir(g), true);
  assert.equal(g.putts, 2); // the putt from the fringe doesn't count
  // putting summary ignores putts from off the green
  assert.equal(S.puttSummary([{ holes: [{ par: 4, shots: [{ club: '8i', result: 'fringe' }, { club: 'Putter', result: 'green', pace: 'short' }] }] }]).n, 0);
});

test('course handicap from an index', () => {
  const holes18 = Array(18).fill(4);
  assert.equal(S.courseHandicap(18.4, { holes: holes18 }), 18);
  assert.equal(S.courseHandicap(18.4, { holes: holes18, rating: 70.1, slope: 125 }), 18); // 20.36 - 1.9
  assert.equal(S.courseHandicap(18.4, { holes: Array(9).fill(4) }), 9);
  assert.equal(S.courseHandicap(null, { holes: holes18 }), null);
});

test('stableford with stroke indexes', () => {
  // 3 holes for simplicity, handicap 4: every hole gets 1, SI 1 gets a 2nd
  const round = { playingHcp: 4, holes: [
    { par: 4, si: 2, strokes: 5 }, // net par → 2
    { par: 3, si: 1, strokes: 3 }, // 2 strokes: net eagle → 4
    { par: 5, si: 3, strokes: 9 }, // net triple → 0
  ] };
  const st = S.stableford(round);
  assert.deepEqual(st.recv, [1, 2, 1]);
  assert.deepEqual(st.perHole, [2, 4, 0]);
  assert.equal(st.total, 6);
  assert.equal(st.approx, false);
});

test('stableford without handicap is gross points; without SI the spare strokes are estimated', () => {
  const holes = [{ par: 4, strokes: 4 }, { par: 4, strokes: 5 }, { par: 4, strokes: 3 }, { par: 4, strokes: 8 }];
  assert.equal(S.stableford({ holes }).total, 2 + 1 + 3 + 0);
  const est = S.stableford({ playingHcp: 2, holes });
  assert.equal(est.approx, true);
  assert.equal(est.total, 6 + 2);
});

test('picking up scores net double bogey, 0 points, and finishes the hole', () => {
  const h = S.applyShots({ par: 4, shots: [
    { club: 'Driver', result: 'drop' }, { club: '7i', result: 'bunker' }, { club: 'SW', result: 'bunker' },
    { club: null, result: 'pickup', score: S.pickupScore(4, 1) },
  ] });
  assert.equal(h.strokes, 7);
  assert.ok(h.pickedUp);
  assert.ok(S.isHoled(h));
  assert.deepEqual(S.strokeNumbers(h.shots), [1, 3, 4, null]);
  const st = S.stableford({ playingHcp: 1, holes: [h] });
  assert.equal(st.perHole[0], 0);
  assert.equal(S.roundTotals({ holes: [h] }).holesPlayed, 1);
});

test('courseNine picks front or back nine with halved rating', () => {
  const course = { holes: [4, 4, 3, 4, 3, 4, 4, 5, 3, 4, 5, 3, 4, 4, 5, 3, 4, 4], si: [1, 3, 5, 7, 9, 11, 13, 15, 17, 2, 4, 6, 8, 10, 12, 14, 16, 18], rating: 69.4, slope: 120 };
  const back = S.courseNine(course, 'back');
  assert.deepEqual(back.holes, course.holes.slice(9));
  assert.deepEqual(back.si, course.si.slice(9));
  assert.equal(back.rating, 34.7);
  assert.equal(back.holeOffset, 9);
  const all = S.courseNine(course, 'all');
  assert.equal(all.holes.length, 18);
  assert.equal(all.holeOffset, 0);
  assert.equal(S.courseNine({ holes: [4, 4, 3, 4, 5, 4, 3, 4, 5] }, 'back').holes.length, 9);
});

test('an 18-hole round with only the front nine played converts to 9 holes', () => {
  const holes = Array.from({ length: 18 }, (_, i) => ({ par: 4, si: i + 1, strokes: i < 9 ? 5 : null, shots: [] }));
  const r = { holes, hcpIndex: 10, rating: 70, slope: 113 };
  assert.equal(S.playedNine(r), 'front');
  const n = S.roundToNine(r, 'front');
  assert.equal(n.holes.length, 9);
  assert.equal(n.rating, 35);
  assert.equal(n.holeOffset, 0);
  assert.equal(n.playingHcp, S.courseHandicap(10, { holes: n.holes, rating: 35, slope: 113 }));
  holes[12].strokes = 4;
  assert.equal(S.playedNine(r), null);
});

test('suggestClubs matches course holes for back-nine rounds', () => {
  const past = { courseId: 'c', holeOffset: 9, holes: [{ par: 4, shots: [{ club: '3W', result: 'fairway' }, { club: 'PW', result: 'green' }, { club: 'Putter', result: 'holed' }] }] };
  const s = S.suggestClubs([past], { courseId: 'c', hole: 9, par: 4, from: 'tee' }, ['Driver', '3W', 'PW', 'Putter']);
  assert.equal(s[0], '3W');
});
