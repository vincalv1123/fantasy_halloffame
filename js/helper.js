// Search helper: every question the stat search understands, one line per kind of answer.
// Names never appear in the list; each blank becomes a picker (managers, seasons, weeks…) when a line is opened.

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const POSITIONS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const ROUNDS = ['1st', '2nd', '3rd', '4th', '5th', '6th'];

// Slots: {team} {team2} {team?} {player} {year} {year?} (blank = all seasons) {year?latest} {year?current}
// {week} {num} {pos?} {pos?player} (blank = "player") {round?} {scope}. Anything else in braces is a choice:
// options split by |, each "label" or "label=text sent".
function groups(o) {
  const place = o.place ? '|2nd place|3rd place' : '';
  const placeOdds = o.place ? '|finishing 2nd|finishing 3rd' : '';
  const toiletNow = o.liveToilet ? '|losing the toilet bowl' : '';
  const toiletPast = o.toilet ? '|losing the toilet bowl' : '';
  const toiletExt = o.toilet ? '|toilet bowl' : '';
  const g = [
    ['A team in one week', [
      ['{team} lineup week {week} {year?latest}'],
      ["{team}'s {highest scoring player|lowest scoring starter} week {week} {year?latest}"],
      ['{team} bench points week {week} {year?latest}'],
      ['{player} points for {team} week {week} {year?latest}']]],
    ['A team, one season or career', [
      ['{team}', 'career record, titles and Manager Score'],
      ['{team} {year}', 'record, finish, MVP and start/sit for that season'],
      ["{team}'s {highest|lowest} score {year?}"],
      ["{team}'s {highest scoring player|lowest scoring starter} {year?}"],
      ['{team} draft {year?latest}'],
      ['{team} trades {year?}'],
      ['{team} waiver pickups {year?latest}']]],
    ['Two teams', [['{team} vs {team2} {year?}', 'head-to-head record and every game']]],
    ['A player', [
      ['{player}', 'every team he played for in the league'],
      ['{player} points for {team} {year?}']]],
    ['A week', [['{highest|lowest} score week {week} {year?latest}', 'with every matchup that week']]],
    ['Rankings', [
      ['{best|worst} season by {manager score|wins|win %|points|points per game=ppg|points against|all-play|luck|start/sit|bench points|draft value} {year?} {team?}'],
      ['{best|worst} manager by {manager score=rating|titles|wins|win %|points|points per game=ppg|luck|clutch|start/sit|bench points}', 'career, every season'],
      ['{best|worst} {round?} {pos?} pick by {value|points|points per game} {year?} {team?}'],
      ['{best|worst} trade {year?} {team?}'],
      ['{best|worst} {pos?} pickup {year?} {team?}'],
      ['{best|worst} {pos?player} season by {points|points per game} {year?} {team?}', 'one player\'s season on one team'],
      ['{best|worst} {pos?player} ever by {points|points per game|value} {team?}', 'a player\'s whole run in the league'],
      ['{highest|lowest} scoring {pos?player} game {all games=|playoffs only=in the playoffs} {year?} {team?}'],
      ['{highest|lowest} score {any result=|in a win|in a loss} {all games=|playoffs only=in the playoffs} {year?} {team?}'],
      ['{biggest blowout|closest game} {all games=|playoffs only=in the playoffs} {year?} {team?}']]]
  ];
  if (o.live) g.push(['Odds right now', [
    [`{team}'s odds of {winning the title|reaching the final${placeOdds}|making the playoffs|getting a bye|getting the No. 1 seed=getting the top seed|finishing last${toiletNow}|going undefeated|going winless}`],
    ["{team}'s odds of winning this week"],
    ["{team}'s odds of beating {team2}"],
    ["{team}'s odds of scoring {num} this week"],
    ["{team}'s odds of having the top score this week"],
    ["{team}'s odds of breaking the single-week record"]]]);
  g.push(['Odds before a past week', [
    [`{team}'s odds of {winning the game=winning|winning the title|reaching the final${placeOdds}|making the playoffs|getting a bye|getting the No. 1 seed=getting the top seed|finishing last${toiletPast}|going undefeated|going winless} in week {week} {year?current}`, 'as they stood before that week\'s games'],
    ["{team}'s odds of scoring {num} in week {week} {year?current}"]]]);
  g.push(['Lowest and highest odds', [
    ["{team}'s {lowest|highest} probability {win|loss} {scope}"],
    [`{team}'s {lowest|highest} {championship|final|playoff|bye|No. 1 seed=top seed|last place${place}${toiletExt}} odds {scope}`, 'across every week of the season']]]);
  return g;
}

function tokens(t) {
  const out = []; let last = 0; const re = /\{([^}]*)\}/g; let m;
  while ((m = re.exec(t))) { if (m.index > last) out.push({ text: t.slice(last, m.index) }); out.push(slotOf(m[1])); last = re.lastIndex; }
  if (last < t.length) out.push({ text: t.slice(last) });
  return out;
}
function slotOf(s) {
  const fixed = { team: 'team', team2: 'team', 'team?': 'team', player: 'player', year: 'year', 'year?': 'year', 'year?latest': 'year', 'year?current': 'year', week: 'week', num: 'points', 'pos?': 'position', 'pos?player': 'position', 'round?': 'round', scope: 'when' };
  if (fixed[s]) return { slot: s, label: fixed[s], optional: /\?/.test(s) && s !== 'pos?player' };
  return { choice: s.split('|').map(x => { const i = x.indexOf('='); return i < 0 ? { label: x, text: x } : { label: x.slice(0, i), text: x.slice(i + 1) }; }) };
}

