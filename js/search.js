// Stat search: reads a plain-English question, works out which manager(s),
// season, week and player it is about, and answers from the league data.
// Rule-based, so it understands the question shapes listed in EXAMPLES and HELP.

import { parseRank, rankAnswer } from './rank.js?v=202701020100';
import { oddsAsOf } from './model.js?v=202701020100';

export const EXAMPLES = [
  'Best season ever by manager score',
  'Worst 1st round pick by points per game',
  'Most points in a loss',
  'Luckiest manager',
  'Biggest blowout in the playoffs',
  'Best QB pickup',
  'Best RB ever'
];

// Example questions built from a league's own managers and seasons.
export function examplesFor(M) {
  const S = M.seasons.find(s => !s.isCurrent) || M.seasons[0];
  if (!S || M.leaderboard.length < 2) return EXAMPLES;
  const a = M.leaderboard[0].id; const b = M.leaderboard[1].id;
  const an = M.nameOf(a); const bn = M.nameOf(b);
  const wk = n => Math.max(1, Math.min(n, S.scoredThrough));
  const rid = S.rids.find(r => S.ownerOf[r] === a);
  const mvp = rid != null && S.mvp[rid] ? M.playerName(S.mvp[rid].pid) : null;
  const cur = M.seasons.find(s => s.isCurrent && s.champion == null);
  return (cur ? [`${an}'s odds of winning the title`, `${bn}'s odds of scoring 150 this week`] : []).concat([
    `${an}'s highest scoring player week ${wk(3)} ${S.season}`,
    'Best season ever by manager score',
    'Worst 1st round pick by points per game',
    `Who scored the most in week 1 ${S.season}?`,
    `${bn} lineup week ${wk(5)} ${S.season}`,
    `${an} vs ${bn}`,
    `${an} ${S.season} season`
  ]).concat(mvp ? [`${mvp} points for ${an} ${S.season}`] : []);
}

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f2 = x => (Math.round((x || 0) * 100) / 100).toFixed(2);
const wl = (w, l, t) => w + '–' + l + (t ? '–' + t : '');
const STOP = new Set(['week', 'weeks', 'season', 'player', 'points', 'score', 'scored', 'highest', 'lowest', 'most', 'best', 'worst', 'game', 'games', 'team', 'with', 'from', 'what', 'which', 'when', 'where', 'lineup', 'bench', 'record', 'draft', 'trade', 'trades', 'against', 'versus', 'their', 'during', 'total', 'starter', 'starters', 'smith', 'brown', 'jones', 'williams', 'johnson', 'allen', 'moore', 'davis', 'taylor', 'thomas', 'jackson', 'harris', 'wilson', 'white', 'hill', 'young', 'walker', 'robinson', 'lewis', 'carter']);

// ---------- parsing ----------
function managerIndex(M) {
  const list = [];
  Object.values(M.managers).forEach(m => {
    const names = [m.name].concat(m.teamNames || []).filter(Boolean).map(n => n.toLowerCase());
    list.push({ id: m.id, names });
  });
  return list;
}

