// Pure scoring/statistics helpers. Loaded in the browser as a plain script
// (exposes window.GolfStats) and in Node for tests (module.exports).
(function (root) {
  'use strict';

  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

  // A hole counts once its score is entered, or, when it's being recorded
  // shot by shot, once the ball is holed (so a half-played hole doesn't skew
  // the running score).
  function playedHoles(round) {
    return round.holes.filter((h) => isNum(h.strokes) && h.strokes > 0 && (!shotsOf(h).length || isHoled(h)));
  }

  // Penalty types: 'drop' (1 stroke: penalty area, unplayable, etc.) and
  // 'sd' (stroke and distance: OB, lost ball, replay from previous spot).
  const PENALTY_TYPES = { drop: 'Drop', sd: 'Stroke & distance' };
  const penaltiesOf = (h) => (Array.isArray(h.penalties) ? h.penalties : []);

  // ---- Clubs and shot-by-shot entry ----
  const ALL_CLUBS = ['Driver', '3W', '5W', '7W', '2H', '3H', '4H', '5H', '2i', '3i', '4i', '5i', '6i', '7i', '8i', '9i', 'PW', 'GW', 'SW', 'LW', 'Putter'];
  const DEFAULT_BAG = ['Driver', '3W', '5W', '4H', '5i', '6i', '7i', '8i', '9i', 'PW', 'GW', 'SW', 'LW', 'Putter'];
  // Where a shot finished. drop / sd also add a penalty stroke.
  const RESULTS = {
    fairway: 'Fairway',
    rough: 'Rough',
    green: 'Green',
    fringe: 'Fringe',
    holed: 'Holed',
    bunker: 'Bunker',
    recovery: 'Trees / other',
    drop: 'Penalty area (drop)',
    sd: 'OB / lost (stroke & distance)',
  };
  // Optional detail per shot. Full shots: strike + direction. Putts: pace + line.
  const STRIKES = { good: 'Good', topped: 'Topped', fat: 'Fat', thin: 'Thin' };
  const DIRS = { L: 'Left', S: 'Straight', R: 'Right' };
  const PUTT_PACE = { short: 'Short', good: 'Good pace', long: 'Long' };
  const PUTT_LINE = { L: 'Left', S: 'On target', R: 'Right' };
  const GOOD_OUTCOME = { fairway: 1, green: 1, holed: 1 };
  const shotsOf = (h) => (Array.isArray(h.shots) ? h.shots : []);
  const isPutter = (club) => club === 'Putter';

  // Holes entered shot by shot get their score, putts, fairway and penalties
  // derived from the shots. Holes with no shots keep whatever was typed in.
  // "Picked up" is recorded as a marker at the end of the hole, not a stroke.
  // It carries the score the hole is given (net double bogey).
  const isPickup = (s) => s && s.result === 'pickup';
  const realShots = (h) => shotsOf(h).filter((s) => !isPickup(s));

  // Holes entered shot by shot get their score, putts, fairway and penalties
  // derived from the shots. Holes with no shots keep whatever was typed in.
  // Only putts played from the green count as putts.
  function applyShots(h) {
    const all = shotsOf(h);
    if (!all.length) return h;
    const shots = realShots(h);
    const lies = shotLies(shots);
    h.penalties = shots.filter((s) => s.result === 'drop' || s.result === 'sd').map((s) => ({ type: s.result }));
    h.strokes = shots.length + h.penalties.length;
    h.putts = shots.filter((s, k) => isPutter(s.club) && lies[k] === 'green').length;
    const last = all[all.length - 1];
    if (isPickup(last)) {
      h.pickedUp = true;
      h.strokes = Math.max(h.strokes, last.score || 0);
    } else delete h.pickedUp;
    const tee = shots.length ? shots[0].result : null;
    h.fairway = h.par < 4 || !tee ? null : tee === 'fairway' || tee === 'fringe' || tee === 'green' || tee === 'holed';
    return h;
  }

  // Stroke number each shot was played as (penalty strokes count too).
  // A "picked up" marker has no stroke number.
  function strokeNumbers(shots) {
    let n = 0;
    return shots.map((s) => {
      if (isPickup(s)) return null;
      const here = ++n;
      if (s.result === 'drop' || s.result === 'sd') n++;
      return here;
    });
  }

  // A hole is finished once the ball is holed or the player picked up.
  const isHoled = (h) => {
    const shots = shotsOf(h);
    if (!shots.length) return isNum(h.strokes) && h.strokes > 0;
    const r = shots[shots.length - 1].result;
    return r === 'holed' || r === 'pickup';
  };

  function clubStats(rounds) {
    const by = {};
    const get = (c) =>
      (by[c] = by[c] || {
        club: c, uses: 0, teeShots: 0, teeFairways: 0, teeStruck: 0, teeGoodFairways: 0, approach: 0, toGreen: 0, penalties: 0,
        struck: 0, strikes: { good: 0, topped: 0, fat: 0, thin: 0 }, aimed: 0, dirs: { L: 0, S: 0, R: 0 },
      });
    rounds.forEach((r) =>
      r.holes.forEach((h) => {
        // Where each shot was played from: stroke & distance replays from the
        // same spot, otherwise from wherever the last shot finished.
        let lie = 'tee';
        shotsOf(h).forEach((s) => {
          const from = lie;
          if (s.result !== 'sd') lie = s.result;
          if (!s.club) return;
          const c = get(s.club);
          c.uses++;
          if (s.result === 'drop' || s.result === 'sd') c.penalties++;
          if (!isPutter(s.club)) {
            if (STRIKES[s.strike]) (c.struck++, c.strikes[s.strike]++);
            if (DIRS[s.dir]) (c.aimed++, c.dirs[s.dir]++);
          }
          const teeOnLongHole = from === 'tee' && h.par >= 4;
          if (teeOnLongHole) {
            c.teeShots++;
            const fw = s.result === 'fairway' || s.result === 'green' || s.result === 'holed';
            if (fw) c.teeFairways++;
            // "Well-struck fairway": found the fairway AND hit it well.
            if (STRIKES[s.strike]) {
              c.teeStruck++;
              if (fw && s.strike === 'good') c.teeGoodFairways++;
            }
          }
          // Tee shots on par 4s/5s aren't trying to find the green.
          if (!isPutter(s.club) && from !== 'green' && !teeOnLongHole) {
            c.approach++;
            if (s.result === 'green' || s.result === 'holed') c.toGreen++;
          }
        });
      })
    );
    const order = (c) => (ALL_CLUBS.indexOf(c) === -1 ? 99 : ALL_CLUBS.indexOf(c));
    return Object.values(by).sort((a, b) => order(a.club) - order(b.club));
  }

  // Where each shot was played from. Stroke & distance replays from the same
  // spot; otherwise the next shot is played from where the last one finished.
  function shotLies(shots) {
    let lie = 'tee';
    return shots.map((s) => {
      const from = lie;
      if (s.result !== 'sd') lie = s.result;
      return from;
    });
  }

  // Clubs you usually hit in this situation, most likely first.
  // ctx: { courseId, hole (index), par, from (lie) }. Same hole on the same
  // course counts most; then the same lie (and, off the tee, the same par).
  function suggestClubs(rounds, ctx, bag, max = 3) {
    const inBag = new Set(bag);
    const score = {};
    const add = (club, w, t) => {
      if (!club || !inBag.has(club)) return;
      const cur = (score[club] = score[club] || { w: 0, t: 0 });
      cur.w += w;
      cur.t = Math.max(cur.t, t);
    };
    rounds.forEach((r) => {
      const t = r.updatedAt || 0;
      r.holes.forEach((h, i) => {
        const shots = shotsOf(h);
        const lies = shotLies(shots);
        shots.forEach((s, k) => {
          if (lies[k] !== ctx.from) return;
          // compare course hole numbers (a back-nine round's first hole is hole 10)
          const sameHole = ctx.courseId && r.courseId === ctx.courseId && i + (r.holeOffset || 0) === ctx.hole;
          if (sameHole) add(s.club, 5, t);
          else if (ctx.from !== 'tee' || (h.par >= 4) === (ctx.par >= 4)) add(s.club, h.par === ctx.par ? 1 : 0.5, t);
        });
      });
    });
    const ranked = Object.entries(score)
      .sort((a, b) => b[1].w - a[1].w || b[1].t - a[1].t)
      .map(([c]) => c);
    // Sensible starting points before there's any history.
    const fallback = ctx.from === 'green' ? ['Putter'] : ctx.from === 'tee' && ctx.par >= 4 ? ['Driver'] : [];
    fallback.forEach((c) => {
      if (inBag.has(c) && !ranked.includes(c)) ranked.push(c);
    });
    return ranked.slice(0, max);
  }

  // Ball striking across full shots (not putts) where a strike was recorded.
  function strikeSummary(rounds) {
    const out = { n: 0, counts: { good: 0, topped: 0, fat: 0, thin: 0 }, dirN: 0, dirs: { L: 0, S: 0, R: 0 }, unlucky: 0, lucky: 0, perRound: [] };
    rounds
      .slice()
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .forEach((r) => {
        let n = 0;
        let good = 0;
        r.holes.forEach((h) =>
          shotsOf(h).forEach((s) => {
            if (isPutter(s.club)) return;
            if (DIRS[s.dir]) (out.dirN++, out.dirs[s.dir]++);
            if (!STRIKES[s.strike]) return;
            n++;
            out.counts[s.strike]++;
            const goodOutcome = !!GOOD_OUTCOME[s.result];
            if (s.strike === 'good') {
              good++;
              if (!goodOutcome) out.unlucky++; // hit it well, still ended up in trouble
            } else if (goodOutcome) out.lucky++; // mishit, got away with it
          })
        );
        if (n) out.perRound.push({ id: r.id, date: r.date, courseName: r.courseName, n, good });
        out.n += n;
      });
    out.goodPct = out.n ? out.counts.good / out.n : null;
    return out;
  }

  // Missed putts by pace and line, e.g. grid.short.S = short but on target.
  function puttSummary(rounds) {
    const grid = { short: { L: 0, S: 0, R: 0 }, good: { L: 0, S: 0, R: 0 }, long: { L: 0, S: 0, R: 0 } };
    const pace = { short: 0, good: 0, long: 0 };
    const line = { L: 0, S: 0, R: 0 };
    let n = 0;
    let paceN = 0;
    let lineN = 0;
    rounds.forEach((r) =>
      r.holes.forEach((h) => {
        const lies = shotLies(shotsOf(h));
        shotsOf(h).forEach((s, k) => {
          if (!isPutter(s.club) || s.result === 'holed' || lies[k] !== 'green') return;
          const p = PUTT_PACE[s.pace] ? s.pace : null;
          const l = PUTT_LINE[s.dir] ? s.dir : null;
          if (!p && !l) return;
          n++;
          if (p) (paceN++, pace[p]++);
          if (l) (lineN++, line[l]++);
          if (p && l) grid[p][l]++;
        });
      })
    );
    return { n, paceN, lineN, pace, line, grid };
  }

  function roundTotals(round) {
    const holes = playedHoles(round);
    const strokes = sum(holes.map((h) => h.strokes));
    const par = sum(holes.map((h) => h.par));
    const puttHoles = holes.filter((h) => isNum(h.putts));
    const fwHoles = holes.filter((h) => h.par >= 4 && (h.fairway === true || h.fairway === false));
    const girHoles = holes.filter((h) => isNum(h.putts));
    return {
      holesPlayed: holes.length,
      strokes,
      par,
      toPar: strokes - par,
      putts: puttHoles.length ? sum(puttHoles.map((h) => h.putts)) : null,
      fairwaysHit: fwHoles.filter((h) => h.fairway).length,
      fairwayChances: fwHoles.length,
      gir: girHoles.filter(isGir).length,
      girChances: girHoles.length,
      penalties: sum(holes.map((h) => penaltiesOf(h).length)),
      penaltiesDrop: sum(holes.map((h) => penaltiesOf(h).filter((p) => p.type === 'drop').length)),
      penaltiesSD: sum(holes.map((h) => penaltiesOf(h).filter((p) => p.type === 'sd').length)),
    };
  }

  // Green in regulation: reached the green in (par - 2) strokes or fewer.
  function isGir(hole) {
    const shots = realShots(hole);
    if (shots.length) {
      // On the green (or in the hole) within par minus two strokes.
      const nums = strokeNumbers(shots);
      const k = shots.findIndex((s) => s.result === 'green' || s.result === 'holed');
      return k !== -1 && nums[k] <= hole.par - 2;
    }
    if (!isNum(hole.strokes) || !isNum(hole.putts)) return false;
    return hole.strokes - hole.putts <= hole.par - 2;
  }

  // ---- Handicap strokes and Stableford ----
  // Course (playing) handicap from a handicap index, for this round's holes.
  function courseHandicap(index, { holes, rating, slope }) {
    if (!isNum(index)) return null;
    const n = holes.length;
    const par = sum(holes.map((h) => (typeof h === 'number' ? h : h.par)));
    const idx = n === 9 ? index / 2 : index;
    const r = isNum(rating) ? rating : par;
    const sl = isNum(slope) ? slope : 113;
    return Math.round(idx * (sl / 113) + (r - par));
  }

  // ---- 9 holes of an 18-hole course ----
  // part: 'front' (holes 1–9), 'back' (10–18) or anything else for all holes.
  // Returns the holes, stroke indexes and rating to play, plus holeOffset
  // (0 or 9) so hole numbers and history line up with the course.
  const NINES = { front: 0, back: 9 };
  function courseNine(course, part) {
    const si = course.si || null;
    if (course.holes.length !== 18 || !(part in NINES)) {
      return { holes: course.holes.slice(), si: si && si.slice(), rating: isNum(course.rating) ? course.rating : null, holeOffset: 0, nine: null };
    }
    const off = NINES[part];
    return {
      holes: course.holes.slice(off, off + 9),
      si: si && si.slice(off, off + 9),
      // A nine is roughly half the course; the slope stays the same.
      rating: isNum(course.rating) ? Math.round((course.rating / 2) * 10) / 10 : null,
      holeOffset: off,
      nine: part,
    };
  }

  const holeTouched = (h) => h.strokes != null || shotsOf(h).length > 0 || !!h.pickedUp;
  // For an 18-hole round where only one nine has anything entered, which one.
  function playedNine(round) {
    if (round.holes.length !== 18) return null;
    const front = round.holes.slice(0, 9).some(holeTouched);
    const back = round.holes.slice(9).some(holeTouched);
    if (front && !back) return 'front';
    if (back && !front) return 'back';
    return null;
  }

  // Turn an 18-hole round into a 9-hole one (front or back). Returns the
  // fields to change; the holes of the other nine are dropped.
  function roundToNine(round, part) {
    if (round.holes.length !== 18 || !(part in NINES)) return null;
    const off = NINES[part];
    const out = {
      holes: round.holes.slice(off, off + 9),
      holeOffset: off,
      nine: part,
      rating: isNum(round.rating) ? Math.round((round.rating / 2) * 10) / 10 : null,
    };
    out.playingHcp = courseHandicap(round.hcpIndex, { holes: out.holes, rating: out.rating, slope: round.slope });
    return out;
  }

  // Handicap strokes received on each hole. Needs a stroke index on every
  // hole to place the odd strokes; without one, only the strokes every hole
  // gets are placed and the rest (`spare`) are left over.
  function strokesReceived(round) {
    const holes = round.holes;
    const n = holes.length;
    const hcp = isNum(round.playingHcp) ? Math.max(0, Math.round(round.playingHcp)) : 0;
    const base = Math.floor(hcp / n);
    const extra = hcp % n;
    const haveSI = holes.every((h) => isNum(h.si));
    if (!extra) return { recv: holes.map(() => base), spare: 0 };
    if (!haveSI) return { recv: holes.map(() => base), spare: extra };
    // rank the holes by stroke index (works for 9-hole rounds using 18-hole SIs)
    const order = holes.map((h, i) => i).sort((a, b) => holes[a].si - holes[b].si);
    const recv = holes.map(() => base);
    order.slice(0, extra).forEach((i) => recv[i]++);
    return { recv, spare: 0 };
  }

  const pointsFor = (strokes, par, recv) => Math.max(0, 2 + par + recv - strokes);

  // Stableford points per hole (null if not played) and in total. Without
  // stroke indexes, leftover handicap strokes are added to the total as an
  // estimate (one point each, on holes where one more stroke would score).
  function stableford(round) {
    const { recv, spare } = strokesReceived(round);
    const played = new Set(playedHoles(round));
    const perHole = round.holes.map((h, i) => (played.has(h) ? pointsFor(h.strokes, h.par, recv[i]) : null));
    let total = sum(perHole.filter(isNum));
    let approx = false;
    if (spare) {
      const couldGain = round.holes.filter((h, i) => played.has(h) && h.strokes <= h.par + 2 + recv[i]).length;
      const share = Math.round((spare * played.size) / round.holes.length);
      total += Math.min(share, couldGain);
      approx = true;
    }
    return { perHole, total, approx, recv, hasHandicap: isNum(round.playingHcp) };
  }

  // Score a picked-up hole is given: net double bogey.
  const pickupScore = (par, recv) => par + 2 + (recv || 0);

  function scoreName(strokes, par) {
    const d = strokes - par;
    if (strokes === 1) return 'ace';
    if (d <= -2) return 'eagle';
    if (d === -1) return 'birdie';
    if (d === 0) return 'par';
    if (d === 1) return 'bogey';
    return 'double+';
  }

  function formatToPar(n) {
    if (n === 0) return 'E';
    return n > 0 ? '+' + n : String(n);
  }

  // Score differential per WHS: (113 / slope) * (adjusted gross - course rating).
  // Uses net double bogey cap without handicap strokes (par + 2) as a simple
  // adjustment. Only complete rounds (all holes entered) count.
  function differential(round) {
    const holes = round.holes;
    if (playedHoles(round).length !== holes.length) return null;
    const adjusted = sum(holes.map((h) => Math.min(h.strokes, h.par + 2)));
    const par = sum(holes.map((h) => h.par));
    const rating = isNum(round.rating) ? round.rating : par;
    const slope = isNum(round.slope) ? round.slope : 113;
    let diff = (113 / slope) * (adjusted - rating);
    if (holes.length === 9) diff *= 2; // crude 9-hole → 18-hole scaling
    return Math.round(diff * 10) / 10;
  }

  // WHS table: number of lowest differentials used for 3..20 rounds.
  const WHS_COUNT = [null, null, null, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 6, 6, 7, 8];
  const WHS_ADJ = { 3: -2, 4: -1, 6: -1 };

  // rounds: newest-first or any order; we sort by date and use the latest 20.
  function handicapIndex(rounds) {
    const diffs = rounds
      .slice()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map(differential)
      .filter(isNum)
      .slice(0, 20);
    if (diffs.length < 3) return null;
    const n = WHS_COUNT[diffs.length];
    const best = diffs.slice().sort((a, b) => a - b).slice(0, n);
    const avg = sum(best) / n + (WHS_ADJ[diffs.length] || 0);
    return Math.floor(avg * 10) / 10;
  }

  function overallStats(rounds) {
    const totals = rounds.map(roundTotals).filter((t) => t.holesPlayed > 0);
    const full18 = rounds
      .filter((r) => r.holes.length === 18 && playedHoles(r).length === 18)
      .map(roundTotals);
    const dist = { ace: 0, eagle: 0, birdie: 0, par: 0, bogey: 0, 'double+': 0 };
    let holeCount = 0;
    rounds.forEach((r) =>
      playedHoles(r).forEach((h) => {
        dist[scoreName(h.strokes, h.par)]++;
        holeCount++;
      })
    );
    const puttHoles = totals.reduce((a, t) => a + (t.putts === null ? 0 : t.girChances), 0);
    const puttSum = totals.reduce((a, t) => a + (t.putts || 0), 0);
    const fw = totals.reduce((a, t) => [a[0] + t.fairwaysHit, a[1] + t.fairwayChances], [0, 0]);
    const gir = totals.reduce((a, t) => [a[0] + t.gir, a[1] + t.girChances], [0, 0]);
    return {
      rounds: totals.length,
      holes: holeCount,
      scoringAvg18: full18.length ? sum(full18.map((t) => t.strokes)) / full18.length : null,
      best18: full18.length ? Math.min(...full18.map((t) => t.strokes)) : null,
      puttsPerHole: puttHoles ? puttSum / puttHoles : null,
      puttsPerRound: puttHoles ? (puttSum / puttHoles) * 18 : null,
      fairwayPct: fw[1] ? fw[0] / fw[1] : null,
      girPct: gir[1] ? gir[0] / gir[1] : null,
      distribution: dist,
      penaltiesPerRound: totals.length ? sum(totals.map((t) => t.penalties)) / totals.length : null,
      penaltiesDrop: sum(totals.map((t) => t.penaltiesDrop)),
      penaltiesSD: sum(totals.map((t) => t.penaltiesSD)),
      handicap: handicapIndex(rounds),
    };
  }

  const api = { isPickup, courseHandicap, courseNine, playedNine, roundToNine, strokesReceived, stableford, pickupScore, shotLies, suggestClubs, STRIKES, DIRS, PUTT_PACE, PUTT_LINE, strikeSummary, puttSummary, ALL_CLUBS, DEFAULT_BAG, RESULTS, shotsOf, applyShots, strokeNumbers, isHoled, clubStats, PENALTY_TYPES, penaltiesOf, roundTotals, isGir, scoreName, formatToPar, differential, handicapIndex, overallStats };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GolfStats = api;
})(typeof window !== 'undefined' ? window : globalThis);