function lineHtml(t, hint) {
  const parts = tokens(t).map(k => {
    if (k.text != null) return esc(k.text);
    if (k.choice) return `<span class="sh-choice">${k.choice.map(c => esc(c.label)).join(' / ')}</span>`;
    return `<span class="sh-slot${k.optional ? ' opt' : ''}">${esc(k.label)}</span>`;
  }).join('');
  return `<span class="sh-q">${parts}</span>${hint ? `<span class="sh-hint">${esc(hint)}</span>` : ''}`;
}

function controlHtml(k, i, M) {
  const sel = (opts, blank) => `<select data-i="${i}">${blank != null ? `<option value="">${esc(blank)}</option>` : ''}${opts.map(o => `<option value="${esc(o[1])}">${esc(o[0])}</option>`).join('')}</select>`;
  if (k.choice) return sel(k.choice.map(c => [c.label, c.text]));
  const teams = M.leaderboard.map(c => [M.nameOf(c.id), M.nameOf(c.id)]).sort((a, b) => a[0].localeCompare(b[0]));
  const years = M.seasons.map(s => [s.season, s.season]);
  switch (k.slot) {
    case 'team': return sel(teams);
    case 'team2': return sel(teams);
    case 'team?': return sel(teams, 'everyone');
    case 'player': return `<input data-i="${i}" type="text" placeholder="player name" autocomplete="off">`;
    case 'year': return sel(years);
    case 'year?': return sel(years, 'all seasons');
    case 'year?latest': return sel(years, 'latest');
    case 'year?current': return sel(years, 'this season');
    case 'week': return sel(Array.from({ length: 18 }, (_, n) => [String(n + 1), String(n + 1)]));
    case 'num': return `<input data-i="${i}" type="number" inputmode="decimal" value="150" min="0" max="400" style="width:80px">`;
    case 'pos?': return sel(POSITIONS.map(p => [p, p]), 'any position');
    case 'pos?player': return sel(POSITIONS.map(p => [p, p]), 'any position');
    case 'round?': return sel(ROUNDS.map(r => [r + ' round', r + ' round']), 'any round');
    case 'scope': return sel([['this year', 'this year']].concat(years.map(y => [y[0], y[0]])).concat([['ever', 'ever']]));
  }
  return '';
}

export function helperHtml(M, opts = {}) {
  const gs = groups(opts);
  let n = 0;
  return `<div class="answer sh">
    <h2 class="ans-title">Every search</h2>
    <p class="note" style="margin:0 0 12px">One line for each kind of answer. Tap a line, fill in the blanks, and ask. Gray blanks are optional.</p>
    <input class="sh-filter" type="search" placeholder="Filter, e.g. odds, draft, trade" aria-label="Filter searches">
    ${gs.map(([title, rows]) => `<div class="sh-group"><div class="eyebrow" style="margin:18px 0 6px">${esc(title)}</div>
      ${rows.map(([t, hint]) => `<div class="sh-row" data-t="${esc(t)}" data-n="${n++}" data-f="${esc((title + ' ' + t.replace(/[{}|=]/g, ' ') + ' ' + (hint || '')).toLowerCase())}">
        <button type="button" class="sh-line">${lineHtml(t, hint)}</button><div class="sh-form" hidden></div></div>`).join('')}</div>`).join('')}
  </div>`;
}

// Wires the helper in `root`: opening a line builds its pickers; Ask fills the search box and runs it.
export function bindHelper(root, M, ask) {
  const filter = root.querySelector('.sh-filter');
  if (filter) filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    root.querySelectorAll('.sh-row').forEach(r => { r.hidden = !!q && !q.split(/\s+/).every(w => r.dataset.f.indexOf(w) >= 0); });
    root.querySelectorAll('.sh-group').forEach(g => { g.hidden = !g.querySelector('.sh-row:not([hidden])'); });
  });
  root.querySelectorAll('.sh-row').forEach(row => {
    const form = row.querySelector('.sh-form');
    row.querySelector('.sh-line').addEventListener('click', () => {
      const open = !form.hidden;
      root.querySelectorAll('.sh-form').forEach(f => { f.hidden = true; f.innerHTML = ''; });
      root.querySelectorAll('.sh-row.on').forEach(r => r.classList.remove('on'));
      if (open) return;
      const ks = tokens(row.dataset.t);
      form.innerHTML = `<div class="sh-fill">${ks.map((k, i) => k.text != null ? `<span>${esc(k.text.trim())}</span>` : controlHtml(k, i, M)).join(' ')}</div>
        <button type="button" class="btn sm sh-ask">Ask</button>`;
      // The second team starts on a different manager than the first.
      const teamSels = ks.map((k, i) => (k.slot === 'team' || k.slot === 'team2' ? form.querySelector(`[data-i="${i}"]`) : null)).filter(Boolean);
      if (teamSels[1] && teamSels[1].options.length > 1) teamSels[1].selectedIndex = 1;
      form.hidden = false; row.classList.add('on');
      const go = () => {
        const words = ks.map((k, i) => {
          if (k.text != null) return k.text;
          const el = form.querySelector(`[data-i="${i}"]`); const v = el ? el.value.trim() : '';
          if (k.slot === 'pos?player' && !v) return 'player';
          return v;
        });
        const p = ks.findIndex(k => k.slot === 'player');
        if (p >= 0 && !form.querySelector(`[data-i="${p}"]`).value.trim()) { form.querySelector(`[data-i="${p}"]`).focus(); return; }
        ask(words.join(' ').replace(/\s+/g, ' ').replace(/\s+'s\b/g, "'s").trim());
      };
      form.querySelector('.sh-ask').addEventListener('click', go);
      form.querySelectorAll('input').forEach(inp => inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } }));
    });
  });
}