const playerIdxCache = new WeakMap();
function playerIndex(M) {
  if (playerIdxCache.has(M)) return playerIdxCache.get(M);
  const seen = new Set(); const pts = {};
  M.seasons.forEach(S => { Object.values(S.byWeek).forEach(week => Object.values(week).forEach(m => m.players.forEach(p => seen.add(p))));
    Object.keys(S.playerPts || {}).forEach(p => { pts[p] = (pts[p] || 0) + S.playerPts[p]; }); });
  const full = []; const lastCount = {};
  seen.forEach(pid => {
    const n = M.playerName(pid);
    if (!n || n === pid) return;
    const lower = n.toLowerCase().replace(/[^a-z0-9' .-]/g, '');
    const parts = lower.split(' ');
    const last = parts[parts.length - 1].replace(/\b(jr|sr|ii|iii|iv)\.?$/, '').trim() || parts[parts.length - 2] || '';
    full.push({ pid, lower, last, pts: pts[pid] || 0 });
    lastCount[last] = (lastCount[last] || 0) + 1;
  });
  const idx = { full, lastCount };
  playerIdxCache.set(M, idx);
  return idx;
}

export function parse(q, M) {
  const text = ' ' + q.toLowerCase().replace(/[’‘]/g, "'").replace(/[?!,]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const out = { text, managers: [], season: null, week: null, players: [] };
  const yr = text.match(/\b(20\d\d)\b/);
  if (yr) out.season = yr[1];
  const wk = text.match(/\b(?:week|wk|w)\s*#?\s*(\d{1,2})\b/);
  if (wk) out.week = Number(wk[1]);

  // Full player names win over manager matches (team names often borrow player names).
  const idx = playerIndex(M);
  const playerSpans = [];
  idx.full.forEach(p => { const i = text.indexOf(' ' + p.lower + ' '); if (i >= 0) playerSpans.push({ pid: p.pid, at: i + 1, len: p.lower.length }); });

  // Managers: exact names first, then a word that starts a manager's name ("sean", "dmanno").
  const taken = playerSpans.map(p => [p.at, p.at + p.len]);
  const hits = [];
  managerIndex(M).forEach(m => m.names.forEach(n => {
    const i = text.indexOf(n.replace(/'s$/, ''));
    if (n.length >= 3 && i >= 0) hits.push({ id: m.id, at: i, len: n.length });
  }));
  if (!hits.length || hits.length < 2) {
    text.split(' ').forEach((word, k, arr) => {
      const w = word.replace(/'s$/, '');
      if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) return;
      managerIndex(M).forEach(m => {
        if (m.names.some(n => n.indexOf(w) === 0)) hits.push({ id: m.id, at: text.indexOf(' ' + word + ' ') + 1, len: word.length, fuzzy: true });
      });
    });
  }
  hits.sort((a, b) => a.at - b.at || b.len - a.len).forEach(h => {
    if (out.managers.indexOf(h.id) < 0 && !taken.some(t => h.at >= t[0] && h.at < t[1])) { out.managers.push(h.id); taken.push([h.at, h.at + h.len]); }
  });

  // Players: full names, then unique last names not used by a manager match.
  const inTaken = i => taken.some(t => i >= t[0] && i < t[1]);
  playerSpans.forEach(p => out.players.push(p));
  if (!out.players.length) {
    // A last name alone; when several players share it, the one who scored the most in the league.
    const byLast = {};
    idx.full.forEach(p => { if (p.last.length < 4 || STOP.has(p.last)) return; if (!byLast[p.last] || p.pts > byLast[p.last].pts) byLast[p.last] = p; });
    Object.values(byLast).forEach(p => {
      const i = text.indexOf(' ' + p.last + ' ');
      if (i >= 0 && !inTaken(i + 1)) out.players.push({ pid: p.pid, at: i, len: p.last.length });
    });
  }
  out.players = out.players.sort((a, b) => b.len - a.len).map(p => p.pid).filter((p, i, a) => a.indexOf(p) === i).slice(0, 1);

  const t = text;
  out.intent =
    ODDS_WORDS.test(t) ? 'odds' :
    (out.managers.length >= 2 && /\b(vs|v|versus|against|h2h|head to head|head-to-head)\b/.test(t)) || (out.managers.length >= 2 && !out.week) ? 'h2h' :
    /\b(lowest|worst|fewest|least)\b/.test(t) && /\b(player|starter|scorer|guy)\b/.test(t) ? 'lowPlayer' :
    /\b(highest|top|best|most|leading|mvp)\b/.test(t) && /\b(player|scorer|guy|mvp|performer)\b/.test(t) ? 'topPlayer' :
    /\b(waivers?|pickups?|picked up|adds|free agents?|faab)\b/.test(t) ? 'waivers' :
    /\bbench\b/.test(t) ? 'bench' :
    /\b(lineup|starters|started|start|roster)\b/.test(t) ? 'lineup' :
    /\b(draft|drafted|picks|picked)\b/.test(t) ? 'draft' :
    /\btrades?\b|\btraded\b/.test(t) ? 'trades' :
    /\b(lowest|worst|fewest)\b/.test(t) ? 'lowScore' :
    /\b(highest|most|top|best)\b/.test(t) ? 'topScore' :
    out.players.length ? 'player' : 'summary';
  out.rank = parseRank(text);
  return out;
}

// ---------- odds questions ("vpcalv's odds of scoring 200 this week", "odds of winning the title") ----------
const ODDS_WORDS = /\b(odds|chance|chances|probability|likely|likelihood|percent|upsets?)\b/;
function oddsKind(t) {
  const num = t.match(/(?:scor\w*|put(?:ting)? up|hit\w*|get\w*|reach\w*|break\w*|over|above|at least|crack\w*)\s+(\d{2,3}(?:\.\d+)?)\b/) || t.match(/\b(\d{2,3}(?:\.\d+)?)\s*(?:points|pts|or more|\+)/);
  if (/\b(record|highest score ever|all[- ]time high|most ever)\b/.test(t)) return { kind: 'record' };
  if (num && !/\b20\d\d\b/.test(num[1])) return { kind: 'score', x: Number(num[1]) };
  if (/\b(undefeated|unbeaten|perfect season|perfect record)\b/.test(t)) return { kind: 'undefeated' };
  if (/\b(winless|0 wins|without a win|never win)\b/.test(t)) return { kind: 'winless' };
  if (/\b(most points|top score|high score|highest score|outscor\w*)\b/.test(t)) return { kind: 'topWeek' };
  if (/\b(3rd|third)\b/.test(t)) return { kind: 'third' };
  if (/\b(2nd|second|runner[- ]?up)\b/.test(t)) return { kind: 'second' };
  if (/\btoilet\b/.test(t)) return { kind: 'toilet' };
  if (/\b(last place|sacko|last|worst record)\b/.test(t)) return { kind: 'last' };
  if (/\b(1 seed|one seed|first seed|top seed|no\.? ?1 seed|number one seed)\b/.test(t)) return { kind: 'first' };
  if (/\bbye\b/.test(t)) return { kind: 'bye' };
  if (/\b(final|finals|championship game|title game)\b/.test(t)) return { kind: 'final' };
  if (/\b(title|championship|champion|win it all|ring|chip|natty|win the league)\b/.test(t)) return { kind: 'title' };
  if (/\bplayoffs?\b/.test(t)) return { kind: 'playoffs' };
  if (/\b(win|beat|beating|winning|lose|losing)\b/.test(t)) return { kind: 'win' };
  return { kind: 'title' };
}
const pctOf = x => { const p = x * 100; return p >= 99.5 && p < 100 ? '>99%' : p > 0 && p < 0.5 ? '<1%' : Math.round(p) + '%'; };
const erf = x => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); };
const phi = z => 0.5 * (1 + erf(z / Math.SQRT2));
// Team-level scoring (season average and swing), the same shape the title-odds sim uses.
function teamParams(S, upTo) {
  const last = upTo != null ? upTo : S.scoredThrough;
  const all = []; const by = {};
  S.rids.forEach(r => { by[r] = S.regWeeks.filter(w => w <= last && S.byWeek[w] && S.byWeek[w][r]).map(w => S.byWeek[w][r].points); all.push(...by[r]); });
  const mean = xs => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const sd = xs => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) * (x - m)))); };
  const lm = mean(all) || 110; const ls = sd(all) || 25; const out = {};
  S.rids.forEach(r => { const xs = by[r]; out[r] = { m: (xs.reduce((a, b) => a + b, 0) + lm * 3) / (xs.length + 3), s: Math.max(15, xs.length >= 3 ? sd(xs) : ls) }; });
  return out;
}
const beatChance = (T, a, b) => phi((T[a].m - T[b].m) / Math.sqrt(T[a].s * T[a].s + T[b].s * T[b].s));
function oddsAnswer(M, P, name, link) {
  const { kind, x } = oddsKind(P.text);
  const id = P.managers[0];
  // Lowest/highest across a season: lowest-probability win, highest championship odds…
  const ext = !P.week ? extremeOf(P.text) : null;
  const gameQ = /\b(win|wins|won|loss|losses|lost|upsets?)\b/.test(P.text) && !/\b(title|championship|champion|playoffs?|bye|seed|final|finals|2nd|3rd|second|third|last|sacko)\b/.test(P.text);
  if (ext && (SEASON_KINDS.indexOf(kind) >= 0 || gameQ) && kind !== 'score' && kind !== 'topWeek' && kind !== 'record') return extremesAnswer(M, P, name, link, gameQ ? 'win' : kind, ext);
  // A past week (or a past season): the odds as they stood before that week's games.
  const T0 = P.season ? M.seasons.find(s => s.season === P.season) : (M.seasons.find(s => s.isCurrent) || M.seasons[0]);
  if (P.season && !T0) return card(`No ${P.season} season in this league.`);
  if (P.week && T0 && P.week <= (T0.lastWeek || 17) && (P.week <= T0.scoredThrough || !T0.isCurrent)) {
    const r0 = id != null ? ridOf(T0, id) : null;
    if (id != null && r0 == null) return card(`${name(id)} wasn't in the league in ${T0.season}.`);
    return pastOdds(M, P, T0, P.week, kind, x, id, r0, name, link);
  }
  const S = M.seasons.find(s => s.isCurrent) || M.seasons[0];
  const rid = id != null ? ridOf(S, id) : null;
  if (id != null && rid == null) return card(`${name(id)} isn't in the league this season.`);
  const weekly = ['score', 'record', 'topWeek', 'win'].indexOf(kind) >= 0;
  const live = S.isCurrent && S.currentWeek && S.currentWeek <= S.lastWeek && S.currentWeek > S.scoredThrough ? S.currentWeek : null;
  const L = S.liveWP;
  const ownerLink = r => link(S.ownerOf[r]);
  const simNote = note(`${live && live >= S.playoffWeekStart ? 'Live' : 'Pregame'} player-level sim of Week ${live}: each starter's recent form, season average, matchup and Sleeper's projection, with finished players locked in during the playoffs.`);

  if (weekly || (kind === 'win' && P.managers.length >= 2)) {
    if (kind === 'win' && P.managers.length >= 2) {
      const r2 = ridOf(S, P.managers[1]);
      if (r2 == null) return card(`${name(P.managers[1])} isn't in the league this season.`);
      if (L && L.byRid[rid] && L.byRid[rid].opp === r2) return card(`${link(id)} has a ${pctOf(L.byRid[rid].win)} chance to beat ${link(P.managers[1])} this week.`, simNote);
      const p = beatChance(teamParams(S), rid, r2);
      return card(`${link(id)} would beat ${link(P.managers[1])} ${pctOf(p)} of the time.`, note(`They don't play each other this week, so this is a one-game estimate from each team's scoring this season (average and week-to-week swing).`));
    }
    if (!live) return card(S.champion != null ? `The ${S.season} season is over.` : 'No games are being played this week.', note('Weekly odds show up once a week has matchups.'));
    if (!L || L.week !== live) return card('Running the simulation…', '<p class="note" data-odds-pending style="margin:0">Loading this week\'s player stats. This takes a few seconds the first time.</p>');
    if (id == null && kind !== 'topWeek') return card('Name a team to get its odds.', note('For example: “' + esc(M.nameOf(S.ownerOf[S.rids[0]])) + "'s odds of scoring 150 this week”."));
    if (id != null && !L.byRid[rid]) return card(`${name(id)} doesn't have a matchup this week.`);
    if (kind === 'score') {
      const s = L.byRid[rid].samples; let n = 0; for (let i = 0; i < s.length; i++) if (s[i] >= x) n++;
      return card(`${link(id)} has a ${pctOf(n / s.length)} chance of scoring ${x} or more this week.`, note(`Typical finish: ${f2(L.byRid[rid].proj)}.`) + simNote);
    }
    if (kind === 'record') {
      // The site's own record: highest score in a real game (bye weeks don't count).
      const best = (M.records || []).find(r => r.label === 'Highest score');
      if (!best) return card('No record to break yet.');
      const s = L.byRid[rid].samples; let n = 0; for (let i = 0; i < s.length; i++) if (s[i] > best.value) n++;
      return card(`${link(id)} has a ${pctOf(n / s.length)} chance of breaking the single-game record this week.`,
        note(`The record is ${f2(best.value)} by ${esc(best.who)} (${best.season}, Week ${best.week}). Typical finish this week: ${f2(L.byRid[rid].proj)}.`) + simNote);
    }
    if (kind === 'topWeek') {
      const rids = Object.keys(L.byRid).map(Number); const cnt = {}; rids.forEach(r => { cnt[r] = 0; });
      const N = L.byRid[rids[0]].samples.length;
      for (let i = 0; i < N; i++) { let top = null; let tv = -1e9; rids.forEach(r => { const v = L.byRid[r].samples[i]; if (v > tv) { tv = v; top = r; } }); cnt[top]++; }
      if (id != null) return card(`${link(id)} has a ${pctOf(cnt[rid] / N)} chance of the week's top score.`, simNote);
      const order = rids.sort((a, b) => cnt[b] - cnt[a]).slice(0, 5);
      return card(`Most likely top score this week: ${ownerLink(order[0])} (${pctOf(cnt[order[0]] / N)}).`,
        `<div class="rows">${order.map(r => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${ownerLink(r)}</span><span class="num">${pctOf(cnt[r] / N)}</span></div>`).join('')}</div>` + simNote);
    }
    const w = L.byRid[rid];
    return card(`${link(id)} has a ${pctOf(w.win)} chance to beat ${ownerLink(w.opp)} this week.`, note(`Projected ${f2(w.proj)} to ${f2(L.byRid[w.opp].proj)}.`) + simNote);
  }

  // Regular season undefeated / winless
  if (kind === 'undefeated' || kind === 'winless') {
    if (id == null) return card('Name a team to get its odds.');
    const st = S.st[rid]; const lastReg = S.playoffWeekStart - 1;
    const bad = kind === 'undefeated' ? st.losses + st.ties : st.wins + st.ties;
    if (bad) return card(`${link(id)} can't go ${kind} anymore: ${wl(st.wins, st.losses, st.ties)} this season.`);
    if (S.scoredThrough >= lastReg) return card(`${link(id)} finished the regular season ${wl(st.wins, st.losses, st.ties)}${kind === 'undefeated' ? ', undefeated.' : ', winless.'}`);
    const T = teamParams(S); let p = 1; const games = [];
    for (let wk = S.scoredThrough + 1; wk <= lastReg; wk++) {
      const me = S.byWeek[wk] && S.byWeek[wk][rid]; if (!me || me.matchup_id == null) continue;
      const opp = Object.values(S.byWeek[wk]).find(m => m.matchup_id === me.matchup_id && m.roster_id !== rid); if (!opp) continue;
      let q = L && L.week === wk && L.byRid[rid] && L.byRid[rid].opp === opp.roster_id ? L.byRid[rid].win : beatChance(T, rid, opp.roster_id);
      if (kind === 'winless') q = 1 - q;
      p *= q; games.push({ wk, opp: opp.roster_id, q });
    }
    return card(`${link(id)} has a ${pctOf(p)} chance of finishing the regular season ${kind}.`,
      `<div class="rows">${games.map(g => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>Week ${g.wk} vs ${ownerLink(g.opp)}</span><span class="num">${pctOf(g.q)} to ${kind === 'undefeated' ? 'win' : 'lose'}</span></div>`).join('')}</div>` +
      note(`Each remaining game's chance multiplied together: the player-level sim for this week, each team's season scoring for later weeks. Currently ${wl(st.wins, st.losses, st.ties)}.`));
  }

  // Toilet bowl (redraft leagues whose losers bracket sends the loser on)
  if (kind === 'toilet') {
    if (!S.toiletMode) return card('This league has no toilet bowl.', note('Dynasty leagues and consolation brackets don\'t have one. Try “last place” for the worst record.'));
    if (S.toiletBowl && S.lastPlace != null) return card(`${ownerLink(S.lastPlace)} lost the ${S.season} toilet bowl.`);
  }
  // Season odds from the title-odds simulation
  const O = S.odds;
  if (!O || S.champion != null) return card(S.champion != null ? `${esc(M.nameOf(S.ownerOf[S.champion]))} won the ${S.season} title.` : 'No season odds right now.', note('Season odds run while a season is being played.'));
  const label = { title: 'winning the title', final: 'reaching the final', second: 'finishing 2nd', third: 'finishing 3rd', playoffs: 'making the playoffs', bye: 'getting a first-round bye', first: 'finishing as the No. 1 seed', last: 'finishing last in the standings', toilet: 'losing the toilet bowl' }[kind];
  const key = { first: 'first' }[kind] || kind;
  if ((kind === 'playoffs' || kind === 'bye' || kind === 'first' || kind === 'last') && O.bracketLive) {
    if (id == null) return card(`The regular season is over.`);
    const st = S.st[rid];
    const done = { playoffs: S.playoffRids.has(rid), bye: O.byeCount && st.rank <= O.byeCount, first: st.rank === 1, last: st.rank === S.rids.length }[kind];
    return card(`${link(id)} ${done ? 'did' : "didn't"} ${({ playoffs: 'make the playoffs', bye: 'get a bye', first: 'finish as the No. 1 seed', last: 'finish last' })[kind]}: ${wl(st.wins, st.losses, st.ties)}, ${ordinal(st.rank)} in the standings.`);
  }
  const v = r => (O.byRid[r] && O.byRid[r][key] != null ? O.byRid[r][key] : 0);
  const how = note(`${(O.remainingWeeks ? 'Every remaining regular-season game, then the playoffs, ' : 'The rest of the bracket ') + 'played out thousands of times; this week\'s games use the player-level sim when it has run.'}`);
  if (id != null) return card(`${link(id)} has a ${pctOf(v(rid))} chance of ${label}.`, how);
  const order = S.rids.slice().sort((a, b) => v(b) - v(a)).slice(0, 6);
  return card(`Most likely: ${ownerLink(order[0])} at ${pctOf(v(order[0]))} for ${label}.`,
    `<div class="rows">${order.map(r => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${ownerLink(r)}</span><span class="num">${pctOf(v(r))}</span></div>`).join('')}</div>` + how);
}

// Past weeks ("what were vpcalv's odds of winning the title in week 1"): the odds as they stood before that week's
// games, from that week's pregame player-level sim (the lineups actually started) and earlier results only.
function pastOdds(M, P, S, week, kind, x, id, rid, name, link) {
  const PW = S.pastWP && S.pastWP[week];
  if (!PW) return card('Running the simulation…', `<p class="note" data-past-pending="${S.season}:${week}" style="margin:0">Rebuilding ${S.season} Week ${week} as it looked before kickoff. This takes a few seconds.</p>`);
  const when = `${S.season} Week ${week}`;
  const ownerLink = r => link(S.ownerOf[r]);
  const simNote = note(PW.none ? `Before ${when}: each team's scoring up to then (player stats weren't available for this season).`
    : `Pregame player-level sim of ${when}: the lineups actually started, each player's stats from earlier weeks, the matchups and Sleeper's projections for that week.`);
  const game = r => S.games.find(g => g.week === week && (g.a === r || g.b === r));
  const result = r => { const g = game(r); if (!g) return ''; const me = g.a === r ? g.ap : g.bp; const th = g.a === r ? g.bp : g.ap;
    return ` He ${me > th ? 'won' : me < th ? 'lost' : 'tied'} ${f2(me)}–${f2(th)}${g.playoff ? ' in the playoffs' : ''}.`; };
  const T = teamParams(S, week - 1);
  if (id == null && ['title', 'final', 'second', 'third', 'playoffs', 'bye', 'first', 'last', 'toilet', 'topWeek'].indexOf(kind) < 0) return card('Name a team to get its odds.');

  if (kind === 'win' || kind === 'score' || kind === 'record' || kind === 'topWeek') {
    const mine = id != null ? PW.byRid[rid] : null;
    if (kind === 'win') {
      const opp2 = P.managers[1] != null ? ridOf(S, P.managers[1]) : null;
      const g = game(rid); const opp = g ? (g.a === rid ? g.b : g.a) : null;
      if (opp2 != null && opp2 !== opp) return card(`${link(id)} and ${link(P.managers[1])} didn't play in ${when}.`, note(`One-game estimate from their scoring before that week: ${pctOf(beatChance(T, rid, opp2))} for ${name(id)}.`));
      if (opp == null) return card(`${link(id)} didn't have a game in ${when}.`);
      const p = mine && mine.opp === opp ? mine.win : beatChance(T, rid, opp);
      return card(`Before ${when}, ${link(id)} had a ${pctOf(p)} chance to beat ${ownerLink(opp)}.`, note(result(rid).trim()) + simNote);
    }
    if (PW.none || (id != null && !mine)) return card(`No player-level sim for ${name(id)} in ${when}.`, note('That week has no lineup data to simulate.'));
    if (kind === 'score') {
      const s = mine.samples; let n = 0; for (let i = 0; i < s.length; i++) if (s[i] >= x) n++;
      const m = S.byWeek[week] && S.byWeek[week][rid];
      return card(`Before ${when}, ${link(id)} had a ${pctOf(n / s.length)} chance of scoring ${x} or more.`, note(`Projected ${f2(mine.proj)}; he scored ${f2(m ? m.points : 0)}.`) + simNote);
    }
    if (kind === 'record') {
      let best = null;
      M.seasons.forEach(T2 => T2.games.forEach(g => { if (T2.season > S.season || (T2.season === S.season && g.week >= week)) return;
        [[g.a, g.ap], [g.b, g.bp]].forEach(([r, p]) => { if (!best || p > best.p) best = { p, who: M.nameOf(T2.ownerOf[r]), season: T2.season, w: g.week }; }); }));
      if (!best) return card(`There was no record yet before ${when}.`);
      const s = mine.samples; let n = 0; for (let i = 0; i < s.length; i++) if (s[i] > best.p) n++;
      const m = S.byWeek[week] && S.byWeek[week][rid];
      return card(`Before ${when}, ${link(id)} had a ${pctOf(n / s.length)} chance of breaking the single-game record.`,
        note(`The record then was ${f2(best.p)} by ${esc(best.who)} (${best.season}, Week ${best.w}). He scored ${f2(m ? m.points : 0)}.`) + simNote);
    }
    const rids = Object.keys(PW.byRid).map(Number); const cnt = {}; rids.forEach(r => { cnt[r] = 0; });
    const N = PW.byRid[rids[0]].samples.length;
    for (let i = 0; i < N; i++) { let top = null; let tv = -1e9; rids.forEach(r => { const v = PW.byRid[r].samples[i]; if (v > tv) { tv = v; top = r; } }); cnt[top]++; }
    const actual = rids.slice().sort((a, b) => ((S.byWeek[week][b] || {}).points || 0) - ((S.byWeek[week][a] || {}).points || 0))[0];
    const act = note(`${esc(M.nameOf(S.ownerOf[actual]))} had the top score, ${f2(S.byWeek[week][actual].points)}.`);
    if (id != null) return card(`Before ${when}, ${link(id)} had a ${pctOf(cnt[rid] / N)} chance of the week's top score.`, act + simNote);
    const order = rids.sort((a, b) => cnt[b] - cnt[a]).slice(0, 5);
    return card(`Before ${when}, the favorite for the top score was ${ownerLink(order[0])} (${pctOf(cnt[order[0]] / N)}).`,
      `<div class="rows">${order.map(r => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${ownerLink(r)}</span><span class="num">${pctOf(cnt[r] / N)}</span></div>`).join('')}</div>` + act + simNote);
  }

  if (kind === 'undefeated' || kind === 'winless') {
    const lastReg = S.playoffWeekStart - 1;
    if (week > lastReg) return card(`${when} was after the regular season.`);
    let w0 = 0, l0 = 0, t0 = 0;
    S.games.filter(g => !g.playoff && g.week < week && (g.a === rid || g.b === rid)).forEach(g => { const me = g.a === rid ? g.ap : g.bp; const th = g.a === rid ? g.bp : g.ap; if (me > th) w0++; else if (me < th) l0++; else t0++; });
    const bad = kind === 'undefeated' ? l0 + t0 : w0 + t0;
    if (bad) return card(`${link(id)} couldn't go ${kind} anymore by ${when}: he was already ${wl(w0, l0, t0)}.`);
    let p = 1;
    for (let wk = week; wk <= lastReg; wk++) {
      const g = game.call(null, rid) && wk === week ? game(rid) : S.games.find(x => x.week === wk && !x.playoff && (x.a === rid || x.b === rid));
      if (!g) continue; const opp = g.a === rid ? g.b : g.a;
      let q = wk === week && PW.byRid[rid] && PW.byRid[rid].opp === opp ? PW.byRid[rid].win : beatChance(T, rid, opp);
      if (kind === 'winless') q = 1 - q; p *= q;
    }
    const st = S.st[rid];
    const fin = S.scoredThrough >= lastReg ? ` He finished the regular season ${wl(st.wins, st.losses, st.ties)}.` : '';
    return card(`Before ${when}, ${link(id)} (${wl(w0, l0, t0)}) had a ${pctOf(p)} chance of finishing the regular season ${kind}.`,
      note(`That week's pregame chance times each later game's chance from scoring up to then.${fin}`) + simNote);
  }

  // Season odds as of that week
  S.pastOdds = S.pastOdds || {};
  if (kind === 'toilet' && !S.toiletMode) return card(`${S.season} had no toilet bowl.`);
  const O = S.pastOdds[week] || (S.pastOdds[week] = oddsAsOf(S, week, PW.pairs));
  if (!O) return card('No season odds for that week.');
  const label = { title: 'winning the title', final: 'reaching the final', second: 'finishing 2nd', third: 'finishing 3rd', playoffs: 'making the playoffs', bye: 'getting a first-round bye', first: 'finishing as the No. 1 seed', last: 'finishing last in the standings', toilet: 'losing the toilet bowl' }[kind];
  const v = r => (O.byRid[r] && O.byRid[r][kind] != null ? O.byRid[r][kind] : 0);
  const what = r => { const st = S.st[r];
    if (kind === 'title' || kind === 'final' || kind === 'second') return S.champion == null ? '' : S.champion === r ? 'He won the title.' : S.runnerUp === r ? 'He finished 2nd.' : '';
    if (kind === 'toilet') return S.toiletBowl && S.lastPlace != null ? (S.lastPlace === r ? 'He lost the toilet bowl.' : '') : '';
    if (kind === 'playoffs' || kind === 'bye' || kind === 'first' || kind === 'last') return S.scoredThrough >= S.playoffWeekStart - 1 ? `He finished ${ordinal(st.rank)} in the standings (${wl(st.wins, st.losses, st.ties)}).` : '';
    return ''; };
  const how = note(`The season played out thousands of times from the standings before ${when}: that week's games from the pregame player-level sim, later weeks from each team's scoring up to then.`);
  if (id != null) return card(`Before ${when}, ${link(id)} had a ${pctOf(v(rid))} chance of ${label}.`, note(what(rid)) + how);
  const order = S.rids.slice().sort((a, b) => v(b) - v(a)).slice(0, 6);
  return card(`Before ${when}, the favorite for ${label} was ${ownerLink(order[0])} at ${pctOf(v(order[0]))}.`,
    `<div class="rows">${order.map(r => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${ownerLink(r)}</span><span class="num">${pctOf(v(r))}</span></div>`).join('')}</div>` + how);
}

// Extremes across a season ("vpcalv's lowest probability win", "vpcalv's lowest championship odds this year"):
// every week's pregame sim, then the lowest or highest. Seasons are worked through once, then kept.
const SEASON_KINDS = ['title', 'final', 'second', 'third', 'playoffs', 'bye', 'first', 'last', 'toilet'];
function extremeOf(t) {
  t = t.replace(/\b(most|least|more|less) likely\b/g, ' ');   // "who's most likely to…" asks for the favorite, not an extreme
  if (/\bupsets?\b/.test(t)) return 'min';   // an upset is the least likely win, whatever the adjective
  if (/\b(lowest|least|smallest|worst|fewest)\b/.test(t)) return 'min';
  if (/\b(highest|biggest|best|most|greatest|largest)\b/.test(t)) return 'max';
  if (/\bupsets?\b/.test(t)) return 'min';
  return null;
}
function extremesAnswer(M, P, name, link, kind, ext) {
  const id = P.managers[0];
  if (id == null) return card('Name a team.', note('For example: “' + esc(M.nameOf(M.leaderboard[0].id)) + "'s lowest probability win”."));
  const allTime = /\b(ever|all[- ]time|career|of all time)\b/.test(P.text);
  const seasons = (allTime ? M.seasons : [P.season ? M.seasons.find(s => s.season === P.season) : (M.seasons.find(s => s.isCurrent) || M.seasons[0])]).filter(Boolean).filter(S => ridOf(S, id) != null);
  if (!seasons.length) return card(`${name(id)} wasn't in the league${P.season ? ' in ' + P.season : ''}.`);
  const upTo = S => Math.min(S.scoredThrough, S.lastWeek || 17);
  // Weeks played, plus the week being played (its pregame odds) for the season-odds questions.
  const lastOf = S => Math.min(upTo(S) + (S.isCurrent && S.champion == null ? 1 : 0), S.lastWeek || 17);
  const missing = seasons.find(S => { for (let w = 1; w <= lastOf(S); w++) if (!(S.pastWP && S.pastWP[w])) return true; return false; });
  if (missing) return card('Running the simulation…', `<p class="note" data-season-pending="${seasons.map(S => S.season).join(',')}" style="margin:0">Working through every week's pregame odds. This takes a little while the first time.</p>`);
  const label = seasons.length > 1 ? 'all time' : seasons[0].season;

  const gameKind = /\b(loss|losses|lost|lose|losing)\b/.test(P.text) ? 'loss' : 'win';
  if (SEASON_KINDS.indexOf(kind) < 0) {
    const list = [];
    seasons.forEach(S => { const rid = ridOf(S, id);
      S.games.filter(g => (g.a === rid || g.b === rid) && g.week <= upTo(S)).forEach(g => {
        const me = g.a === rid ? g.ap : g.bp; const th = g.a === rid ? g.bp : g.ap; const opp = g.a === rid ? g.b : g.a;
        if ((gameKind === 'win') !== (me > th) || me === th) return;
        const PW = S.pastWP[g.week]; const x = PW && PW.byRid[rid];
        const p = x && x.opp === opp ? x.win : beatChance(teamParams(S, g.week - 1), rid, opp);
        list.push({ S, g, me, th, opp, p });
      }); });
    if (!list.length) return card(`${link(id)} had no ${gameKind === 'win' ? 'wins' : 'losses'} ${seasons.length > 1 ? 'yet' : 'in ' + label}.`);
    list.sort((a, b) => (ext === 'max' ? b.p - a.p : a.p - b.p));
    const top = list[0]; const what = gameKind === 'win' ? 'win' : 'loss';
    const head = `${link(id)}'s ${ext === 'max' ? 'highest' : 'lowest'}-probability ${what} (${label}): ${pctOf(top.p)} to win before ${top.S.season} Week ${top.g.week}, ${gameKind === 'win' ? 'beat' : 'lost to'} ${link(top.S.ownerOf[top.opp])} ${f2(top.me)}–${f2(top.th)}.`;
    return card(head, `<div class="rows">${list.slice(0, 6).map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${x.S.season} W${x.g.week}${x.g.playoff ? ' (playoffs)' : ''} · ${gameKind === 'win' ? 'beat' : 'lost to'} ${link(x.S.ownerOf[x.opp])} ${f2(x.me)}–${f2(x.th)}</span><span class="num">${pctOf(x.p)}</span></div>`).join('')}</div>`
      + note('Pregame win chance from that week\'s player-level sim (the lineups actually started, earlier stats, matchups and Sleeper\'s projection).'));
  }

  // Season odds before every week
  const names = { title: 'championship', final: 'odds of reaching the final', second: 'odds of finishing 2nd', third: 'odds of finishing 3rd', playoffs: 'playoff', bye: 'bye', first: 'No. 1 seed', last: 'last-place', toilet: 'toilet bowl' };
  const pts = [];
  seasons.forEach(S => { const rid = ridOf(S, id); S.pastOdds = S.pastOdds || {};
    for (let w = 1; w <= Math.min(upTo(S) + 1, S.lastWeek || 17); w++) {
      if (!S.pastWP[w] && w <= lastOf(S)) continue;
      const O = S.pastOdds[w] || (S.pastOdds[w] = oddsAsOf(S, w, S.pastWP[w] ? S.pastWP[w].pairs : null));
      if (!O || !O.byRid[rid] || O.byRid[rid][kind] == null) continue;
      if ((kind === 'playoffs' || kind === 'bye' || kind === 'first' || kind === 'last') && O.bracketLive) continue;
      pts.push({ S, w, v: O.byRid[rid][kind] });
    } });
  if (!pts.length) return card(`No ${names[kind]} odds to look at for ${name(id)} (${label}).`);
  const best = pts.slice().sort((a, b) => (ext === 'max' ? b.v - a.v : a.v - b.v))[0];
  const S = best.S; const rid = ridOf(S, id); const st = S.st[rid];
  const after = kind === 'toilet' ? (S.toiletBowl && S.lastPlace === rid ? 'He lost the toilet bowl.' : S.toiletBowl ? 'He stayed out of it.' : '')
    : kind === 'title' || kind === 'final' || kind === 'second' || kind === 'third'
    ? (S.champion == null ? (() => { const l = pts.filter(p => p.S === S).pop(); return l ? `Before this week (Week ${l.w}): ${pctOf(l.v)}.` : ''; })() : S.champion === rid ? 'He went on to win the title.' : S.runnerUp === rid ? 'He finished 2nd.' : '')
    : (S.scoredThrough >= S.playoffWeekStart - 1 ? `He finished ${ordinal(st.rank)} (${wl(st.wins, st.losses, st.ties)}).` : '');
  const ofSeason = pts.filter(p => p.S === S);
  return card(`${link(id)}'s ${ext === 'max' ? 'highest' : 'lowest'} ${names[kind]} odds (${label}): ${pctOf(best.v)} before ${S.season} Week ${best.w}.`,
    note(after) + `<div class="spark" role="img" aria-label="${names[kind]} odds before each week of ${S.season}">${ofSeason.map(p => `<span title="Week ${p.w}: ${pctOf(p.v)}" style="height:${Math.max(3, Math.round(p.v * 60))}px;${p === best ? 'background:var(--gold)' : ''}"></span>`).join('')}</div>`
    + note(`Bars: ${S.season} odds before each week, Week ${ofSeason[0].w} to ${ofSeason[ofSeason.length - 1].w}. Each is the season played out thousands of times from the standings then, with that week's games from the pregame player-level sim.`));
}

