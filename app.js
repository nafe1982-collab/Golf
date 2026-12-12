(function () {
  'use strict';
  const S = window.GolfStats;
  const G = window.GolfSync;
  const STORAGE_KEY = 'golf-tracker:v1';
  const SYNC_KEY = 'golf-tracker:sync';
  const PREFS_KEY = 'golf-tracker:prefs';
  const view = document.getElementById('view');

  // ---------- storage ----------
  function load() {
    let d;
    try {
      d = G.normalize(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    } catch (e) {
      d = G.normalize(null);
    }
    // Rounds saved before "Finish round" existed count as finished.
    d.rounds.forEach((r) => {
      if (r.finished === undefined) r.finished = true;
    });
    return d;
  }
  let data = load();
  const saveState = { ok: true, at: null };

  function writeLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      saveState.ok = true;
      saveState.at = Date.now();
    } catch (e) {
      saveState.ok = false;
    }
    showSaveStatus();
    return saveState.ok;
  }
  function save() {
    const ok = writeLocal();
    scheduleSync(1500);
    return ok;
  }
  const touch = (rec) => (rec.updatedAt = Date.now());
  const tombstone = (id) => (data.deleted[id] = Date.now());

  function loadPrefs() {
    try {
      return Object.assign({ entry: 'shots', wake: true }, JSON.parse(localStorage.getItem(PREFS_KEY)));
    } catch (e) {
      return { entry: 'shots', wake: true };
    }
  }
  let prefs = loadPrefs();
  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (e) {
      /* preference just won't stick */
    }
  }
  const bag = () => (data.bag && data.bag.clubs.length ? data.bag.clubs : S.DEFAULT_BAG);

  // ---------- helpers ----------
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };
  const fmtDate = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  };
  const fmtTime = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const pct = (v) => (v == null ? '—' : Math.round(v * 100) + '%');
  const num = (v, digits = 1) => (v == null ? '—' : v.toFixed(digits));
  const toParClass = (n) => (n < 0 ? 'under' : n > 0 ? 'over' : '');
  const findRound = (id) => data.rounds.find((r) => r.id === id);
  const findCourse = (id) => data.courses.find((c) => c.id === id);
  const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.updatedAt || 0) - (a.updatedAt || 0));
  const sortedRounds = () => data.rounds.slice().sort(byDateDesc);
  const parseNum = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));
  const sumPar = (holes) => holes.reduce((a, h) => a + (typeof h === 'number' ? h : h.par), 0);
  const firstOpenHole = (r) => {
    const i = r.holes.findIndex((h) => !S.isHoled(h));
    return i === -1 ? r.holes.length : i + 1;
  };
  const allHoled = (r) => r.holes.every((h) => S.isHoled(h));
  // Holes recorded shot by shot where no shot is marked "Holed" yet. They
  // don't count towards the score until they are, so we flag them loudly.
  const unfinishedHoles = (r) => r.holes.map((h, j) => (S.shotsOf(h).length && !S.isHoled(h) ? j : -1)).filter((j) => j >= 0);
  // Number of hole j (0-based) on the course: a back-nine round starts at 10.
  const holeNo = (r, j) => j + 1 + (r.holeOffset || 0);
  const holesLabel = (r) => (r.nine ? `${r.nine === 'back' ? 'back' : 'front'} 9` : `${r.holes.length} holes`);
  const holeList = (r, js) =>
    js.length === 1 ? `hole ${holeNo(r, js[0])}` : `holes ${js.slice(0, -1).map((j) => holeNo(r, j)).join(', ')} and ${holeNo(r, js[js.length - 1])}`;
  function unfinishedWarning(r, except) {
    const js = unfinishedHoles(r).filter((j) => j !== except);
    if (!js.length) return '';
    return `<div class="warn" role="alert">
      <div>⚠ <strong>${holeList(r, js).replace(/^h/, 'H')} ${js.length > 1 ? "aren't" : "isn't"} counted</strong> – no shot is marked <em>Holed</em>. Add the last putt (or edit the last shot to Holed).</div>
      <div class="warn-links">${js.map((j) => `<a class="btn" href="#play/${r.id}/${j + 1}">Fix hole ${holeNo(r, j)} ›</a>`).join('')}</div>
    </div>`;
  }
  const inProgress = () => sortedRounds().filter((r) => !r.finished);
  const resultLabel = (res) => ({ drop: 'Penalty drop', sd: 'OB / lost', pickup: 'Picked up' }[res] || S.RESULTS[res] || res);

  // ---------- keep the screen awake while scoring ----------
  const wake = { lock: null, pending: false };
  const wakeSupported = () => 'wakeLock' in navigator;
  async function updateWakeLock() {
    const want = prefs.wake !== false && location.hash.startsWith('#play/') && document.visibilityState === 'visible';
    if (want && !wake.lock && !wake.pending && wakeSupported()) {
      wake.pending = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        wake.lock = lock;
        lock.addEventListener('release', () => {
          if (wake.lock === lock) wake.lock = null;
          showSaveStatus();
        });
      } catch (e) {
        /* refused (e.g. low battery mode) – the phone just sleeps as usual */
      } finally {
        wake.pending = false;
      }
      // the page may have been left while we were waiting
      if (wake.lock && !location.hash.startsWith('#play/')) updateWakeLock();
    } else if (!want && wake.lock) {
      const lock = wake.lock;
      wake.lock = null;
      lock.release().catch(() => {});
    }
    showSaveStatus();
  }

  // ---------- routing ----------
  function route(keepScroll) {
    const parts = (location.hash.slice(1) || 'rounds').split('/');
    const name = parts[0];
    const tab = { round: 'rounds', new: 'play', play: 'play', course: 'more', courses: 'more', bag: 'more', sync: 'more', backup: 'more' }[name] || name;
    document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
    const open = inProgress()[0];
    document.getElementById('tab-play').href = open ? `#play/${open.id}/${firstOpenHole(open)}` : '#new';
    const render = {
      rounds: renderRounds,
      new: renderNew,
      play: renderPlay,
      round: renderRound,
      stats: renderStats,
      more: renderMore,
      courses: renderCourses,
      course: renderCourse,
      bag: renderBag,
      sync: renderSync,
      backup: renderBackup,
    }[name] || renderRounds;
    if (name !== 'play') {
      cancelAdvance();
      play.key = null;
      clearTimeout(undo.timer);
      undo.msg = null;
    }
    render(parts[1], parts[2]);
    if (!keepScroll) window.scrollTo(0, 0);
    updateWakeLock();
  }
  function rerender() {
    const a = document.activeElement;
    if (a && view.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
    route(true);
  }
  window.addEventListener('hashchange', () => route());
  const go = (hash) => {
    if (location.hash === '#' + hash) route();
    else location.hash = hash;
  };

  // ---------- rounds (home) ----------
  function roundItem(r) {
    const t = S.roundTotals(r);
    return `<li><a class="list-item" href="#round/${r.id}">
      <div><strong>${esc(r.courseName)}</strong>
        <div class="sub">${fmtDate(r.date)} · ${holesLabel(r)}${t.holesPlayed < r.holes.length ? ` · thru ${t.holesPlayed}` : ''}${unfinishedHoles(r).length ? ` · <span class="warn-text">⚠ ${holeList(r, unfinishedHoles(r))} not finished</span>` : ''}</div></div>
      <div class="score">${t.holesPlayed ? t.strokes : '–'}
        <div class="sub topar ${toParClass(t.toPar)}">${t.holesPlayed ? `${S.formatToPar(t.toPar)} · ${ptsText(S.stableford(r))}` : ''}</div></div>
    </a></li>`;
  }
  function renderRounds() {
    const open = inProgress();
    const done = sortedRounds().filter((r) => r.finished);
    view.innerHTML = `
      ${open
        .map((r) => {
          const t = S.roundTotals(r);
          const n = firstOpenHole(r);
          return `<div class="card resume">
            <div><div class="eyebrow">Round in progress</div><strong>${esc(r.courseName)}</strong>
              <div class="sub">${fmtDate(r.date)} · ${t.holesPlayed ? `${t.strokes} (${S.formatToPar(t.toPar)}) thru ${t.holesPlayed}` : 'not started'}</div></div>
            <a class="btn primary big" href="#play/${r.id}/${n}">${allHoled(r) ? 'Review &amp; finish' : `Continue · hole ${holeNo(r, n - 1)}`}</a>
          </div>`;
        })
        .join('')}
      ${
        !data.rounds.length
          ? `<div class="empty card"><div class="empty-icon">⛳</div><p>No rounds yet.</p><a class="btn primary big" href="#new">Start a round</a></div>`
          : `<div class="section-head"><h2>Rounds</h2><a class="btn" href="#new">+ New round</a></div>
             ${done.length ? `<ul class="list">${done.map(roundItem).join('')}</ul>` : '<p class="muted">Finished rounds will show here.</p>'}`
      }`;
  }

  // An 18-hole round where only one nine was played can become a 9-hole round.
  function nineOffer(r) {
    if (r.holes.length !== 18) return '';
    const played = S.playedNine(r);
    const untouched = !r.holes.some((h) => h.strokes != null || S.shotsOf(h).length || h.pickedUp);
    if (!played && !untouched) return '';
    const btn = (part, text) => `<button type="button" class="btn${played === part ? ' primary' : ''}" data-nine="${part}">${text}</button>`;
    return `<div class="card">
        <strong>Only played 9?</strong>
        <p class="muted small" style="margin:4px 0 0">${
          played ? `Nothing is entered on the ${played === 'front' ? 'back' : 'front'} 9. Make it a 9-hole round so the score, Stableford and handicap count 9 holes.` : 'Make it a 9-hole round so the score, Stableford and handicap count 9 holes.'
        }</p>
        <div class="nine-offer">${played ? btn(played, `Make this a ${played} 9 round`) : btn('front', 'Front 9 (1–9)') + btn('back', 'Back 9 (10–18)')}</div>
      </div>`;
  }

  // ---------- new round ----------
  function renderNew() {
    const courses = data.courses.slice().sort((a, b) => a.name.localeCompare(b.name));
    // Prefill: the handicap they last typed, else the app's own estimate.
    const est = S.handicapIndex(data.rounds);
    const hcpDefault =
      prefs.hcp != null ? { value: prefs.hcp, source: '' } : est != null ? { value: est, source: 'Estimated from your rounds.' } : { value: null, source: '' };
    view.innerHTML = `
      <h2>New round</h2>
      <form class="card" id="new-form">
        <label class="field">Course
          <select name="course" required>
            ${courses.map((c) => `<option value="${c.id}">${esc(c.name)} (${c.holes.length} holes, par ${sumPar(c.holes)})</option>`).join('')}
            <option value="__quick18">Other course – 18 holes, par 72</option>
            <option value="__quick9">Other course – 9 holes, par 36</option>
          </select>
        </label>
        <fieldset class="field seg-field" id="nine-field">
          <legend>Holes</legend>
          <div class="seg seg3">
            <label><input type="radio" name="nine" value="all" checked><span>18 holes</span></label>
            <label><input type="radio" name="nine" value="front"><span>Front 9<small>holes 1–9</small></span></label>
            <label><input type="radio" name="nine" value="back"><span>Back 9<small>holes 10–18</small></span></label>
          </div>
        </fieldset>
        <label class="field">Date<input type="date" name="date" value="${today()}" required></label>
        <label class="field">Handicap <span class="muted small">(optional – for Stableford points)</span>
          <input type="number" name="hcp" step="0.1" min="-10" max="54" inputmode="decimal" value="${hcpDefault.value ?? ''}" placeholder="Leave blank to play off scratch">
          <span class="hint" id="hcp-hint"></span>
        </label>
        <fieldset class="field seg-field">
          <legend>Scoring</legend>
          <div class="seg">
            <label><input type="radio" name="entry" value="shots" ${prefs.entry === 'shots' ? 'checked' : ''}><span>Shot by shot<small>club + result each shot</small></span></label>
            <label><input type="radio" name="entry" value="quick" ${prefs.entry === 'quick' ? 'checked' : ''}><span>Quick score<small>strokes &amp; putts per hole</small></span></label>
          </div>
        </fieldset>
        <button class="primary big block" type="submit">Tee off</button>
        <p class="muted center small">Playing somewhere new? <a href="#course/new">Add the course</a> first so par is right.</p>
      </form>`;
    const form = view.querySelector('#new-form');
    const pickCourse = (cid) =>
      cid === '__quick18'
        ? { id: null, name: 'Unnamed course', holes: [4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5] }
        : cid === '__quick9'
          ? { id: null, name: 'Unnamed course', holes: [4, 4, 3, 4, 5, 4, 3, 4, 5] }
          : findCourse(cid);
    // The holes being played: all of them, or one nine of an 18-hole course.
    const nineField = view.querySelector('#nine-field');
    const chosenPart = () => (pickCourse(form.course.value).holes.length === 18 ? form.querySelector('[name=nine]:checked').value : 'all');
    const playing = () => S.courseNine(pickCourse(form.course.value), chosenPart());
    // Explain what the handicap means for this course, as it's typed.
    const updateHint = () => {
      nineField.hidden = pickCourse(form.course.value).holes.length !== 18;
      const idx = parseNum(form.hcp.value);
      const c = { ...playing(), slope: pickCourse(form.course.value).slope };
      const hint = view.querySelector('#hcp-hint');
      if (idx == null) {
        hint.textContent = 'Points are worked out with no handicap strokes. You can add one later.';
        return;
      }
      const ch = S.courseHandicap(idx, c);
      const siNote = c.si && c.si.every((x) => x != null) ? '' : ' (add stroke indexes to the course to place them exactly)';
      hint.textContent = `${hcpDefault.source && Number(form.hcp.value) === hcpDefault.value ? hcpDefault.source + ' ' : ''}You get ${ch} stroke${ch === 1 ? '' : 's'} over these ${c.holes.length} holes${siNote}.`;
    };
    form.course.addEventListener('change', updateHint);
    nineField.addEventListener('change', updateHint);
    form.hcp.addEventListener('input', updateHint);
    updateHint();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      prefs.entry = f.get('entry') || 'shots';
      const idx = parseNum(f.get('hcp'));
      // Remember a handicap the player typed in themselves.
      if (idx !== hcpDefault.value || !hcpDefault.source) prefs.hcp = idx;
      savePrefs();
      const course = pickCourse(f.get('course'));
      const part = playing();
      const round = {
        id: uid(),
        courseId: course.id,
        courseName: course.name,
        date: f.get('date') || today(),
        rating: part.rating,
        slope: course.slope ?? null,
        hcpIndex: idx,
        playingHcp: S.courseHandicap(idx, { holes: part.holes, rating: part.rating, slope: course.slope }),
        ...(part.nine ? { nine: part.nine, holeOffset: part.holeOffset } : {}),
        notes: '',
        finished: false,
        holes: part.holes.map((par, k) => ({ par, si: (part.si && part.si[k]) ?? null, strokes: null, putts: null, fairway: null, penalties: [], shots: [] })),
        updatedAt: Date.now(),
      };
      data.rounds.push(round);
      save();
      go(`play/${round.id}/1`);
    });
  }

  // ---------- play: one hole at a time ----------
  // UI-only state for the hole on screen.
  const play = { key: null, club: null, edit: null, mode: {}, extra: {}, autoNext: false, timer: null };
  const AUTO_NEXT_MS = 3000;
  function cancelAdvance() {
    clearTimeout(play.timer);
    play.timer = null;
    play.autoNext = false;
  }

  function holeMode(r, i) {
    const h = r.holes[i];
    const k = r.id + ':' + i;
    if (S.shotsOf(h).length) return 'shots';
    if (play.mode[k]) return play.mode[k];
    if (h.strokes != null) return 'quick';
    return prefs.entry;
  }

  function renderPlay(id, n) {
    const r = findRound(id);
    if (!r) return go('rounds');
    const hn = Math.min(Math.max(1, Number(n) || 1), r.holes.length);
    const i = hn - 1;
    const h = r.holes[i];
    const key = r.id + ':' + i;
    if (play.key !== key) {
      cancelAdvance();
      Object.assign(play, { key, club: null, edit: null, extra: {} });
    }
    const t = S.roundTotals(r);
    const mode = holeMode(r, i);
    const last = hn === r.holes.length;

    view.innerHTML = `
      <div class="play-head">
        <div>
          <div class="eyebrow">${esc(r.courseName)} · ${fmtDate(r.date)}</div>
          <div class="hole-title">Hole ${holeNo(r, i)} <span>Par ${h.par}</span></div>
        </div>
        <div class="running ${toParClass(t.toPar)}">${t.holesPlayed ? S.formatToPar(t.toPar) : 'E'}<small>${t.holesPlayed ? `${t.strokes} thru ${t.holesPlayed} · ${ptsText(S.stableford(r))}` : 'not started'}</small></div>
      </div>
      <nav class="strip" aria-label="Holes">
        ${r.holes
          .map((x, j) => {
            const live = S.shotsOf(x).length && !S.isHoled(x);
            const cls = live ? 'live' : x.strokes != null ? S.scoreName(x.strokes, x.par) : '';
            return `<a href="#play/${r.id}/${j + 1}" class="${cls} ${j === i ? 'current' : ''}" aria-label="Hole ${holeNo(r, j)}${live ? ', not finished' : x.strokes != null ? ', ' + x.strokes : ''}"><b>${holeNo(r, j)}</b><span>${live ? '!' : x.strokes ?? '·'}</span></a>`;
          })
          .join('')}
      </nav>
      ${unfinishedWarning(r, i)}
      <section class="card hole-card" id="hole-body">${mode === 'shots' ? shotPanel(h, r, i) : quickPanel(h, last, S.stableford(r).perHole[i], last ? null : holeNo(r, i + 1))}</section>
      <div class="savebar">
        <div class="savebar-btns">
          <button type="button" class="nav-btn" id="prev" ${hn === 1 ? 'disabled' : ''} aria-label="Previous hole">‹ ${hn > 1 ? holeNo(r, i - 1) : ''}</button>
          <button type="button" class="primary save-btn" id="save-btn">Save</button>
          ${
            last
              ? `<button type="button" class="nav-btn finish" id="finish">${r.finished ? 'Done' : 'Finish round'}</button>`
              : `<button type="button" class="nav-btn" id="next" aria-label="Next hole">${holeNo(r, i + 1)} ›</button>`
          }
        </div>
        <div class="undo-slot" id="undo-slot"></div>
        <div class="save-status" id="save-status"></div>
      </div>`;
    showSaveStatus();
    showUndo();
    const cur = view.querySelector('.strip .current');
    if (cur) cur.scrollIntoView({ block: 'nearest', inline: 'center' });

    if (play.autoNext && !play.timer) {
      play.timer = setTimeout(() => {
        const stillHere = play.key === key && play.autoNext;
        cancelAdvance();
        if (stillHere) go(`play/${r.id}/${hn + 1}`);
      }, AUTO_NEXT_MS);
    }

    let before = null; // hole as it was before this tap, for Undo
    const changed = (msg) => {
      S.applyShots(h);
      touch(r);
      save();
      if (msg && before) offerUndo(msg, r.id, i, before);
      renderPlay(r.id, hn);
    };
    const goNext = () => {
      cancelAdvance();
      saveNow();
      go(`play/${r.id}/${hn + 1}`);
    };
    const finishRound = () => {
      cancelAdvance();
      const missing = r.holes.map((x, j) => (x.strokes == null ? j : -1)).filter((j) => j >= 0);
      const open = unfinishedHoles(r);
      const problems = [];
      if (open.length) problems.push(`${holeList(r, open).replace(/^h/, 'H')} ${open.length > 1 ? 'have' : 'has'} shots but nothing marked Holed, so ${open.length > 1 ? "they won't" : "it won't"} count.`);
      if (missing.length) problems.push(`${holeList(r, missing).replace(/^h/, 'H')} ${missing.length > 1 ? 'have' : 'has'} no score.`);
      if (problems.length && !confirm(`${problems.join('\n')}\n\nFinish the round anyway?`)) {
        if (open.length) go(`play/${r.id}/${open[0] + 1}`);
        return;
      }
      r.finished = true;
      touch(r);
      saveNow();
      hideToast();
      go('round/' + r.id);
    };

    view.querySelector('#hole-body').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const d = b.dataset;
      // Any tap on the hole stops a pending move to the next hole.
      cancelAdvance();
      if (d.next != null) return goNext();
      if (d.finish != null) return finishRound();
      if (d.stay != null) return renderPlay(r.id, hn);
      before = JSON.stringify(h);
      const shots = (h.shots = S.shotsOf(h));
      if (d.mode) {
        play.mode[key] = d.mode;
        return renderPlay(r.id, hn);
      }
      // --- shot entry ---
      if (d.club !== undefined) {
        if (play.edit != null) {
          shots[play.edit].club = d.club || null;
          return changed('Shot updated');
        }
        play.club = d.club;
        return renderPlay(r.id, hn);
      }
      if (d.x) {
        // optional strike / direction / pace detail: tap again to clear
        const [field, val] = d.x.split(':');
        const target = play.edit != null ? shots[play.edit] : play.extra;
        if (field === 'combo') {
          // "Good & straight" in one tap (tap again to clear both)
          if (target.strike === 'good' && target.dir === 'S') delete target.strike, delete target.dir;
          else Object.assign(target, { strike: 'good', dir: 'S' });
        } else if (target[field] === val) delete target[field];
        else target[field] = val;
        return play.edit != null ? changed('Shot updated') : renderPlay(r.id, hn);
      }
      if (d.result) {
        if (play.edit != null) {
          shots[play.edit].result = d.result;
          return changed('Shot updated');
        }
        const shot = { club: play.club || null, result: d.result };
        // a holed putt needs no pace/line
        if (!(play.club === 'Putter' && d.result === 'holed')) Object.assign(shot, play.extra);
        shots.push(shot);
        play.club = null;
        play.extra = {};
        const no = S.strokeNumbers(shots)[shots.length - 1];
        // Holed out: move on to the next hole after a short pause.
        if (d.result === 'holed' && !last) play.autoNext = true;
        return changed(`Shot ${no}: ${shot.club || '—'} → ${resultLabel(d.result)}`);
      }
      if (d.pickup != null) {
        const recvHere = S.strokesReceived(r).recv[i];
        if (mode === 'quick') {
          h.strokes = S.pickupScore(h.par, recvHere);
          h.pickedUp = true;
        } else {
          const soFar = S.applyShots({ par: h.par, shots: shots.slice() }).strokes || 0;
          shots.push({ club: null, result: 'pickup', score: Math.max(soFar, S.pickupScore(h.par, recvHere)) });
        }
        play.club = null;
        play.extra = {};
        if (!last) play.autoNext = true;
        S.applyShots(h);
        return changed(`Hole ${holeNo(r, i)}: picked up, scored ${h.strokes}`);
      }
      if (d.cancel != null) {
        play.club = null;
        play.edit = null;
        play.extra = {};
        return renderPlay(r.id, hn);
      }
      if (d.editShot != null) {
        play.edit = Number(d.editShot);
        play.club = null;
        return renderPlay(r.id, hn);
      }
      if (d.deleteShot != null || d.undo != null) {
        shots.splice(d.undo != null ? shots.length - 1 : play.edit, 1);
        play.edit = null;
        if (!shots.length) Object.assign(h, { strokes: null, putts: null, fairway: null, penalties: [] });
        return changed(d.undo != null ? 'Last shot removed' : 'Shot deleted');
      }
      // --- quick entry ---
      if (d.field) {
        const start = d.field === 'strokes' ? h.par : 2;
        const delta = Number(d.delta);
        const v = h[d.field] == null ? (delta < 0 ? start - 1 : start) : h[d.field] + delta;
        h[d.field] = Math.max(d.field === 'strokes' ? 1 : 0, Math.min(15, v));
        if (d.field === 'strokes') delete h.pickedUp;
        if (h.putts != null && h.strokes != null && h.putts > h.strokes) h.putts = h.strokes;
        return changed(`Hole ${holeNo(r, i)}: ${h.strokes ?? '–'} strokes, ${h.putts ?? '–'} putts`);
      }
      if (d.fw) {
        const val = d.fw === 'hit';
        h.fairway = h.fairway === val ? null : val;
        return changed(h.fairway == null ? 'Fairway cleared' : h.fairway ? 'Fairway hit' : 'Fairway missed');
      }
      if (d.pen) {
        h.penalties = S.penaltiesOf(h).concat({ type: d.pen });
        h.strokes = h.strokes == null ? h.par + 1 : Math.min(15, h.strokes + 1);
        return changed(`${S.PENALTY_TYPES[d.pen]} penalty added`);
      }
      if (d.unpen != null) {
        h.penalties = S.penaltiesOf(h).filter((_, k) => k !== Number(d.unpen));
        if (h.strokes != null) h.strokes = Math.max(1, h.strokes - 1);
        return changed('Penalty removed');
      }
      if (d.clear != null) {
        Object.assign(h, { strokes: null, putts: null, fairway: null, penalties: [], shots: [] });
        delete h.pickedUp;
        return changed('Hole cleared');
      }
    });

    const saveNow = (btn) => {
      const ok = save();
      runSync();
      if (btn) {
        btn.textContent = ok ? 'Saved ✓' : 'Not saved!';
        btn.classList.toggle('flash', ok);
        setTimeout(() => {
          if (btn.isConnected) {
            btn.textContent = 'Save';
            btn.classList.remove('flash');
          }
        }, 1500);
      }
      return ok;
    };
    view.querySelector('#save-btn').addEventListener('click', (e) => saveNow(e.currentTarget));
    view.querySelector('#prev').addEventListener('click', () => {
      cancelAdvance();
      saveNow();
      go(`play/${r.id}/${hn - 1}`);
    });
    const next = view.querySelector('#next');
    if (next) next.addEventListener('click', goNext);
    const fin = view.querySelector('#finish');
    if (fin) fin.addEventListener('click', finishRound);
  }

  // ---------- undo bar (shown in the bottom bar of the hole screen) ----------
  const undo = { msg: null, roundId: null, holeIndex: null, holeBefore: null, timer: null };
  function hideToast() {
    clearTimeout(undo.timer);
    undo.msg = null;
    showUndo();
  }
  function showUndo() {
    const slot = document.getElementById('undo-slot');
    if (!slot) return;
    if (!undo.msg) {
      slot.hidden = true;
      slot.innerHTML = '';
      return;
    }
    slot.hidden = false;
    slot.innerHTML = `<span class="toast-msg">✓ ${esc(undo.msg)}</span><button type="button" class="toast-undo">Undo</button>`;
    slot.querySelector('.toast-undo').addEventListener('click', () => {
      const { roundId, holeIndex, holeBefore } = undo;
      hideToast();
      const rr = findRound(roundId);
      if (!rr) return;
      rr.holes[holeIndex] = JSON.parse(holeBefore);
      touch(rr);
      save();
      cancelAdvance();
      play.key = null; // fresh state for that hole
      go(`play/${roundId}/${holeIndex + 1}`);
    });
  }
  // Show what just changed, with an Undo that puts the hole back exactly as
  // it was (even after the app has moved on to the next hole).
  function offerUndo(msg, roundId, holeIndex, holeBefore) {
    Object.assign(undo, { msg, roundId, holeIndex, holeBefore });
    clearTimeout(undo.timer);
    undo.timer = setTimeout(hideToast, 6000);
    showUndo();
  }

  const ptsText = (st) => `${st.approx ? '≈' : ''}${st.total} pts`;

  function shotPanel(h, r, i) {
    const shots = S.shotsOf(h);
    const nums = S.strokeNumbers(shots);
    const last = i === r.holes.length - 1;
    const holed = shots.length && S.isHoled(h);
    const lastRes = shots.length ? shots[shots.length - 1].result : null;
    const lies = S.shotLies(shots);
    // where the next shot is played from
    const from = !shots.length ? 'tee' : lastRes === 'sd' ? lies[shots.length - 1] : lastRes;
    const recv = S.strokesReceived(r).recv[i];
    const pts = S.stableford(r).perHole[i];
    const list = shots.length
      ? `<ol class="shots">${shots
          .map((s, k) => {
            if (S.isPickup(s))
              return `<li><button type="button" class="shot pickup ${play.edit === k ? 'editing' : ''}" data-edit-shot="${k}" aria-label="Edit pick up">
                <span class="no">–</span><span class="club">Picked up</span><span class="res">Scored ${s.score} <small class="tags">net double bogey · 0 pts</small></span><span class="pencil" aria-hidden="true">✎</span></button></li>`;
            const pen = s.result === 'drop' || s.result === 'sd';
            return `<li><button type="button" class="shot ${play.edit === k ? 'editing' : ''}" data-edit-shot="${k}" aria-label="Edit shot ${nums[k]}">
              <span class="no">${nums[k]}</span><span class="club">${esc(s.club || '—')}</span>
              <span class="res res-${s.result}">${resultLabel(s.result)}${pen ? ' <em>+1</em>' : ''}${shotTags(s) ? `<small class="tags">${shotTags(s)}</small>` : ''}</span><span class="pencil" aria-hidden="true">✎</span></button></li>`;
          })
          .join('')}</ol>`
      : '';

    let panel;
    if (play.edit != null && shots[play.edit] && S.isPickup(shots[play.edit])) {
      panel = `<div class="panel">
        <div class="panel-title">Picked up</div>
        <p class="muted small" style="margin-top:4px">The hole is scored as ${shots[play.edit].score} (net double bogey, 0 points). Remove the pick up to carry on playing the hole.</p>
        <div class="row-btns"><button type="button" class="danger" data-delete-shot>Remove pick up</button><button type="button" class="primary" data-cancel>Done</button></div>
      </div>`;
    } else if (play.edit != null && shots[play.edit]) {
      const s = shots[play.edit];
      panel = `<div class="panel">
        <div class="panel-title">Edit shot ${nums[play.edit]}</div>
        ${clubGrid(s.club, [], true)}
        ${resultGrid(s.club, s.result, lies[play.edit])}
        ${extrasGrid(s.club, s)}
        <div class="row-btns"><button type="button" class="danger" data-delete-shot>Delete shot</button><button type="button" class="primary" data-cancel>Done</button></div>
      </div>`;
    } else if (holed) {
      panel = `<div class="holed">${
        h.pickedUp
          ? `Picked up · scored <strong>${h.strokes}</strong>`
          : `✓ Holed out in <strong>${h.strokes}</strong> <span class="topar ${toParClass(h.strokes - h.par)}">(${S.scoreName(h.strokes, h.par)})</span>`
      } <span class="pts-pill">${pts ?? 0} pt${pts === 1 ? '' : 's'}</span>
        ${play.autoNext ? `<div class="countdown" style="--ms:${AUTO_NEXT_MS}ms"><i></i></div><div class="muted small">Moving to hole ${holeNo(r, i + 1)}…</div>` : ''}
        <div class="row-btns">
          ${
            last
              ? '<button type="button" class="primary big" data-finish style="grid-column:1/-1">Finish round</button>'
              : `${play.autoNext ? '<button type="button" data-stay>Stay here</button>' : `<span class="muted small" style="align-self:center">Tap a shot to change it</span>`}<button type="button" class="primary big" data-next>Hole ${holeNo(r, i + 1)} ›</button>`
          }
        </div></div>`;
    } else if (!play.club) {
      const n = shots.length ? nums[shots.length - 1] + (lastRes === 'drop' || lastRes === 'sd' ? 2 : 1) : 1;
      const where = !shots.length ? 'off the tee' : lastRes === 'green' ? 'on the green' : lastRes === 'sd' ? 'replaying from the same spot' : lastRes === 'drop' ? 'after the drop' : `from the ${resultLabel(lastRes).toLowerCase()}`;
      const usual = S.suggestClubs(data.rounds, { courseId: r.courseId, hole: holeNo(r, i) - 1, par: h.par, from }, bag());
      // Holing this next shot would still score 0 Stableford points.
      const noPointsLeft = n >= S.pickupScore(h.par, recv);
      panel = `<div class="panel">
        ${
          noPointsLeft
            ? `<div class="pickup-hint"><div><strong>No Stableford points left on this hole.</strong><br><span class="small">You can pick up – it's scored as ${S.pickupScore(h.par, recv)} (net double bogey).</span></div><button type="button" data-pickup>Pick up</button></div>`
            : ''
        }
        <div class="panel-title">Shot ${n} <span class="muted">· ${where}</span></div>
        <div class="panel-sub">Which club?</div>
        ${clubGrid(null, usual, false)}
      </div>`;
    } else {
      panel = `<div class="panel">
        <div class="panel-title">${esc(play.club || 'Shot')} <span class="muted">· how did it go?</span></div>
        ${extrasGrid(play.club, play.extra)}
        <div class="panel-sub" style="margin:12px 0 0">Where did it finish? <span class="muted">(saves the shot)</span></div>
        ${resultGrid(play.club, null, from)}
        <button type="button" class="link small" data-cancel>‹ Change club</button>
      </div>`;
    }
    return `${list}${panel}
      <div class="hole-foot">
        ${shots.length && play.edit == null ? '<button type="button" class="link small" data-undo>↶ Undo last shot</button>' : '<span></span>'}
        ${shots.length ? (!holed && play.edit == null ? '<button type="button" class="link small" data-pickup>Pick up</button>' : '') : '<button type="button" class="link small" data-mode="quick">Just enter the score</button>'}
      </div>`;
  }

  // `usual`: clubs you normally hit from here, shown big above the full bag
  // (which stays in the same order every time so it's easy to find a club).
  function clubGrid(selected, usual, editing) {
    const top = usual.length
      ? `<div class="usual"><span class="xlbl">Usual from here</span><div class="usual-btns">${usual
          .map((c) => `<button type="button" data-club="${esc(c)}">${esc(c)}</button>`)
          .join('')}</div></div>`
      : '';
    return `${top}<div class="clubs">${bag()
      .map((c) => `<button type="button" class="${c === selected ? 'sel' : ''}" data-club="${esc(c)}">${esc(c)}</button>`)
      .join('')}<button type="button" class="unknown ${editing && !selected ? 'sel' : ''}" data-club="">Not sure</button></div>`;
  }

  function extrasGrid(club, v) {
    const row = (label, field, opts) => `<div class="xrow"><span class="xlbl">${label}</span><div class="xchips">${Object.entries(opts)
      .map(([k, l]) => `<button type="button" class="xchip ${v[field] === k ? 'sel' : ''} ${k === 'good' || k === 'S' ? 'ok' : ''}" data-x="${field}:${k}" aria-pressed="${v[field] === k}">${l}</button>`)
      .join('')}</div></div>`;
    const both = v.strike === 'good' && v.dir === 'S';
    const rows =
      club === 'Putter'
        ? row('Pace', 'pace', S.PUTT_PACE) + row('Line', 'dir', S.PUTT_LINE)
        : `<button type="button" class="xchip combo ${both ? 'sel' : ''}" data-x="combo:1" aria-pressed="${both}">✓ Good &amp; straight</button>` +
          row('Strike', 'strike', S.STRIKES) +
          row('Direction', 'dir', { L: '← Left', S: 'Straight', R: 'Right →' });
    return `<div class="extras">${rows}<div class="muted small">Optional – leave blank if you're not sure.</div></div>`;
  }

  function shotTags(s) {
    const t = [];
    if (s.club === 'Putter') {
      if (S.PUTT_PACE[s.pace]) t.push(S.PUTT_PACE[s.pace]);
      if (S.PUTT_LINE[s.dir]) t.push(S.PUTT_LINE[s.dir]);
    } else {
      if (S.STRIKES[s.strike]) t.push(s.strike === 'good' ? 'Good strike' : S.STRIKES[s.strike]);
      if (S.DIRS[s.dir]) t.push(S.DIRS[s.dir]);
    }
    return t.join(', ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  }

  // `from`: where the shot is played from. Putting from off the green is a
  // different question ("did it get on?") from putting on it ("did it drop?").
  function resultGrid(club, selected, from) {
    const putt = club === 'Putter';
    const onGreen = from === 'green';
    const keys = putt
      ? onGreen
        ? ['holed', 'green', 'fringe']
        : ['green', 'holed', 'fringe']
      : ['fairway', 'green', 'fringe', 'rough', 'bunker', 'recovery', 'holed', 'drop', 'sd'];
    const puttLabels = onGreen ? { holed: 'Holed', green: 'Missed', fringe: 'Off the green' } : { holed: 'Holed', green: 'On the green', fringe: 'Still off the green' };
    const label = (k) => (putt ? puttLabels[k] : S.RESULTS[k]);
    return `<div class="results">${keys
      .map((k) => `<button type="button" class="res-btn res-${k} ${k === selected ? 'sel' : ''}" data-result="${k}">${label(k)}${k === 'drop' || k === 'sd' ? '<small>+1 penalty stroke</small>' : ''}</button>`)
      .join('')}</div>`;
  }

  function quickPanel(h, last, pts, nextNo) {
    const stepper = (field, label) => `
      <div class="stepper big"><span class="lbl">${label}</span>
        <button type="button" data-field="${field}" data-delta="-1" aria-label="${label} minus">−</button>
        <output>${h[field] == null ? '–' : h[field]}</output>
        <button type="button" data-field="${field}" data-delta="1" aria-label="${label} plus">+</button>
      </div>`;
    const pens = S.penaltiesOf(h);
    return `
      <div class="quick">
        ${h.pickedUp ? '<div class="pickup-note">Picked up – scored as net double bogey (0 points). Change the strokes to undo.</div>' : ''}
        ${stepper('strokes', 'Strokes')}
        ${stepper('putts', 'Putts')}
        ${
          h.par >= 4
            ? `<div class="fw"><span class="lbl">Tee shot</span><button type="button" data-fw="hit" aria-pressed="${h.fairway === true}">Fairway ✓</button><button type="button" data-fw="miss" aria-pressed="${h.fairway === false}">Missed</button></div>`
            : ''
        }
        <div class="pen">
          <span class="lbl">Penalty shots${pens.length ? ` (${pens.length})` : ''} – each adds a stroke</span>
          ${pens.map((p, k) => `<button type="button" class="chip" data-unpen="${k}" aria-label="Remove ${S.PENALTY_TYPES[p.type]} penalty">${p.type === 'sd' ? 'Stroke &amp; dist.' : 'Drop'} ×</button>`).join('')}
          <div class="pen-add">
            <button type="button" data-pen="drop">+ Drop</button>
            <button type="button" data-pen="sd">+ Stroke &amp; distance</button>
          </div>
        </div>
      </div>
      ${h.strokes != null ? `<div class="center" style="margin-top:12px"><span class="pts-pill">${pts ?? 0} Stableford pt${pts === 1 ? '' : 's'}</span></div>` : ''}
      ${
        h.strokes != null
          ? last
            ? '<button type="button" class="primary big block" data-finish style="margin-top:14px">Finish round</button>'
            : `<button type="button" class="primary big block" data-next style="margin-top:14px">Done – hole ${nextNo} ›</button>`
          : ''
      }
      <div class="hole-foot">
        ${h.strokes != null ? '<button type="button" class="link small" data-clear>Clear hole</button>' : '<span></span>'}
        ${h.pickedUp ? '' : '<button type="button" class="link small" data-pickup>Pick up</button>'}
        <button type="button" class="link small" data-mode="shots">Track shots &amp; clubs</button>
      </div>`;
  }

  function showSaveStatus() {
    const el = document.getElementById('save-status');
    if (!el) return;
    if (!saveState.ok) {
      el.innerHTML = `<span class="err">⚠ Couldn't save on this phone (storage full or blocked). Don't close the app – try Save again.</span>`;
      return;
    }
    const local = saveState.at ? `✓ Saved on this phone at ${fmtTime(saveState.at)}` : '✓ Every tap is saved automatically';
    el.innerHTML = `${local}${syncCfg ? ` · ${syncState.busy ? 'syncing…' : syncState.error ? '<span class="err">sync failed</span>' : 'synced'}` : ''}${wake.lock ? ' · screen stays on' : ''}`;
  }

  // ---------- round detail ----------
  function renderRound(id) {
    const r = findRound(id);
    if (!r) return go('rounds');
    const t = S.roundTotals(r);
    const diff = S.differential(r);
    const sf = S.stableford(r);
    const halves = r.holes.length === 18 ? [[0, 9, 'Out'], [9, 18, 'In']] : [[0, r.holes.length, 'Tot']];
    const row = (label, cell, total) =>
      `<tr><th>${label}</th>${halves
        .map(([a, b, l]) => r.holes.slice(a, b).map((h, j) => cell(h, a + j)).join('') + `<th>${total ? total(r.holes.slice(a, b)) : l}</th>`)
        .join('')}${halves.length > 1 ? `<th>${total ? total(r.holes) : 'Tot'}</th>` : ''}</tr>`;
    const sumOf = (k) => (hs) => {
      const v = hs.filter((h) => h[k] != null);
      return v.length ? v.reduce((a, h) => a + h[k], 0) : '';
    };
    const anyShots = r.holes.some((h) => S.shotsOf(h).length);

    view.innerHTML = `
      <div class="section-head"><h2>${esc(r.courseName)}</h2>${r.finished ? '' : '<span class="badge">In progress</span>'}</div>
      <p class="muted" style="margin-top:-8px">${fmtDate(r.date)}</p>
      ${unfinishedWarning(r, -1)}
      <div class="tiles">
        <div class="tile"><div class="v">${t.strokes || '–'} <span class="topar ${toParClass(t.toPar)}" style="font-size:1rem">${t.holesPlayed ? S.formatToPar(t.toPar) : ''}</span></div><div class="k">Score (${t.holesPlayed}/${r.holes.length} holes)</div></div>
        <div class="tile"><div class="v">${t.holesPlayed ? ptsText(sf) : '–'}</div><div class="k">Stableford · ${sf.hasHandicap ? `playing off ${r.playingHcp}` : 'no handicap'}${sf.approx ? ' (estimate – add stroke indexes to the course)' : ''}</div></div>
        <div class="tile"><div class="v">${t.putts ?? '–'}</div><div class="k">Putts</div></div>
        <div class="tile"><div class="v">${t.fairwayChances ? `${t.fairwaysHit}/${t.fairwayChances}` : '–'}</div><div class="k">Fairways hit</div></div>
        <div class="tile"><div class="v">${t.girChances ? `${t.gir}/${t.girChances}` : '–'}</div><div class="k">Greens in regulation</div></div>
        <div class="tile"><div class="v">${t.penalties}</div><div class="k">Penalty strokes${t.penalties ? ` · ${t.penaltiesDrop} drop, ${t.penaltiesSD} S&amp;D` : ''}</div></div>
        <div class="tile"><div class="v">${diff ?? '–'}</div><div class="k">Score differential</div></div>
      </div>
      <div class="actions" style="margin:0 0 12px">
        <a class="btn primary" href="#play/${r.id}/${r.finished ? 1 : firstOpenHole(r)}">${r.finished ? 'Edit scores' : 'Continue round'}</a>
      </div>
      <div class="card table-wrap">
        <table class="scorecard">
          ${row('Hole', (h, i) => `<th>${holeNo(r, i)}</th>`)}
          ${row('Par', (h) => `<td>${h.par}</td>`, sumOf('par'))}
          ${row(
            'Score',
            (h) =>
              S.shotsOf(h).length && !S.isHoled(h)
                ? `<td class="live" title="Not finished – no shot marked Holed">${h.strokes}?</td>`
                : `<td class="${h.strokes != null ? S.scoreName(h.strokes, h.par) : ''}" ${h.pickedUp ? 'title="Picked up"' : ''}>${h.strokes ?? ''}${h.pickedUp ? '<sup>PU</sup>' : ''}</td>`,
            (hs) => sumOf('strokes')(hs.filter((h) => !S.shotsOf(h).length || S.isHoled(h)))
          )}
          ${row('Putts', (h) => `<td>${h.putts ?? ''}</td>`, sumOf('putts'))}
          ${row('FW', (h) => `<td>${h.par < 4 ? '' : h.fairway === true ? '✓' : h.fairway === false ? '✗' : ''}</td>`, () => '')}
          ${row('GIR', (h) => `<td>${h.putts != null && h.strokes != null ? (S.isGir(h) ? '●' : '○') : ''}</td>`, () => '')}
          ${row('Pen', (h) => `<td>${S.penaltiesOf(h).map((p) => (p.type === 'sd' ? 'S' : 'D')).join(' ')}</td>`, (hs) => hs.reduce((a, h) => a + S.penaltiesOf(h).length, 0) || '')}
          ${sf.recv.some((x) => x) ? row('Shots rec.', (h, k) => `<td class="muted">${sf.recv[k] ? '•'.repeat(sf.recv[k]) : ''}</td>`, () => '') : ''}
          ${row('Pts', (h, k) => `<td class="pts">${sf.perHole[k] ?? ''}</td>`, (hs) => {
            const vals = hs.map((h) => sf.perHole[r.holes.indexOf(h)]).filter((x) => x != null);
            return vals.length ? vals.reduce((a, b) => a + b, 0) : '';
          })}
        </table>
        <p class="muted small" style="margin:8px 0 0">Pen: D = drop, S = stroke &amp; distance. Penalty strokes are included in the score. PU = picked up (scored as net double bogey). Pts = Stableford points${sf.approx ? '; the round total also includes an estimate for handicap strokes not yet placed on holes' : ''}.</p>
      </div>
      ${
        anyShots
          ? `<details class="card shots-detail"><summary>Shot by shot</summary>${r.holes
              .map((h, i) => {
                const shots = S.shotsOf(h);
                if (!shots.length) return '';
                const nums = S.strokeNumbers(shots);
                return `<div class="shot-line"><strong>${holeNo(r, i)}</strong> <span class="muted">par ${h.par} · ${h.strokes}</span><div>${shots
                  .map((s, k) => S.isPickup(s) ? `<span class="pill">Picked up</span>` : `<span class="pill">${nums[k]}. ${esc(s.club || '?')} → ${resultLabel(s.result)}${shotTags(s) ? ` <span class="muted">(${shotTags(s).toLowerCase()})</span>` : ''}</span>`)
                  .join(' ')}</div></div>`;
              })
              .join('')}</details>`
          : ''
      }
      ${nineOffer(r)}
      <form class="card" id="meta-form">
        <div class="row">
          <label class="field">Course name<input name="courseName" value="${esc(r.courseName)}" required></label>
          <label class="field">Date<input type="date" name="date" value="${r.date}" required></label>
          <label class="field">Handicap index<input type="number" step="0.1" name="hcpIndex" inputmode="decimal" value="${r.hcpIndex ?? ''}" placeholder="none"></label>
          <label class="field">Course rating<input type="number" step="0.1" name="rating" value="${r.rating ?? ''}" placeholder="${sumPar(r.holes)}"></label>
          <label class="field">Slope<input type="number" name="slope" min="55" max="155" value="${r.slope ?? ''}" placeholder="113"></label>
        </div>
        <label class="field" style="margin-top:12px">Notes<input name="notes" value="${esc(r.notes)}" placeholder="Weather, partners, what to work on…"></label>
        <div class="actions">
          <button class="primary" type="submit">Save details</button>
          <button type="button" class="danger" id="del-round">Delete round</button>
        </div>
      </form>`;

    view.querySelectorAll('[data-nine]').forEach((b) =>
      b.addEventListener('click', () => {
        const cur = findRound(id);
        const part = b.dataset.nine;
        const label = part === 'back' ? 'back 9 (holes 10–18)' : 'front 9 (holes 1–9)';
        const other = part === 'back' ? 'front' : 'back';
        if (!cur || !confirm(`Make this a 9-hole round on the ${label}? Holes on the ${other} 9 are removed.`)) return;
        const next = S.roundToNine(cur, part);
        if (!next) return;
        Object.assign(cur, next);
        touch(cur);
        save();
        renderRound(id);
      })
    );

    view.querySelector('#meta-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const cur = findRound(id);
      if (!cur) return alert('This round was deleted on another device.');
      cur.courseName = String(f.get('courseName')).trim() || cur.courseName;
      cur.date = f.get('date') || cur.date;
      cur.rating = parseNum(f.get('rating'));
      cur.slope = parseNum(f.get('slope'));
      cur.hcpIndex = parseNum(f.get('hcpIndex'));
      cur.playingHcp = S.courseHandicap(cur.hcpIndex, cur);
      cur.notes = String(f.get('notes'));
      touch(cur);
      save();
      renderRound(id);
    });
    view.querySelector('#del-round').addEventListener('click', () => {
      if (!confirm('Delete this round? This cannot be undone.')) return;
      data.rounds = data.rounds.filter((x) => x.id !== r.id);
      tombstone(r.id);
      save();
      go('rounds');
    });
  }

  // ---------- more ----------
  function renderMore() {
    view.innerHTML = `
      <h2>More</h2>
      <ul class="list">
        <li><a class="list-item" href="#courses"><div><strong>Courses</strong><div class="sub">${data.courses.length} saved</div></div><span class="chev">›</span></a></li>
        <li><a class="list-item" href="#bag"><div><strong>My bag</strong><div class="sub">${bag().length} clubs</div></div><span class="chev">›</span></a></li>
        <li><a class="list-item" href="#sync"><div><strong>Sync between devices</strong><div class="sub">${syncCfg ? 'On' : 'Off'}</div></div><span class="chev">›</span></a></li>
        <li><a class="list-item" href="#backup"><div><strong>Backup</strong><div class="sub">Export or import a file</div></div><span class="chev">›</span></a></li>
      </ul>
      <div class="card">
        <label class="toggle"><input type="checkbox" id="wake-pref" ${prefs.wake !== false ? 'checked' : ''} ${wakeSupported() ? '' : 'disabled'}>
          <span><strong>Keep screen on while scoring</strong><small>${wakeSupported() ? 'Stops your phone locking between shots. Uses a little more battery.' : "This browser doesn't support it."}</small></span></label>
      </div>
      <div class="card">
        <strong>Default scoring</strong>
        <div class="seg" style="margin-top:8px">
          <label><input type="radio" name="entry" value="shots" ${prefs.entry === 'shots' ? 'checked' : ''}><span>Shot by shot</span></label>
          <label><input type="radio" name="entry" value="quick" ${prefs.entry === 'quick' ? 'checked' : ''}><span>Quick score</span></label>
        </div>
      </div>`;
    view.querySelector('#wake-pref').addEventListener('change', (e) => {
      prefs.wake = e.target.checked;
      savePrefs();
    });
    view.querySelectorAll('input[name=entry]').forEach((el) =>
      el.addEventListener('change', () => {
        prefs.entry = el.value;
        savePrefs();
      })
    );
  }

  function renderBag() {
    const current = new Set(bag());
    view.innerHTML = `
      <div class="section-head"><h2>My bag</h2><a class="btn" href="#more">Done</a></div>
      <p class="muted">Tap the clubs you carry. They're the buttons you'll see when recording shots.</p>
      <div class="card"><div class="clubs bag-edit">${S.ALL_CLUBS.map((c) => `<button type="button" class="${current.has(c) ? 'sel' : ''}" data-c="${c}" aria-pressed="${current.has(c)}">${c}</button>`).join('')}</div>
        <p class="small ${current.size > 14 ? 'err' : 'muted'}" style="margin-bottom:0">${current.size} clubs${current.size > 14 ? ' – the rules allow 14' : ''}</p></div>`;
    view.querySelector('.bag-edit').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (current.has(b.dataset.c)) current.delete(b.dataset.c);
      else current.add(b.dataset.c);
      data.bag = { clubs: S.ALL_CLUBS.filter((c) => current.has(c)), updatedAt: Date.now() };
      save();
      renderBag();
    });
  }

  function renderBackup() {
    view.innerHTML = `
      <div class="section-head"><h2>Backup</h2><a class="btn" href="#more">Done</a></div>
      <div class="card">
        <p style="margin-top:0">Download all your rounds, courses and bag as a file, or load one back in. Importing adds to what's already here.</p>
        <div class="actions">
          <button class="primary" id="export-btn">Export file</button>
          <label class="btn">Import file<input type="file" id="import-input" accept="application/json" hidden></label>
        </div>
      </div>`;
    view.querySelector('#export-btn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `golf-tracker-${today()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    view.querySelector('#import-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const d = JSON.parse(await file.text());
        if (!Array.isArray(d.courses) || !Array.isArray(d.rounds)) throw new Error('Not a Golf Tracker export');
        if (!confirm(`Add ${d.rounds.length} rounds and ${d.courses.length} courses from this file? Matching records are replaced by the file's version.`)) return;
        const now = Date.now();
        const incoming = G.normalize({ courses: d.courses, rounds: d.rounds, bag: d.bag });
        incoming.courses.concat(incoming.rounds).forEach((x) => {
          x.updatedAt = now;
          if (x.holes && x.finished === undefined) x.finished = true;
        });
        if (incoming.bag) incoming.bag.updatedAt = now;
        data = G.mergeData(incoming, data, now);
        save();
        go('rounds');
      } catch (err) {
        alert('Import failed: ' + err.message);
      }
    });
  }

  // ---------- courses ----------
  function renderCourses() {
    const courses = data.courses.slice().sort((a, b) => a.name.localeCompare(b.name));
    view.innerHTML = `
      <div class="section-head"><h2>Courses</h2><a class="btn" href="#course/new">+ Add course</a></div>
      ${
        courses.length
          ? `<ul class="list">${courses
              .map((c) => {
                const played = data.rounds.filter((r) => r.courseId === c.id).length;
                return `<li><a class="list-item" href="#course/${c.id}">
                  <div><strong>${esc(c.name)}</strong><div class="sub">${c.holes.length} holes${c.rating ? ` · ${c.rating}/${c.slope ?? 113}` : ''} · ${played} round${played === 1 ? '' : 's'}</div></div>
                  <div class="score">${sumPar(c.holes)}<div class="sub">par</div></div>
                </a></li>`;
              })
              .join('')}</ul>`
          : `<div class="empty card"><p>Save the courses you play so par is filled in for you.</p></div>`
      }`;
  }

  function renderCourse(id) {
    const existing = id && id !== 'new' ? findCourse(id) : null;
    if (id && id !== 'new' && !existing) return go('courses');
    const c = existing || { name: '', holes: [4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5], rating: null, slope: null };
    const draft = c.holes.slice();
    const siDraft = draft.map((_, k) => (c.si && c.si[k]) ?? null);
    view.innerHTML = `
      <h2>${existing ? 'Edit course' : 'Add course'}</h2>
      <form class="card" id="course-form">
        <div class="row">
          <label class="field">Name<input name="name" value="${esc(c.name)}" required></label>
          <label class="field">Holes
            <select name="count"><option ${draft.length === 18 ? 'selected' : ''}>18</option><option ${draft.length === 9 ? 'selected' : ''}>9</option></select>
          </label>
          <label class="field">Course rating<input type="number" step="0.1" name="rating" value="${c.rating ?? ''}" placeholder="optional"></label>
          <label class="field">Slope<input type="number" name="slope" min="55" max="155" value="${c.slope ?? ''}" placeholder="113"></label>
        </div>
        <h3 class="h3">Par by hole <span class="muted" id="par-total"></span></h3>
        <p class="muted small" style="margin:-4px 0 8px">Stroke index (SI) is optional – it's on the scorecard and tells the app which holes you get handicap strokes on for Stableford.</p>
        <div class="par-grid" id="par-grid"></div>
        <p class="err small" id="si-msg" style="margin:6px 0 0"></p>
        <div class="actions">
          <button class="primary" type="submit">Save course</button>
          <a class="btn" href="#courses">Cancel</a>
          ${existing ? `<button type="button" class="danger" id="del-course">Delete course</button>` : ''}
        </div>
      </form>`;
    const grid = view.querySelector('#par-grid');
    const drawGrid = () => {
      grid.innerHTML = draft
        .map(
          (p, i) => `<div class="par-cell"><span>#${i + 1}</span><select data-i="${i}" aria-label="Par, hole ${i + 1}">${[3, 4, 5, 6].map((v) => `<option ${v === p ? 'selected' : ''}>${v}</option>`).join('')}</select>
            <span class="si-wrap"><span aria-hidden="true">SI</span><input type="number" inputmode="numeric" min="1" max="18" data-si="${i}" value="${siDraft[i] ?? ''}" placeholder="–" aria-label="Stroke index, hole ${i + 1}"></span></div>`
        )
        .join('');
      view.querySelector('#par-total').textContent = '· total ' + sumPar(draft);
    };
    drawGrid();
    grid.addEventListener('change', (e) => {
      if (e.target.dataset.si != null) {
        siDraft[Number(e.target.dataset.si)] = parseNum(e.target.value);
        return;
      }
      draft[Number(e.target.dataset.i)] = Number(e.target.value);
      drawGrid();
    });
    const form = view.querySelector('#course-form');
    form.count.addEventListener('change', (e) => {
      const n = Number(e.target.value);
      if (n < draft.length) (draft.length = n), (siDraft.length = n);
      else while (draft.length < n) draft.push([4, 4, 3, 4, 5, 4, 3, 4, 5][draft.length % 9]), siDraft.push(null);
      drawGrid();
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = new FormData(form);
      // read SIs straight from the inputs (a value typed just before Save may not have fired "change")
      grid.querySelectorAll('[data-si]').forEach((el) => (siDraft[Number(el.dataset.si)] = parseNum(el.value)));
      const given = siDraft.filter((x) => x != null);
      const dupes = given.filter((x, k) => given.indexOf(x) !== k);
      if (dupes.length) {
        view.querySelector('#si-msg').textContent = `Stroke index ${dupes[0]} is used on more than one hole.`;
        return;
      }
      let rec = existing && findCourse(existing.id);
      if (!rec) {
        rec = { id: existing ? existing.id : uid() };
        data.courses.push(rec);
      }
      const si = given.length ? siDraft.slice() : null;
      Object.assign(rec, { name: String(f.get('name')).trim(), holes: draft.slice(), si, rating: parseNum(f.get('rating')), slope: parseNum(f.get('slope')) });
      touch(rec);
      // Rounds already played here get the stroke indexes too, so their
      // Stableford points become exact.
      if (si)
        data.rounds.forEach((r) => {
          const off = r.holeOffset || 0;
          if (r.courseId !== rec.id || r.holes.length + off > si.length) return;
          let changedAny = false;
          r.holes.forEach((h, k) => {
            if (h.si == null && si[k + off] != null) (h.si = si[k + off]), (changedAny = true);
          });
          if (changedAny) touch(r);
        });
      save();
      go('courses');
    });
    const del = view.querySelector('#del-course');
    if (del)
      del.addEventListener('click', () => {
        if (!confirm('Delete this course? Rounds played there are kept.')) return;
        data.courses = data.courses.filter((x) => x.id !== existing.id);
        tombstone(existing.id);
        save();
        go('courses');
      });
  }

  // ---------- stats ----------
  function renderStats() {
    const st = S.overallStats(data.rounds);
    if (!st.rounds) {
      view.innerHTML = `<h2>Stats</h2><div class="empty card"><p>Stats appear once you record a round.</p></div>`;
      return;
    }
    const distRows = [['ace', 'Ace'], ['eagle', 'Eagle'], ['birdie', 'Birdie'], ['par', 'Par'], ['bogey', 'Bogey'], ['double+', 'Double+']];
    const maxD = Math.max(1, ...Object.values(st.distribution));
    view.innerHTML = `
      <h2>Stats</h2>
      <div class="tiles">
        <div class="tile"><div class="v">${st.handicap ?? '—'}</div><div class="k">Handicap index (est.)${st.handicap == null ? ' – needs 3 full rounds' : ''}</div></div>
        <div class="tile"><div class="v">${num(st.scoringAvg18)}</div><div class="k">Scoring avg (18 holes)</div></div>
        <div class="tile"><div class="v">${st.best18 ?? '—'}</div><div class="k">Best 18</div></div>
        <div class="tile"><div class="v">${num(st.puttsPerRound)}</div><div class="k">Putts / 18 holes</div></div>
        <div class="tile"><div class="v">${pct(st.fairwayPct)}</div><div class="k">Fairways hit</div></div>
        <div class="tile"><div class="v">${pct(st.girPct)}</div><div class="k">Greens in regulation</div></div>
        <div class="tile"><div class="v">${num(st.penaltiesPerRound)}</div><div class="k">Penalty strokes / round</div></div>
        ${sfTile()}
        <div class="tile"><div class="v">${st.rounds}</div><div class="k">Rounds · ${st.holes} holes</div></div>
      </div>
      <div class="card"><h3 class="h3 first">Recent 18-hole scores</h3>${trendChart()}</div>
      ${strikingCard()}
      ${clubsCard()}
      ${puttingCard()}
      <div class="card"><h3 class="h3 first">Score distribution</h3>
        <div class="bars">${distRows
          .map(([k, label]) => {
            const n = st.distribution[k];
            return `<div class="bar"><span>${label}</span><div class="track"><div class="fill" style="width:${(n / maxD) * 100}%"></div></div><span class="n">${n} · ${Math.round((n / st.holes) * 100)}%</span></div>`;
          })
          .join('')}</div>
      </div>
      <div class="card"><h3 class="h3 first">Penalties</h3>
        ${
          st.penaltiesDrop + st.penaltiesSD
            ? `<div class="bars">${[['Drop', st.penaltiesDrop], ['Stroke &amp; dist.', st.penaltiesSD]]
                .map(([label, n]) => `<div class="bar"><span>${label}</span><div class="track"><div class="fill" style="width:${(n / Math.max(st.penaltiesDrop, st.penaltiesSD)) * 100}%"></div></div><span class="n">${n}</span></div>`)
                .join('')}</div>`
            : `<p class="muted" style="margin:0">No penalty strokes recorded. Nice.</p>`
        }
      </div>
      <p class="muted small">Handicap is an estimate following World Handicap System averaging (best differentials of your last 20 complete rounds), with each hole capped at double bogey. Enter course rating and slope for accuracy.</p>`;
  }

  const pctOf = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '–');
  const barRow = (label, n, max, right) =>
    `<div class="bar"><span>${label}</span><div class="track"><div class="fill" style="width:${max ? (n / max) * 100 : 0}%"></div></div><span class="n">${right}</span></div>`;
  // Left / straight / right as one stacked bar.
  function dirBar(d, n) {
    if (!n) return '';
    return `<div class="dirbar" role="img" aria-label="Left ${pctOf(d.L, n)}, straight ${pctOf(d.S, n)}, right ${pctOf(d.R, n)}">${['L', 'S', 'R']
      .map((k) => (d[k] ? `<span class="d-${k}" style="flex-grow:${d[k]}">${pctOf(d[k], n)}</span>` : ''))
      .join('')}</div><div class="dirlegend"><span>◀ Left</span><span>Straight</span><span>Right ▶</span></div>`;
  }

  function strikingCard() {
    const st = S.strikeSummary(data.rounds);
    if (!st.n && !st.dirN)
      return `<div class="card"><h3 class="h3 first">Ball striking</h3><p class="muted" style="margin:0">When recording a shot, tap <strong>Strike</strong> (Good, Topped, Fat, Thin) and <strong>Direction</strong> to see how well you're really hitting it – not just where it ended up.</p></div>`;
    const max = Math.max(...Object.values(st.counts));
    const recent = st.perRound.slice(-10);
    return `<div class="card"><h3 class="h3 first">Ball striking</h3>
      ${st.n ? `<div class="bigstat"><b>${pctOf(st.counts.good, st.n)}</b> good strikes <span class="muted">(${st.counts.good} of ${st.n} full shots)</span></div>
      <div class="bars">${Object.entries(S.STRIKES).map(([k, l]) => barRow(l, st.counts[k], max, `${st.counts[k]} · ${pctOf(st.counts[k], st.n)}`)).join('')}</div>` : ''}
      ${st.dirN ? `<h4 class="h4">Direction <span class="muted">(${st.dirN} shots)</span></h4>${dirBar(st.dirs, st.dirN)}` : ''}
      ${st.n ? `<div class="luck">
        <div><b>${st.unlucky}</b><span>Hit it well, still ended in trouble</span></div>
        <div><b>${st.lucky}</b><span>Mishit, but got away with it</span></div>
      </div>` : ''}
      ${recent.length > 1 ? `<h4 class="h4">Good strikes by round</h4><div class="bars">${recent
        .map((r) => barRow(new Date(r.date + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), r.good, r.n, pctOf(r.good, r.n)))
        .join('')}</div>` : ''}
    </div>`;
  }

  function clubsCard() {
    const clubs = S.clubStats(data.rounds);
    if (!clubs.length)
      return `<div class="card"><h3 class="h3 first">Clubs</h3><p class="muted" style="margin:0">Record rounds shot by shot to see how each club performs.</p></div>`;
    return `<div class="card"><h3 class="h3 first">Clubs</h3>${clubs
      .map((c) => {
        const lines = [];
        if (c.struck) {
          const misses = ['topped', 'fat', 'thin'].filter((k) => c.strikes[k]).map((k) => `${c.strikes[k]} ${k}`);
          lines.push(`<div><span class="k">Strike</span><b>${pctOf(c.strikes.good, c.struck)}</b> good${misses.length ? ` · ${misses.join(' · ')}` : ''}</div>`);
        }
        if (c.teeShots) {
          lines.push(`<div><span class="k">Off the tee</span><b>${pctOf(c.teeFairways, c.teeShots)}</b> fairways${c.teeStruck ? ` · <b>${pctOf(c.teeGoodFairways, c.teeStruck)}</b> well-struck fairways` : ''}</div>`);
        }
        if (c.approach) lines.push(`<div><span class="k">Found green</span><b>${pctOf(c.toGreen, c.approach)}</b> <span class="muted">(${c.toGreen}/${c.approach})</span></div>`);
        if (c.penalties) lines.push(`<div><span class="k">Penalties</span>${c.penalties}</div>`);
        return `<div class="clubrow"><div class="cr-head"><strong>${esc(c.club)}</strong><span class="muted">${c.uses} shot${c.uses === 1 ? '' : 's'}</span></div>
          <div class="cr-lines">${lines.join('')}</div>${c.club !== 'Putter' ? dirBar(c.dirs, c.aimed) : ''}</div>`;
      })
      .join('')}
      <p class="muted small" style="margin:8px 0 0">Well-struck fairways: tee shots on par 4s and 5s that found the fairway <em>and</em> were marked as a good strike. Found green: shots from off the green that finished on it or in the hole.</p>
    </div>`;
  }

  function puttingCard() {
    const p = S.puttSummary(data.rounds);
    if (!p.n) return '';
    const max = Math.max(1, ...['short', 'good', 'long'].flatMap((k) => ['L', 'S', 'R'].map((l) => p.grid[k][l])));
    return `<div class="card"><h3 class="h3 first">Putting misses <span class="muted">(${p.n} missed putts)</span></h3>
      <table class="puttgrid">
        <tr><th></th><th>Left</th><th>On target</th><th>Right</th></tr>
        ${['long', 'good', 'short']
          .map((k) => `<tr><th>${S.PUTT_PACE[k]}</th>${['L', 'S', 'R'].map((l) => `<td style="--heat:${p.grid[k][l] / max}">${p.grid[k][l] || ''}</td>`).join('')}</tr>`)
          .join('')}
      </table>
      <p class="small" style="margin:10px 0 0">${p.paceN ? `Pace: <b>${pctOf(p.pace.short, p.paceN)}</b> short · <b>${pctOf(p.pace.good, p.paceN)}</b> good · <b>${pctOf(p.pace.long, p.paceN)}</b> long` : ''}${p.paceN && p.lineN ? '<br>' : ''}${p.lineN ? `Line: <b>${pctOf(p.line.L, p.lineN)}</b> left · <b>${pctOf(p.line.S, p.lineN)}</b> on target · <b>${pctOf(p.line.R, p.lineN)}</b> right` : ''}</p>
      <p class="muted small" style="margin:6px 0 0">The grid counts misses where both pace and line were recorded.</p>
    </div>`;
  }

  // Best and average Stableford over complete 18-hole rounds.
  function sfTile() {
    const full = data.rounds.filter((r) => r.holes.length === 18 && S.roundTotals(r).holesPlayed === 18).map((r) => S.stableford(r).total);
    if (!full.length) return '';
    const avg = full.reduce((a, b) => a + b, 0) / full.length;
    return `<div class="tile"><div class="v">${Math.max(...full)}</div><div class="k">Best Stableford · avg ${avg.toFixed(1)}</div></div>`;
  }

  function trendChart() {
    const pts = data.rounds
      .filter((r) => r.holes.length === 18 && S.roundTotals(r).holesPlayed === 18)
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .slice(-20)
      .map((r) => ({ date: r.date, score: S.roundTotals(r).strokes }));
    if (pts.length < 2) return `<p class="muted" style="margin:0">Record at least two complete 18-hole rounds to see a trend.</p>`;
    const W = 600, H = 160, pad = 28;
    const lo = Math.min(...pts.map((p) => p.score)) - 2;
    const hi = Math.max(...pts.map((p) => p.score)) + 2;
    const x = (i) => pad + (i * (W - pad * 2)) / (pts.length - 1);
    const y = (s) => H - pad + 8 - ((s - lo) / (hi - lo)) * (H - pad * 2);
    return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score trend">
      <line x1="${pad}" x2="${W - pad}" y1="${y(lo)}" y2="${y(lo)}"/>
      <text x="2" y="${y(hi) + 4}">${hi}</text><text x="2" y="${y(lo) + 4}">${lo}</text>
      <polyline points="${pts.map((p, i) => `${x(i)},${y(p.score)}`).join(' ')}"/>
      ${pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.score)}" r="4"><title>${fmtDate(p.date)}: ${p.score}</title></circle>`).join('')}
    </svg>`;
  }

  // ---------- sync ----------
  function loadSyncCfg() {
    try {
      return JSON.parse(localStorage.getItem(SYNC_KEY)) || null;
    } catch (e) {
      return null;
    }
  }
  function saveSyncCfg(cfg) {
    try {
      if (cfg) localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
      else localStorage.removeItem(SYNC_KEY);
    } catch (e) {
      /* sync settings just won't persist */
    }
  }
  let syncCfg = loadSyncCfg(); // { token, gistId, lastSync }
  const syncState = { busy: false, again: false, error: null, timer: null };

  function timeAgo(t) {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return new Date(t).toLocaleDateString();
  }
  function setSyncStatus() {
    const dot = document.getElementById('sync-dot');
    let text = 'Sync off';
    let cls = 'off';
    if (syncCfg) {
      if (syncState.busy) (text = 'Syncing…'), (cls = 'busy');
      else if (syncState.error) (text = 'Sync error'), (cls = 'err');
      else if (!navigator.onLine) (text = 'Offline'), (cls = 'off');
      else (text = 'Synced' + (syncCfg.lastSync ? ' ' + timeAgo(syncCfg.lastSync) : '')), (cls = 'ok');
    }
    dot.className = 'sync-dot ' + cls;
    dot.querySelector('span').textContent = text;
    const box = document.getElementById('sync-status');
    if (box) box.textContent = syncState.error ? 'Last attempt failed: ' + syncState.error : text;
    showSaveStatus();
  }

  function scheduleSync(delay) {
    if (!syncCfg) return;
    clearTimeout(syncState.timer);
    syncState.timer = setTimeout(runSync, delay);
  }

  async function runSync() {
    if (!syncCfg || !navigator.onLine) return setSyncStatus();
    if (syncState.busy) {
      syncState.again = true;
      return;
    }
    syncState.busy = true;
    setSyncStatus();
    try {
      const client = new G.GistClient(syncCfg.token);
      const remote = await client.pull(syncCfg.gistId);
      const before = G.fingerprint(data);
      const merged = G.mergeData(data, remote);
      if (G.fingerprint(merged) !== G.fingerprint(remote)) await client.push(syncCfg.gistId, merged);
      // Edits made while we were on the network are picked up by a follow-up sync.
      if (G.fingerprint(data) !== before) syncState.again = true;
      else if (G.fingerprint(merged) !== before) {
        data = merged;
        writeLocal();
        rerender();
      }
      syncCfg.lastSync = Date.now();
      saveSyncCfg(syncCfg);
      syncState.error = null;
    } catch (e) {
      syncState.error = e.message || String(e);
    } finally {
      syncState.busy = false;
      setSyncStatus();
      if (syncState.again) {
        syncState.again = false;
        scheduleSync(500);
      }
    }
  }

  async function connectSync(token) {
    const client = new G.GistClient(token);
    let gistId = await client.find();
    if (!gistId) gistId = await client.create(data);
    syncCfg = { token, gistId, lastSync: null };
    saveSyncCfg(syncCfg);
    syncState.error = null;
    await runSync();
  }

  function renderSync() {
    if (syncCfg) {
      view.innerHTML = `
        <div class="section-head"><h2>Sync</h2><a class="btn" href="#more">Done</a></div>
        <div class="card">
          <p style="margin-top:0"><strong>Connected.</strong> Rounds, courses and your bag sync automatically to a private GitHub Gist whenever you make a change, open the app, or come back to it.</p>
          <p class="muted" id="sync-status"></p>
          <div class="actions">
            <button class="primary" id="sync-now">Sync now</button>
            <a class="btn" href="https://gist.github.com/${esc(syncCfg.gistId)}" target="_blank" rel="noopener">View gist</a>
            <button class="danger" id="sync-off">Disconnect this device</button>
          </div>
        </div>
        <p class="muted small">To add another device, open the tracker there, go to More → Sync, and paste the same token (or a new one with gist access). It will find this data automatically.</p>`;
      setSyncStatus();
      view.querySelector('#sync-now').addEventListener('click', runSync);
      view.querySelector('#sync-off').addEventListener('click', () => {
        if (!confirm('Stop syncing on this device? Your data stays here and on GitHub.')) return;
        syncCfg = null;
        saveSyncCfg(null);
        syncState.error = null;
        setSyncStatus();
        renderSync();
      });
      return;
    }
    view.innerHTML = `
      <div class="section-head"><h2>Sync between devices</h2><a class="btn" href="#more">Back</a></div>
      <div class="card">
        <p style="margin-top:0">Your data is kept in a <strong>private GitHub Gist</strong> in your own GitHub account, and every device you connect stays in step. Edits made on different devices are merged rather than overwritten.</p>
        <ol style="padding-left:1.2rem">
          <li><a href="https://github.com/settings/tokens/new?scopes=gist&amp;description=Golf%20Tracker" target="_blank" rel="noopener">Create a GitHub token</a> with only the <strong>gist</strong> scope (the link pre-selects it). Choose an expiry you're happy with.</li>
          <li>Paste it below and connect. Do the same on each device. Using the same token is fine.</li>
        </ol>
        <form id="sync-form" class="row">
          <label class="field" style="flex:1;min-width:220px">GitHub token
            <input name="token" type="password" autocomplete="off" required placeholder="ghp_…" style="width:100%">
          </label>
          <button class="primary" type="submit">Connect</button>
        </form>
        <p class="muted" id="sync-msg" style="margin-bottom:0"></p>
      </div>
      <p class="muted small">The token is stored only in this browser and is sent only to GitHub. It can read and write your gists, nothing else. You can revoke it any time in GitHub settings.</p>`;
    view.querySelector('#sync-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = view.querySelector('#sync-msg');
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      msg.textContent = 'Connecting…';
      try {
        await connectSync(String(new FormData(e.target).get('token')).trim());
        if (syncState.error) throw new Error(syncState.error);
        renderSync();
      } catch (err) {
        syncCfg = null;
        saveSyncCfg(null);
        msg.textContent = 'Could not connect: ' + err.message;
        btn.disabled = false;
        setSyncStatus();
      }
    });
  }

  window.addEventListener('online', () => scheduleSync(0));
  window.addEventListener('offline', setSyncStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(0);
    // the phone drops the wake lock when the app is backgrounded
    updateWakeLock();
  });
  // Another tab/window of the app saved: merge its data in so neither copy
  // overwrites the other's changes.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY || !e.newValue) return;
    try {
      data = G.mergeData(data, JSON.parse(e.newValue));
      rerender();
    } catch (err) {
      /* ignore unreadable data */
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') scheduleSync(0);
    else setSyncStatus();
  }, 60000);

  route();
  setSyncStatus();
  scheduleSync(0);
})();