// ---------- answering ----------
const plink = (M, pid) => `<span class="plink" data-player="${esc(pid)}">${esc(M.playerName(pid))}</span>`;
const card = (title, body) => `<div class="answer"><h2 class="ans-title">${title}</h2>${body || ''}</div>`;
const note = t => `<p class="note" style="margin:0">${t}</p>`;

function seasonList(M, P) {
  if (P.season) { const S = M.seasons.find(s => s.season === P.season); return S ? [S] : []; }
  return M.seasons;
}
function ridOf(S, id) { return S.rids.find(r => S.ownerOf[r] === id); }
function played(S, w) { return w >= 1 && w <= S.scoredThrough && S.byWeek[w]; }
function gameFor(S, w, rid) { return S.games.find(g => g.week === w && (g.a === rid || g.b === rid)); }

function lineupTable(M, S, m) {
  const rows = m.starters.map((pid, i) => ({ slot: S.slots[i] || '', pid, pts: m.players_points[pid] || 0 }));
  const bench = m.players.filter(p => m.starters.indexOf(p) < 0).map(pid => ({ pid, pts: m.players_points[pid] || 0 })).sort((a, b) => b.pts - a.pts);
  const nameCell = pid => pid && pid !== '0' ? plink(M, pid) + ' <span class="note">' + esc(S.posOf(pid)) + '</span>' : '<span class="note">Empty</span>';
  return `<div class="scroll"><table class="table"><thead><tr><th>Starter</th><th>Slot</th><th>Pts</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td class="t">${nameCell(r.pid)}</td><td style="color:#8A9C9F">${esc(r.slot.replace('_', ' '))}</td><td>${f2(r.pts)}</td></tr>`).join('')}</tbody></table></div>
    ${bench.length ? `<div class="scroll"><table class="table"><thead><tr><th>Bench</th><th></th><th>Pts</th></tr></thead><tbody>
    ${bench.map(r => `<tr><td class="t" style="font-weight:400">${nameCell(r.pid)}</td><td></td><td style="color:#C9D3D2">${f2(r.pts)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
}

function weekLine(M, S, w, rid) {
  const m = S.byWeek[w][rid];
  const g = gameFor(S, w, rid);
  if (!g) return `Scored ${f2(m.points)} (no head-to-head game that week).`;
  const mine = g.a === rid ? g.ap : g.bp; const theirs = g.a === rid ? g.bp : g.ap; const opp = g.a === rid ? g.b : g.a;
  const res = mine > theirs ? 'beat' : mine < theirs ? 'lost to' : 'tied';
  return `Scored ${f2(mine)} and ${res} ${esc(M.nameOf(S.ownerOf[opp]))} (${f2(theirs)})${g.playoff ? ' in the playoffs' : ''}.`;
}

function needWeek(M, P, S) {
  if (!S) return card('That season isn\'t in the league history.', note('Seasons on record: ' + M.seasons.map(s => s.season).join(', ') + '.'));
  if (S.isCurrent && P.week > S.scoredThrough) return card(`Week ${P.week} of ${S.season} hasn't been played yet.`, note('Scores are final through Week ' + S.scoredThrough + '.'));
  if (!played(S, P.week)) return card(`There's no Week ${P.week} in ${S.season}.`);
  return null;
}

export function answer(M, P) {
  const name = id => esc(M.nameOf(id));
  const link = id => `<a href="${M.px}m-${encodeURIComponent(id)}">${name(id)}</a>`;
  const assumed = !P.season && P.week ? M.seasons.find(s => played(s, P.week)) : null;
  const S0 = P.season ? M.seasons.find(s => s.season === P.season) : assumed;
  const assumeNote = !P.season && P.week && S0 ? note(`No season given, so this is ${S0.season}. Add a year to pick another season.`) : '';

  if (P.intent === 'odds') return oddsAnswer(M, P, name, link);

  // Head to head
  if (P.intent === 'h2h' && P.managers.length >= 2) {
    const [a, b] = P.managers;
    const r = M.h2hRecord(a, b);
    if (!r.games) return card(`${name(a)} and ${name(b)} have never played each other.`);
    const games = r.list.filter(g => !P.season || g.season === P.season).sort((x, y) => Number(y.season) - Number(x.season) || y.week - x.week);
    return card(`${link(a)} is ${wl(r.w, r.l, r.t)} against ${link(b)}.`,
      note(`${r.games} games · average margin ${f2(r.margin)} pts${r.playoff ? ' · ' + r.playoff + ' in the playoffs' : ''}.`) +
      `<div class="scroll"><table class="table"><thead><tr><th>Game</th><th>${name(a)}</th><th>${name(b)}</th></tr></thead><tbody>
      ${games.map(g => `<tr><td class="t" style="font-weight:400">${g.season} · Week ${g.week}${g.playoff ? ' · playoffs' : ''}</td><td style="${g.mine > g.theirs ? 'color:#F1F4F3;font-weight:500' : 'color:#8A9C9F'}">${f2(g.mine)}</td><td style="${g.theirs > g.mine ? 'color:#F1F4F3;font-weight:500' : 'color:#8A9C9F'}">${f2(g.theirs)}</td></tr>`).join('')}</tbody></table></div>` +
      `<a class="btn" href="${M.px}vs-${encodeURIComponent(a)}~${encodeURIComponent(b)}">Full comparison →</a>`);
  }

  // Rankings across seasons ("best season ever by manager score", "worst 1st round pick by ppg")
  if (!P.week && P.rank) { const r = rankAnswer(M, P, P.rank); if (r) return r; }

  const id = P.managers[0];

  // Waiver and free-agent pickups
  if (id && P.intent === 'waivers') {
    const list = seasonList(M, P).filter(S => ridOf(S, id) != null);
    const S = list[0];
    if (!S) return card(`${name(id)} wasn't in the league${P.season ? ' in ' + P.season : ''}.`);
    const w = S.waivers[ridOf(S, id)];
    const adds = (w.list || []).slice().sort((a, b) => b.pts - a.pts);
    if (!adds.length) return card(`${name(id)} made no pickups in ${S.season}.`);
    return card(`${link(id)} made ${adds.length} pickups in ${S.season} for ${f2(w.pts)} pts above replacement${S.usesFaab ? ' and $' + w.faab + ' FAAB' : ''}.`,
      `<div class="scroll"><table class="table"><thead><tr><th>Player</th><th>Week</th>${S.usesFaab ? '<th>Bid</th>' : ''}<th>Starts</th><th>Pts</th><th>Over repl.</th></tr></thead><tbody>
      ${adds.slice(0, 25).map(a => `<tr><td class="t" style="font-weight:400">${plink(M, a.pid)} <span class="note">${esc(S.posOf(a.pid))}</span></td><td>${a.week}</td>${S.usesFaab ? `<td>${a.bid ? '$' + a.bid : 'FA'}</td>` : ''}<td>${a.starts}</td><td>${f2(a.raw != null ? a.raw : a.pts)}</td><td>${f2(a.pts)}</td></tr>`).join('')}</tbody></table></div>` +
      (adds.length > 25 ? note('Showing the 25 best of ' + adds.length + '.') : '') + (P.season ? '' : note('Showing ' + S.season + '. Add a year for another season.')));
  }

  // One manager, one week
  if (id && P.week) {
    const S = S0;
    const bad = needWeek(M, P, S); if (bad) return bad;
    const rid = ridOf(S, id);
    if (rid == null) return card(`${name(id)} wasn't in the league in ${S.season}.`);
    const m = S.byWeek[P.week][rid];
    if (!m) return card(`No lineup on record for ${name(id)} in Week ${P.week}.`);
    const all = m.players.map(pid => ({ pid, pts: m.players_points[pid] || 0, started: m.starters.indexOf(pid) >= 0 }));
    const starters = all.filter(p => p.started);
    if (P.intent === 'topPlayer' || P.intent === 'lowPlayer') {
      const pool = P.intent === 'lowPlayer' ? starters : all;
      const pick = pool.slice().sort((x, y) => P.intent === 'lowPlayer' ? x.pts - y.pts : y.pts - x.pts)[0];
      if (!pick) return card('No players on record that week.');
      const topStarter = starters.slice().sort((x, y) => y.pts - x.pts)[0];
      return card(`${link(id)}'s ${P.intent === 'lowPlayer' ? 'lowest-scoring starter' : 'highest-scoring player'} in Week ${P.week} of ${S.season} was ${plink(M, pick.pid)} with ${f2(pick.pts)} pts.`,
        note((pick.started ? 'He was in the starting lineup.' : `He was on the bench. Top starter: ${plink(M, topStarter.pid)} (${f2(topStarter.pts)}).`) + ' ' + weekLine(M, S, P.week, rid)) + assumeNote + lineupTable(M, S, m));
    }
    if (P.intent === 'bench') {
      const benchPts = all.filter(p => !p.started).reduce((s, p) => s + p.pts, 0);
      return card(`${link(id)} left ${f2(benchPts)} pts on the bench in Week ${P.week} of ${S.season}.`, note(weekLine(M, S, P.week, rid)) + assumeNote + lineupTable(M, S, m));
    }
    if (P.players.length) {
      const pid = P.players[0];
      const p = all.find(x => x.pid === pid);
      return card(p ? `${plink(M, pid)} scored ${f2(p.pts)} for ${link(id)} in Week ${P.week} of ${S.season}${p.started ? '' : ' (on the bench)'}.` : `${plink(M, pid)} wasn't on ${name(id)}'s roster in Week ${P.week} of ${S.season}.`, assumeNote + lineupTable(M, S, m));
    }
    return card(`${link(id)} in Week ${P.week} of ${S.season}`, note(weekLine(M, S, P.week, rid)) + assumeNote + lineupTable(M, S, m));
  }

  // A player, no week
  if (P.players.length) {
    const pid = P.players[0];
    const rows = [];
    seasonList(M, P).forEach(S => {
      S.rids.forEach(r => {
        if (id && S.ownerOf[r] !== id) return;
        let pts = 0; let starts = 0; let weeks = 0; let best = null;
        for (let w = 1; w <= S.scoredThrough; w++) {
          const m = S.byWeek[w] && S.byWeek[w][r];
          if (!m || m.players.indexOf(pid) < 0) continue;
          weeks++;
          const p = m.players_points[pid] || 0;
          if (m.starters.indexOf(pid) >= 0) { pts += p; starts++; }
          if (!best || p > best.p) best = { p, w };
        }
        if (weeks) rows.push({ S, r, pts, starts, weeks, best });
      });
    });
    const pn = plink(M, pid);
    const page = `<a class="btn" href="${M.px}p-${encodeURIComponent(pid)}" style="margin-top:12px">Open ${plink(M, pid)}’s player page →</a>`;
    if (!rows.length) return card(`${pn} never played for ${id ? name(id) : 'anyone in the league'}${P.season ? ' in ' + P.season : ''}.`, page);
    const total = rows.reduce((s, x) => s + x.pts, 0);
    return card(id ? `${pn} scored ${f2(total)} starter pts for ${link(id)}${P.season ? ' in ' + P.season : ''}.` : `${pn} in the league${P.season ? ', ' + P.season : ''}`,
      `<div class="scroll"><table class="table"><thead><tr><th>Season · team</th><th>Weeks</th><th>Starts</th><th>Starter pts</th><th>Best week</th></tr></thead><tbody>
      ${rows.map(x => `<tr><td class="t" style="font-weight:400">${x.S.season} · ${link(x.S.ownerOf[x.r])}</td><td>${x.weeks}</td><td>${x.starts}</td><td>${f2(x.pts)}</td><td>${f2(x.best.p)} <span class="note">W${x.best.w}</span></td></tr>`).join('')}</tbody></table></div>` + page);
  }

  // One manager, no week
  if (id) {
    const list = seasonList(M, P).filter(S => ridOf(S, id) != null);
    if (!list.length) return card(`${name(id)} wasn't in the league${P.season ? ' in ' + P.season : ''}.`);
    if (P.intent === 'topPlayer' || P.intent === 'lowPlayer' || P.intent === 'topScore' || P.intent === 'lowScore') {
      const perf = []; const team = [];
      list.forEach(S => { const r = ridOf(S, id); for (let w = 1; w <= S.scoredThrough; w++) { const m = S.byWeek[w] && S.byWeek[w][r]; if (!m) continue;
        if (w < S.playoffWeekStart || gameFor(S, w, r)) team.push({ S, w, pts: m.points });
        m.starters.forEach(pid => { if (pid && pid !== '0') perf.push({ S, w, pid, pts: m.players_points[pid] || 0 }); }); } });
      if (P.intent === 'topScore' || P.intent === 'lowScore') {
        const top = team.sort((a, b) => P.intent === 'lowScore' ? a.pts - b.pts : b.pts - a.pts).slice(0, 5);
        return card(`${link(id)}'s ${P.intent === 'lowScore' ? 'lowest' : 'highest'} score${P.season ? ' in ' + P.season : ' ever'}: ${f2(top[0].pts)} in Week ${top[0].w} of ${top[0].S.season}.`,
          `<div class="rows">${top.map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${x.S.season} · Week ${x.w}</span><span class="num">${f2(x.pts)}</span></div>`).join('')}</div>`);
      }
      const top = perf.sort((a, b) => P.intent === 'lowPlayer' ? a.pts - b.pts : b.pts - a.pts).slice(0, 5);
      return card(`${link(id)}'s ${P.intent === 'lowPlayer' ? 'lowest' : 'best'} single-week starter${P.season ? ' in ' + P.season : ' ever'}: ${plink(M, top[0].pid)}, ${f2(top[0].pts)} pts in Week ${top[0].w} of ${top[0].S.season}.`,
        `<div class="rows">${top.map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span class="stack"><span>${plink(M, x.pid)}</span><span class="sub">${x.S.season} · Week ${x.w}</span></span><span class="num">${f2(x.pts)}</span></div>`).join('')}</div>` +
        note('Add a week (like "week 7 2023") to see a single lineup.'));
    }
    if (P.intent === 'draft') {
      const S = list[0]; const r = ridOf(S, id);
      const picks = S.picks.filter(p => p.roster_id === r).sort((a, b) => a.pick_no - b.pick_no);
      return card(`${link(id)}'s ${S.season} draft`, `<div class="scroll"><table class="table"><thead><tr><th>Player</th><th>Pick</th><th>Finish</th><th>vs. slot</th></tr></thead><tbody>
        ${picks.map(p => `<tr><td class="t" style="font-weight:400">${plink(M, p.player_id)} <span class="note">${esc(p.pos)}</span></td><td>R${p.round} · ${p.pick_no}</td><td>${S.posRank[p.player_id] ? esc(p.pos) + S.posRank[p.player_id] : '—'}</td><td class="${p.value >= 0 ? 'up' : 'down'}">${(p.value >= 0 ? '+' : '−') + Math.abs(Math.round(p.value))}</td></tr>`).join('')}</tbody></table></div>` + (P.season ? '' : note('Showing the most recent draft. Add a year for another.')));
    }
    if (P.intent === 'trades') {
      const trades = M.allTrades.filter(t => (!P.season || t.season === P.season) && t.sides.some(s => s.owner === id));
      if (!trades.length) return card(`${name(id)} made no trades${P.season ? ' in ' + P.season : ''}.`);
      return card(`${link(id)}'s trades${P.season ? ' in ' + P.season : ''}`, trades.slice().reverse().map(t => { const s = t.sides.find(x => x.owner === id);
        return `<div class="box"><div class="top-line"><span>${t.season} · Week ${t.week}</span><span class="${s.net >= 0 ? 'up' : 'down'}">${(s.net >= 0 ? '+' : '−') + Math.abs(s.net).toFixed(1)}</span></div>
          <span style="font-size:14px">Got ${s.got.map(g => plink(M, g.pid)).join(', ') || 'picks'} · sent ${s.sent.map(g => plink(M, g.pid)).join(', ') || 'picks'}</span></div>`; }).join(''));
    }
    if (P.season) {
      const S = list[0]; const r = ridOf(S, id); const st = S.st[r]; const mvp = S.mvp[r];
      return card(`${link(id)} in ${S.season}: ${wl(st.wins, st.losses, st.ties)}, ${ordinal(st.rank)} place${S.champion === r ? ', champion' : S.lastPlace === r ? ', last place' : ''}.`,
        `<div class="tiles"><div class="tile"><span class="k">Points for</span><span class="v">${f2(st.pf)}</span></div><div class="tile"><span class="k">Manager Score</span><span class="v">${Math.round(S.scores[r].total)}</span></div>
        <div class="tile"><span class="k">Team MVP</span><span class="w">${mvp ? plink(M, mvp.pid) + ' · ' + f2(mvp.pts) : '—'}</span></div><div class="tile"><span class="k">Start/sit</span><span class="v">${(S.efficiency[r].pct * 100).toFixed(1)}%</span></div></div>` +
        `<a class="btn" href="${M.px}s${S.season}">Open the ${S.season} tab →</a>`);
    }
    const c = M.career[id];
    return card(`${link(id)}: ${wl(c.wins, c.losses, c.ties)} career, ${c.titles} title${c.titles === 1 ? '' : 's'}, Manager Score ${Math.round(c.score)}.`,
      note('Add a season or week for more detail, like "' + esc(M.nameOf(id)) + ' week 3 2025".') + `<a class="btn" href="${M.px}m-${encodeURIComponent(id)}">Open their profile →</a>`);
  }

  // No manager: league-wide week or season
  if (P.week) {
    const S = S0;
    const bad = needWeek(M, P, S); if (bad) return bad;
    const scores = S.rids.map(r => ({ r, pts: S.byWeek[P.week][r] ? S.byWeek[P.week][r].points : 0 })).sort((a, b) => b.pts - a.pts);
    const games = S.games.filter(g => g.week === P.week);
    const lead = P.intent === 'lowScore' ? scores[scores.length - 1] : scores[0];
    return card(`${P.intent === 'lowScore' ? 'Lowest' : 'Highest'} score in Week ${P.week} of ${S.season}: ${link(S.ownerOf[lead.r])}, ${f2(lead.pts)}.`,
      assumeNote + `<div class="rows">${games.map(g => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span style="font-size:14px">${link(S.ownerOf[g.a])} vs ${link(S.ownerOf[g.b])}${g.playoff ? ' <span class="note">playoffs</span>' : ''}</span><span class="num">${f2(g.ap)} – ${f2(g.bp)}</span></div>`).join('')}</div>`);
  }
  if (P.season && (P.intent === 'topScore' || P.intent === 'lowScore' || P.intent === 'topPlayer')) {
    const S = M.seasons.find(s => s.season === P.season);
    if (!S) return card('That season isn\'t in the league history.');
    if (P.intent === 'topPlayer') {
      const perf = [];
      S.rids.forEach(r => { for (let w = 1; w <= S.scoredThrough; w++) { const m = S.byWeek[w] && S.byWeek[w][r]; if (m) m.starters.forEach(pid => { if (pid && pid !== '0') perf.push({ r, w, pid, pts: m.players_points[pid] || 0 }); }); } });
      const top = perf.sort((a, b) => b.pts - a.pts).slice(0, 5);
      return card(`Best single-week starter of ${S.season}: ${plink(M, top[0].pid)}, ${f2(top[0].pts)} for ${link(S.ownerOf[top[0].r])} in Week ${top[0].w}.`,
        `<div class="rows">${top.map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span class="stack"><span>${plink(M, x.pid)}</span><span class="sub">${link(S.ownerOf[x.r])} · Week ${x.w}</span></span><span class="num">${f2(x.pts)}</span></div>`).join('')}</div>`);
    }
    const all = [];
    S.rids.forEach(r => { for (let w = 1; w < S.playoffWeekStart && w <= S.scoredThrough; w++) { const m = S.byWeek[w] && S.byWeek[w][r]; if (m) all.push({ r, w, pts: m.points }); } });
    const top = all.sort((a, b) => P.intent === 'lowScore' ? a.pts - b.pts : b.pts - a.pts).slice(0, 5);
    return card(`${P.intent === 'lowScore' ? 'Lowest' : 'Highest'} score of ${S.season}: ${link(S.ownerOf[top[0].r])}, ${f2(top[0].pts)} in Week ${top[0].w}.`,
      `<div class="rows">${top.map(x => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:10px 0"><span>${link(S.ownerOf[x.r])} · Week ${x.w}</span><span class="num">${f2(x.pts)}</span></div>`).join('')}</div>`);
  }
  return null;
}

const ordinal = n => { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

export const HELP = `<p class="lead">Name a manager, a player, a season and a week in any order. It understands questions like:</p>
<ul class="help">
<li><b>A manager's week:</b> lineup, highest- or lowest-scoring player, bench points</li>
<li><b>A manager's season or career:</b> record, best score, best starter, draft, trades, waiver pickups</li>
<li><b>Two managers:</b> head-to-head record and every game</li>
<li><b>A player:</b> his name alone for every team he played for (and a link to his player page), or points for a manager</li>
<li><b>Players, all time:</b> best <i>players ever</i> by points, points per game or value (e.g. “best RB ever”, “most points by a WR all time”)</li>
<li><b>Odds:</b> name a team for its chances of scoring a number this week, winning or beating another team, breaking the single-week record, the week's top score, the title, the final, 2nd or 3rd, the playoffs, a bye, the No. 1 seed, last place, or going undefeated or winless (e.g. “vpcalv's odds of scoring 200 this week”). Add a week, or a week and a year, for the odds before that week's games (e.g. “vpcalv's odds of winning the title in week 1”). Ask for the lowest or highest across a season or all time: “vpcalv's lowest probability win”, “highest probability loss”, “lowest championship odds this year”, “highest playoff odds ever”</li>
<li><b>A week or season:</b> highest or lowest score, every matchup</li>
<li><b>Rankings, all-time or for one year:</b> best/worst <i>seasons</i> by Manager Score, wins, points or luck; <i>managers</i> by titles, clutch or start/sit; <i>draft picks</i> by round, position, points per game or value; <i>trades</i>; <i>pickups</i>; <i>player games</i> and <i>player seasons</i>; <i>scores</i> in a win or loss; <i>blowouts</i> and <i>closest games</i></li>
</ul>`;
