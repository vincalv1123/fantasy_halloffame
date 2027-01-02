// Turns raw Sleeper data into every stat, award and score the site shows.
// Pure functions only: nothing here touches the page or the network.

import { CONFIG } from './config.js?v=202701020100';

const ELIGIBLE = {
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'],
  FLEX: ['RB', 'WR', 'TE'], WRRB_FLEX: ['WR', 'RB'], REC_FLEX: ['WR', 'TE'],
  SUPER_FLEX: ['QB', 'RB', 'WR', 'TE']
};

const round1 = x => Math.round(x * 10) / 10;
const round2 = x => Math.round(x * 100) / 100;
const sum = xs => xs.reduce((a, b) => a + b, 0);
const mean = xs => xs.length ? sum(xs) / xs.length : 0;
function sd(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(sum(xs.map(x => (x - m) * (x - m))) / (xs.length - 1));
}

// Make values non-increasing in pick order (an earlier pick never has a lower bar than a later one):
// pool-adjacent-violators, averaging any run that goes the wrong way.
function nonIncreasing(vals) {
  const blocks = [];
  vals.forEach(v => {
    blocks.push({ sum: v, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n < blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
      const b = blocks.pop(); blocks[blocks.length - 1].sum += b.sum; blocks[blocks.length - 1].n += b.n;
    }
  });
  const out = []; blocks.forEach(b => { for (let i = 0; i < b.n; i++) out.push(b.sum / b.n); });
  return out;
}
const smoothBySlot = picks => {
  const order = picks.slice().sort((a, b) => a.pick_no - b.pick_no);
  const sm = nonIncreasing(order.map(p => p.expected));
  order.forEach((p, i) => { p.expected = sm[i]; });
};

// Rescale raw values so the league average that season is 50 (one SD = 20 points).
function scale(values) {
  const keys = Object.keys(values);
  const xs = keys.map(k => values[k]);
  const m = mean(xs);
  const s = sd(xs);
  const out = {};
  keys.forEach(k => {
    const z = s > 0 ? (values[k] - m) / s : 0;
    out[k] = Math.max(0, Math.min(100, 50 + 20 * z));
  });
  return out;
}

// Best possible lineup from the players a team had that week.
// Odds as they stood before a past week's games: standings and scoring from earlier weeks only, bracket slots
// that week's or later results decided are emptied again, and that week's games can use pregame player-level chances.
export function oddsAsOf(S, week, overrides) {
  if (!S.oddsInput) return null;
  const upTo = week - 1;
  const st = {};
  S.rids.forEach(r => { st[r] = { wins: 0, losses: 0, ties: 0, pf: 0 }; });
  S.games.filter(g => !g.playoff && g.week <= upTo).forEach(g => {
    st[g.a].pf += g.ap; st[g.b].pf += g.bp;
    if (g.ap > g.bp) { st[g.a].wins++; st[g.b].losses++; } else if (g.bp > g.ap) { st[g.b].wins++; st[g.a].losses++; } else { st[g.a].ties++; st[g.b].ties++; }
  });
  const src = S.oddsInput.raw;
  const spanStart = r => ((src.roundSpans && src.roundSpans[r - 1]) || [src.playoffWeekStart + r - 1])[0];
  const W = (src.winners || []).map(m => Object.assign({}, m));
  W.forEach(m => {
    if (spanStart(m.r) <= upTo) return;
    delete m.w; delete m.l;
    if (m.r > 1) ['t1', 't2'].forEach(t => { const v = m[t]; if (typeof v === 'number' && (src.winners || []).some(x => x.r === m.r - 1 && (x.t1 === v || x.t2 === v))) m[t] = null; });  // check the original bracket, not the copy being emptied
  });
  const Lz = (src.losers || []).map(m => Object.assign({}, m));
  Lz.forEach(m => {
    if (spanStart(m.r) <= upTo) return;
    delete m.w; delete m.l;
    if (m.r > 1) ['t1', 't2'].forEach(t => { const v = m[t]; if (typeof v === 'number' && (src.losers || []).some(x => x.r === m.r - 1 && (x.t1 === v || x.t2 === v))) m[t] = null; });
    if (m.r === 1 && spanStart(1) > upTo && upTo < src.playoffWeekStart - 1) { m.t1 = typeof m.t1 === 'number' ? null : m.t1; m.t2 = typeof m.t2 === 'number' ? null : m.t2; }
  });
  const snap = Object.assign(Object.create(S), { scoredThrough: upTo, currentWeek: week, isCurrent: true });
  return simulateOdds(snap, Object.assign({}, src, { winners: W, losers: Lz }), S.byWeek, st, overrides);
}

// Title odds again with this week's games decided by the player-level win chances.
export function rerunOdds(S, overrides) {
  if (!S.oddsInput) return;
  S.odds = simulateOdds(S, S.oddsInput.raw, S.byWeek, S.oddsInput.st, overrides);
}

export function optimalPoints(slots, playerIds, pointsById, positionOf) {
  const order = slots
    .filter(s => ELIGIBLE[s])
    .slice()
    .sort((a, b) => ELIGIBLE[a].length - ELIGIBLE[b].length);
  const pool = playerIds
    .map(id => ({ id, pts: pointsById[id] || 0, pos: positionOf(id) }))
    .sort((a, b) => b.pts - a.pts);
  const used = new Set();
  let total = 0;
  for (const slot of order) {
    const allowed = ELIGIBLE[slot];
    const pick = pool.find(p => !used.has(p.id) && allowed.indexOf(p.pos) >= 0);
    if (pick) { used.add(pick.id); total += Math.max(0, pick.pts); }
  }
  return total;
}


// Weeks a playoff round covers (two-week rounds add up both weeks), and the season's last week.
// Seasons saved before this was tracked fall back to three one-week rounds.
const spanOf = (raw, r) => (raw.roundSpans && raw.roundSpans[r - 1]) || [raw.playoffWeekStart + r - 1, raw.playoffWeekStart + r - 1];
const lastWeekOf = raw => raw.lastWeek || (raw.roundSpans && raw.roundSpans.length ? raw.roundSpans[raw.roundSpans.length - 1][1] : raw.playoffWeekStart + 2);
function roundPoints(byWeek, raw, r, rid, upTo) {
  const [a, b] = spanOf(raw, r); let t = 0; let any = false;
  for (let w = a; w <= b && w <= upTo; w++) { const e = byWeek[w] && byWeek[w][rid]; if (!e) return null; t += e.points || 0; any = true; }
  return any ? t : null;
}

// Sleeper marks bracket winners some time after a week is scored, often a day later. Until it does,
// finished playoff games are decided from the final scores, so the bracket, title odds and everything
// built on them move on as soon as the week is in. A slot Sleeper hasn't filled (a bye team's opponent,
// a winner moving on) is filled the same way; ties go to the better regular-season seed.
function fillBracket(raw, byWeek) {
  const W = (raw.winners || []).map(m => Object.assign({}, m));
  if (!W.length) return W;
  const rec = {};
  for (let w = 1; w < raw.playoffWeekStart && w <= raw.scoredThrough; w++) {
    const groups = {};
    Object.values(byWeek[w] || {}).forEach(m => { if (m.matchup_id != null) (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m); });
    Object.values(groups).forEach(g => { if (g.length !== 2) return;
      g.forEach((m, i) => { const o = g[1 - i]; const x = rec[m.roster_id] = rec[m.roster_id] || { w: 0, pf: 0 };
        x.pf += m.points || 0; if ((m.points || 0) > (o.points || 0)) x.w += 1; else if ((m.points || 0) === (o.points || 0)) x.w += 0.5; }); });
  }
  const order = Object.keys(rec).map(Number).sort((a, b) => rec[b].w - rec[a].w || rec[b].pf - rec[a].pf);
  const seed = r => { const k = order.indexOf(r); return k < 0 ? 99 : k; };
  const pts = (w, r) => (byWeek[w] && byWeek[w][r] ? byWeek[w][r].points : null);
  const claimed = new Set();
  W.forEach(m => [m.t1_from, m.t2_from].forEach(f => { if (f && f.w != null) claimed.add(f.w); }));
  const res = {};
  const rounds = [...new Set(W.map(m => m.r))].sort((a, b) => a - b);
  rounds.forEach(rd => {
    const inRound = W.filter(m => m.r === rd).sort((a, b) => a.m - b.m);
    inRound.forEach(m => ['t1', 't2'].forEach(t => {
      const f = m[t + '_from'];
      if (typeof m[t] !== 'number' && f) { const x = f.w != null ? res[f.w] : res[f.l]; const v = x && (f.w != null ? x.w : x.l); if (typeof v === 'number') m[t] = v; }
    }));
    // A bye team's opponent: last round's winners that no game points to.
    const open = [];
    inRound.forEach(m => { if (m.p || rd === 1) return;
      if (typeof m.t1 !== 'number' && !m.t1_from && typeof m.t2 === 'number') open.push({ m, t: 't1', known: m.t2 });
      if (typeof m.t2 !== 'number' && !m.t2_from && typeof m.t1 === 'number') open.push({ m, t: 't2', known: m.t1 }); });
    if (open.length) {
      const prev = W.filter(m => m.r === rd - 1 && !m.p && !claimed.has(m.m));
      if (prev.every(m => res[m.m] && typeof res[m.m].w === 'number')) {
        open.sort((a, b) => seed(a.known) - seed(b.known));
        if (raw.playoffSeedType === 1) {
          const pool = prev.map(m => res[m.m].w).sort((a, b) => seed(b) - seed(a));
          open.forEach((o, i) => { if (pool[i] != null) o.m[o.t] = pool[i]; });
        } else {
          const top = m => Math.min(seed(m.t1), seed(m.t2));
          prev.sort((a, b) => top(b) - top(a));
          open.forEach((o, i) => { if (prev[i]) o.m[o.t] = res[prev[i].m].w; });
        }
      }
    }
    inRound.forEach(m => {
      const week = spanOf(raw, m.r)[1];
      if (m.w == null && typeof m.t1 === 'number' && typeof m.t2 === 'number' && week <= raw.scoredThrough) {
        const a = roundPoints(byWeek, raw, m.r, m.t1, week); const b = roundPoints(byWeek, raw, m.r, m.t2, week);
        if (a != null && b != null) { const w = a > b ? m.t1 : b > a ? m.t2 : (seed(m.t1) <= seed(m.t2) ? m.t1 : m.t2); m.w = w; m.l = w === m.t1 ? m.t2 : m.t1; m.decidedHere = true; }
      }
      res[m.m] = { w: m.w, l: m.l };
    });
  });
  return W;
}

function buildSeason(raw, players, isNewest, later, format, opts) {
  opts = opts || {};
  const S = {
    season: raw.season,
    leagueId: raw.leagueId,
    isCurrent: raw.status !== 'complete',
    status: raw.status,
    playoffWeekStart: raw.playoffWeekStart,
    roundSpans: raw.roundSpans || null,
    lastWeek: lastWeekOf(raw),
    playoffSeedType: raw.playoffSeedType || 0,
    playoffTeams: raw.playoffTeams,
    scoredThrough: raw.scoredThrough,
    currentWeek: raw.currentWeek,
    usesFaab: raw.waiverType === 2,
    isNewest,
    format
  };
  const ownerOf = {};
  raw.rosters.forEach(r => { ownerOf[r.roster_id] = r.owner_id || ('roster-' + raw.season + '-' + r.roster_id); });
  S.ownerOf = ownerOf;
  const rids = raw.rosters.map(r => r.roster_id);
  S.rids = rids;
  const lastReg = raw.playoffWeekStart - 1;
  const positionOf = id => (players[id] && players[id][1]) || (/^[A-Z]{2,3}$/.test(id) ? 'DEF' : '');
  const pickPos = {};
  raw.picks.forEach(p => { if (p.pos) pickPos[p.player_id] = p.pos; });
  const posOf = id => positionOf(id) || pickPos[id] || '';
  const slots = raw.rosterPositions;
  S.slots = slots.filter(s => ELIGIBLE[s]);
  S.posOf = id => posOf(id);

  // Week-by-week lookups.
  const byWeek = {}; // week -> rid -> matchup entry
  raw.matchups.forEach((list, i) => {
    const w = i + 1;
    byWeek[w] = {};
    list.forEach(m => { byWeek[w][m.roster_id] = m; });
  });
  S.byWeek = byWeek;
  raw = Object.assign({}, raw, { winners: fillBracket(raw, byWeek) });
  const scoredWeeks = [];
  for (let w = 1; w <= lastReg; w++) if (w <= raw.scoredThrough) scoredWeeks.push(w);
  S.regWeeks = scoredWeeks;

  // Regular-season games.
  const games = [];
  scoredWeeks.forEach(w => {
    const groups = {};
    Object.values(byWeek[w]).forEach(m => {
      if (m.matchup_id == null) return;
      (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m);
    });
    Object.values(groups).forEach(g => {
      if (g.length !== 2) return;
      games.push({ season: raw.season, week: w, playoff: false, a: g[0].roster_id, b: g[1].roster_id, ap: g[0].points, bp: g[1].points });
    });
  });

  // Playoff games from the winners bracket (one week per round).
  const playoffRids = new Set();
  raw.winners.forEach(m => {
    if (typeof m.t1 === 'number') playoffRids.add(m.t1);
    if (typeof m.t2 === 'number') playoffRids.add(m.t2);
    const span = spanOf(raw, m.r); const w = span[0];
    // Skip 3rd/5th-place games: they decide nothing and teams often stop setting lineups.
    if (m.p && m.p !== 1) return;
    if (typeof m.t1 !== 'number' || typeof m.t2 !== 'number' || span[1] > raw.scoredThrough) return;
    const ap = roundPoints(byWeek, raw, m.r, m.t1, span[1]); const bp = roundPoints(byWeek, raw, m.r, m.t2, span[1]);
    if (ap == null || bp == null) return;
    games.push({ season: raw.season, week: w, weeks: span[1] > span[0] ? span.slice() : null, playoff: true, round: m.r, placement: m.p || null, a: m.t1, b: m.t2, ap, bp });
  });
  S.games = games;
  S.winners = raw.winners || [];
  S.losers = raw.losers || [];
  S.startSlots = raw.rosterPositions.filter(s => s !== 'BN' && s !== 'IR' && s !== 'TAXI');
  S.playoffRids = playoffRids;

  // Standings, all-play and luck.
  const st = {};
  rids.forEach(r => { st[r] = { rid: r, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0, maxPf: 0, allPlay: 0, allPlayGames: 0, games: 0, streak: [] }; });
  games.filter(g => !g.playoff).forEach(g => {
    const A = st[g.a]; const B = st[g.b];
    A.pf += g.ap; A.pa += g.bp; B.pf += g.bp; B.pa += g.ap; A.games++; B.games++;
    if (g.ap > g.bp) { A.wins++; B.losses++; } else if (g.bp > g.ap) { B.wins++; A.losses++; } else { A.ties++; B.ties++; }
  });
  scoredWeeks.forEach(w => {
    const scores = rids.map(r => (byWeek[w][r] ? byWeek[w][r].points : null)).filter(x => x != null);
    rids.forEach(r => {
      const m = byWeek[w][r];
      if (!m) return;
      const beat = scores.filter(x => x < m.points).length + 0.5 * (scores.filter(x => x === m.points).length - 1);
      st[r].allPlay += beat / Math.max(1, scores.length - 1);
      st[r].allPlayGames++;
    });
  });
  const standings = rids.map(r => st[r]).sort((a, b) => (b.wins + b.ties / 2) - (a.wins + a.ties / 2) || b.pf - a.pf);
  standings.forEach((s, i) => {
    s.rank = i + 1;
    s.winPct = s.games ? (s.wins + s.ties / 2) / s.games : 0;
    s.allPlayPct = s.allPlayGames ? s.allPlay / s.allPlayGames : 0;
    s.expectedWins = s.allPlay;
    s.luck = (s.wins + s.ties / 2) - s.allPlay;
  });
  S.standings = standings;
  S.st = st;

  // Champion, runner-up, last place.
  const final = raw.winners.find(m => m.p === 1);
  const finalDone = final && final.w && (raw.status === 'complete' || spanOf(raw, final.r)[1] <= raw.scoredThrough);
  S.champion = finalDone ? final.w : null;
  S.runnerUp = finalDone ? final.l : null;
  S.finalists = final ? [final.t1, final.t2].filter(x => typeof x === 'number') : [];
  // Last place = the toilet bowl loser. In Sleeper's losers bracket the team that loses each game
  // moves on, so the "winner" of the final (p = 1) is last. Falls back to the worst record.
  const toilet = (raw.losers || []).find(m => m.p === 1);
  // Dynasty: the Sacko is simply the worst regular-season record (no toilet bowl).
  S.toiletBowl = format !== 'dynasty' && !!(toilet && toilet.w);
  // Shown once it's settled: the toilet bowl when it's decided, the worst record once the final is in.
  const seasonOver = raw.status === 'complete' || !!finalDone;
  S.lastPlace = standings.length
    ? (S.toiletBowl ? toilet.w : (seasonOver && (format === 'dynasty' || raw.status === 'complete') ? standings[standings.length - 1].rid : null)) : null;

  // Taxi-squad players can't be started, so they're left out of the best-possible lineup.
  // Sleeper only keeps the end-of-season taxi squad, so that list is used for every week.
  const taxi = {};
  raw.rosters.forEach(r => { if (r.taxi && r.taxi.length) taxi[r.roster_id] = new Set(r.taxi); });
  S.taxi = Object.keys(taxi).length ? taxi : null;
  S.reserve = {};
  raw.rosters.forEach(r => { if (r.reserve && r.reserve.length) S.reserve[r.roster_id] = new Set(r.reserve); });
  // Full rosters as Sleeper has them now (the current season's is the live roster; seasons saved earlier may lack it).
  S.rosterPlayers = {};
  raw.rosters.forEach(r => { if (r.players && r.players.length) S.rosterPlayers[r.roster_id] = r.players; });

  // Start/sit efficiency and bench blunders.
  const eff = {};
  rids.forEach(r => { eff[r] = { actual: 0, optimal: 0, benchLeft: 0 }; });
  let blunder = null;
  const blunders = []; // every week a lineup left points on the bench, for the all-time rankings
  const effWeeks = scoredWeeks.map(w => ({ w, rids })).concat(
    games.filter(g => g.playoff).map(g => ({ w: g.week, rids: [g.a, g.b] }))
  );
  effWeeks.forEach(({ w, rids: list }) => {
    list.forEach(r => {
      const m = byWeek[w] && byWeek[w][r];
      if (!m) return;
      const actual = sum(m.starters.map(id => m.players_points[id] || 0));
      const opt = optimalPoints(slots, m.players.filter(p => !taxi[r] || !taxi[r].has(p) || m.starters.indexOf(p) >= 0), m.players_points, posOf);
      eff[r].actual += actual;
      eff[r].optimal += Math.max(opt, actual);
      if (w <= lastReg) st[r].maxPf += Math.max(opt, actual);
      const gap = Math.max(0, opt - actual);
      eff[r].benchLeft += gap;
      const game = games.find(g => g.week === w && (g.a === r || g.b === r));
      const oppPts = game ? (game.a === r ? game.bp : game.ap) : null;
      const b = { rid: r, week: w, gap, lostBy: oppPts != null && oppPts > m.points ? oppPts - m.points : null, wouldHaveWon: oppPts != null && oppPts > m.points && m.points + gap > oppPts };
      if (gap > 0) blunders.push(b);
      if (!blunder || gap > blunder.gap) blunder = b;
    });
  });
  rids.forEach(r => { eff[r].pct = eff[r].optimal > 0 ? eff[r].actual / eff[r].optimal : 0; });
  S.efficiency = eff;
  S.benchBlunder = blunder;
  S.blunders = blunders;

  // Starter points a player gave a roster from a given week on, while he stayed there.
  const allWeeks = [];
  for (let w = 1; w <= raw.scoredThrough && w <= lastWeekOf(raw); w++) allWeeks.push(w);
  function starterPointsFor(rid, pid, fromWeek) {
    let pts = 0; let starts = 0;
    for (const w of allWeeks) {
      if (w < fromWeek) continue;
      const m = byWeek[w] && byWeek[w][rid];
      if (!m) continue;
      if (m.players.indexOf(pid) < 0) { if (w > fromWeek) break; else continue; }
      if (m.starters.indexOf(pid) >= 0) { pts += m.players_points[pid] || 0; starts++; }
    }
    return { pts, starts };
  }

  // Dynasty: a traded player keeps paying off in later seasons while he stays on that manager's team.
  function futurePoints(owner, pid) {
    let pts = 0;
    for (const L of later || []) {
      const rr = L.rosters.find(x => x.owner_id === owner);
      if (!rr) break;
      let seen = false; let gone = false;
      for (let w = 1; w <= L.scoredThrough && w <= (L.lastWeek || L.playoffWeekStart + 2); w++) {
        const m = (L.matchups[w - 1] || []).find(x => x.roster_id === rr.roster_id);
        if (!m) continue;
        if (m.players.indexOf(pid) < 0) { if (seen || w === 1) { gone = true; break; } continue; }
        seen = true;
        if (m.starters.indexOf(pid) >= 0) pts += m.players_points[pid] || 0;
      }
      if (gone || !seen) break;
    }
    return pts;
  }

  // Waivers and free agents.
  const waivers = {};
  rids.forEach(r => { waivers[r] = { pts: 0, faab: 0, adds: 0, best: null }; });
  raw.transactions.filter(t => t.type === 'waiver' || t.type === 'free_agent').forEach(t => {
    Object.keys(t.adds).forEach(pid => {
      const rid = t.adds[pid];
      if (!waivers[rid]) return;
      const r = starterPointsFor(rid, pid, t.leg);
      waivers[rid].pts += r.pts;
      waivers[rid].adds++;
      (waivers[rid].list = waivers[rid].list || []).push({ pid, pts: r.pts, starts: r.starts, week: t.leg, bid: t.type === 'waiver' ? t.bid : null, type: t.type });
      if (t.type === 'waiver' && t.bid) waivers[rid].faab += t.bid;
      if (!waivers[rid].best || r.pts > waivers[rid].best.pts) waivers[rid].best = { pid, pts: r.pts, starts: r.starts, week: t.leg };
    });
  });
  rids.forEach(r => { waivers[r].perDollar = S.usesFaab && waivers[r].faab > 0 ? waivers[r].pts / waivers[r].faab : null; });
  S.waivers = waivers;

  // Trades.
  // Redraft: judged in a vacuum. Each player is worth his points above a replacement-level starter at his position
  // for the rest of the season (every game he played, for any team), never below 0; a draft pick is worth what a pick
  // in that slot is expected to give. Values are set below, once the replacement levels are known.
  // Dynasty: starter points each incoming player scored for his new team (later seasons included), minus the same
  // for players sent away.
  // Dynasty trades use the multi-season values from dynastyTradeValues (final pass only).
  const valueMode = format !== 'dynasty' || !!opts.dynTrade;
  const tradeNet = {};
  rids.forEach(r => { tradeNet[r] = { net: 0, count: 0 }; });
  const trades = [];
  raw.transactions.filter(t => t.type === 'trade').forEach(t => {
    const sides = {};
    t.roster_ids.forEach(r => { sides[r] = { rid: r, got: [], sent: [], net: 0 }; });
    Object.keys(t.adds).forEach(pid => {
      const to = t.adds[pid];
      const from = t.drops[pid];
      const r = starterPointsFor(to, pid, t.leg);
      if (format === 'dynasty') r.pts += futurePoints(ownerOf[to], pid);
      const g = { pid, pts: r.pts };
      if (sides[to]) { sides[to].got.push(g); if (!valueMode) sides[to].net += r.pts; }
      if (sides[from]) { sides[from].sent.push(g); if (!valueMode) sides[from].net -= r.pts; }
    });
    (t.picks || []).forEach(d => { if (sides[d.to]) (sides[d.to].picks = sides[d.to].picks || []).push(d); });
    trades.push({ season: raw.season, week: t.leg, created: t.created, sides: Object.values(sides), picks: t.picks || [], valueMode, dyn: format === 'dynasty',
      draftDay: !Object.keys(t.adds || {}).length && (t.picks || []).length > 0 });
  });
  trades.sort((a, b) => a.created - b.created);
  S.trades = trades;
  S.tradeNet = tradeNet;

  // Season totals per player (regular season) and positional finishes.
  const playerPts = {};
  scoredWeeks.forEach(w => {
    Object.values(byWeek[w]).forEach(m => {
      Object.keys(m.players_points).forEach(pid => { playerPts[pid] = (playerPts[pid] || 0) + (m.players_points[pid] || 0); });
    });
  });
  const byPos = {};
  Object.keys(playerPts).forEach(pid => { const p = posOf(pid); (byPos[p] = byPos[p] || []).push(pid); });
  const posRank = {};
  Object.keys(byPos).forEach(p => {
    byPos[p].sort((a, b) => playerPts[b] - playerPts[a]).forEach((pid, i) => { posRank[pid] = i + 1; });
  });
  S.playerPts = playerPts;
  S.posRank = posRank;

  // Positional value: points above a replacement-level starter at the same position.
  // The replacement level is the first player past the league's starting spots at that position
  // (dedicated slots plus a share of each flex), e.g. QB13 in a 12-team 1-QB league.
  const share = { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DEF: 0 };
  const FLEX_SPLIT = { FLEX: { RB: 0.4, WR: 0.5, TE: 0.1 }, SUPER_FLEX: { QB: 0.8, RB: 0.08, WR: 0.1, TE: 0.02 }, WRRB_FLEX: { WR: 0.55, RB: 0.45 }, REC_FLEX: { WR: 0.8, TE: 0.2 } };
  S.slots.forEach(sl => {
    if (ELIGIBLE[sl].length === 1) share[ELIGIBLE[sl][0]] += 1;
    else Object.entries(FLEX_SPLIT[sl] || {}).forEach(([p, f]) => { share[p] += f; });
  });
  const replacement = {};
  Object.keys(share).forEach(p => {
    if (!share[p]) return;
    const rank = Math.max(1, Math.round(rids.length * share[p]));
    const list = (byPos[p] || []);
    replacement[p] = { rank: rank + 1, pts: list[rank] ? playerPts[list[rank]] : 0 };
  });
  S.replacement = replacement;
  const aboveRepl = pid => { const p = posOf(pid); return replacement[p] ? (playerPts[pid] || 0) - replacement[p].pts : 0; };
  S.aboveRepl = aboveRepl;

  // Waiver value: every start a pickup made counts only the points above a replacement-level starter
  // at his position (the same QB13 / RB30 / WR34… line the draft grades use), per game.
  const replWeeks = Math.max(1, scoredWeeks.length > 6 ? scoredWeeks.length - 1 : scoredWeeks.length);
  // Kickers and defenses often have no one past the starting line on a roster; use a low rostered one instead.
  const replBase = p => {
    if (replacement[p] && replacement[p].pts > 0) return replacement[p].pts;
    const xs = Object.keys(playerPts).filter(id => posOf(id) === p).map(id => playerPts[id]).sort((a, b) => a - b);
    return xs.length ? xs[Math.floor((xs.length - 1) * 0.25)] : 0;
  };
  const replPpg = p => replBase(p) / replWeeks;
  S.replPpg = replPpg;
  // Kickers and defenses count for less in waiver, trade and draft values (CONFIG.kDefWeight, e.g. ½).
  const kdw = pos => (pos === 'K' || pos === 'DEF' ? (CONFIG.kDefWeight != null ? CONFIG.kDefWeight : 1) : 1);
  S.kdw = kdw;

  // Redraft trade values (see Trades above), now that the replacement levels are known.
  const weekPts = {};
  allWeeks.forEach(w => { weekPts[w] = {}; Object.values(byWeek[w] || {}).forEach(m => { Object.keys(m.players_points || {}).forEach(pid => { weekPts[w][pid] = m.players_points[pid]; }); }); });
  const restValue = (pid, fromWeek) => {
    let pts = 0; let gp = 0;
    allWeeks.forEach(w => { if (w < fromWeek) return; const x = weekPts[w][pid]; if (x != null && x > 0) { pts += x; gp++; } });
    return { pts, games: gp, value: Math.max(0, pts - gp * replPpg(posOf(pid))) * kdw(posOf(pid)) };
  };
  trades.forEach(t => {
    if (!t.valueMode) { t.sides.forEach(sd => { const T = tradeNet[sd.rid]; if (T) { T.net += sd.net; T.count++; } }); return; }
    if (t.dyn) {
      // Dynasty: each player's discounted value over the trade season and the next three; each pick at its fixed
      // slot (or round) value.
      t.sides.forEach(sd => sd.got.forEach(g => Object.assign(g, opts.dynTrade.player(raw.season, t.week, g.pid))));
      t.picks.forEach(dp => { const v = opts.dynTrade.pick(dp); dp.value = v ? v.value : null; dp.estimate = v ? v.estimate : false; dp.pickNo = v ? v.pickNo : null; dp.slotLabel = v ? v.slotLabel : null; });
      t.yearsIn = opts.dynTrade.yearsIn(raw.season); t.windowDone = opts.dynTrade.windowDone(raw.season);
    } else {
      const done = new Set();
      t.sides.forEach(sd => sd.got.forEach(g => { if (done.has(g)) return; done.add(g); Object.assign(g, restValue(g.pid, t.week)); }));
      t.picks.forEach(dp => {
        const v = opts.pickValue ? opts.pickValue(dp) : null;
        dp.value = v ? v.value : null; dp.estimate = v ? v.estimate : false; dp.pickNo = v ? v.pickNo : null;
      });
    }
    t.sides.forEach(sd => {
      const pickIn = t.picks.filter(d => d.to === sd.rid).reduce((x, d) => x + (d.value || 0), 0);
      const pickOut = t.picks.filter(d => d.from === sd.rid).reduce((x, d) => x + (d.value || 0), 0);
      sd.valueIn = sd.got.reduce((x, g) => x + g.value, 0) + pickIn;
      sd.valueOut = sd.sent.reduce((x, g) => x + g.value, 0) + pickOut;
      sd.net = sd.valueIn - sd.valueOut;
      const T = tradeNet[sd.rid]; if (T) { T.net += sd.net; T.count++; }
    });
  });
  rids.forEach(r => {
    const W = waivers[r];
    W.rawPts = W.pts; W.pts = 0; W.best = null;
    (W.list || []).forEach(x => {
      x.raw = x.pts; x.pos = posOf(x.pid);
      x.pts = (x.raw - x.starts * replPpg(x.pos)) * kdw(x.pos);
      W.pts += x.pts;
      if (!W.best || x.pts > W.best.pts) W.best = { pid: x.pid, pts: x.pts, raw: x.raw, starts: x.starts, week: x.week };
    });
    W.perDollar = S.usesFaab && W.faab > 0 ? W.pts / W.faab : null;
  });

  // Draft: each pick's positional value against what picks around that slot produced this season.
  const picks = raw.picks.filter(p => p.player_id).map(p => ({ ...p, pts: playerPts[p.player_id] || 0, pos: posOf(p.player_id), vor: aboveRepl(p.player_id) }));
  // Expected value at each pick comes from a smooth curve across all of the league's finished drafts
  // of a similar size (see draftCurves); with no finished drafts yet, from picks within 6 spots in this draft.
  const curve = opts.curves && opts.curves[raw.season];
  picks.forEach(p => {
    if (curve) p.expected = curve(p.pick_no);
    else p.expected = mean(picks.filter(q => Math.abs(q.pick_no - p.pick_no) <= 6).map(q => q.vor));
  });
  // Redraft: blend in hindsight, so the Nth pick is also held to the Nth-best player's value this season.
  // The slot curve alone averages pick 1 with picks up to 8 spots later, which sets a soft bar for the top picks.
  const hw = format === 'dynasty' ? 0 : (CONFIG.draftHindsight || 0);
  if (hw > 0) {
    const best = Object.keys(playerPts).filter(pid => replacement[posOf(pid)]).map(aboveRepl).sort((a, b) => b - a);
    picks.forEach(p => { p.expected = (1 - hw) * p.expected + hw * (best[p.pick_no - 1] || 0); });
  }
  smoothBySlot(picks);
  // The curve sets the shape (how value falls off by pick); re-centering keeps each draft's picks
  // averaging zero, so a strong or weak season overall doesn't push every team up or down.
  const offset = curve ? mean(picks.map(p => p.vor - p.expected)) : 0;
  picks.forEach(p => { p.expected += offset; p.value = (p.vor - p.expected) * kdw(p.pos); });
  // Misses hurt more early and less late: a below-slot pick counts 1.5x in round 1, sliding to 0.4x
  // in the last round. Hits count in full. rawValue keeps the unweighted number.
  const lastRound = picks.reduce((m, p) => Math.max(m, p.round || 1), 1);
  S.missWeight = rd => (lastRound <= 1 ? 1 : 1.5 - 1.1 * ((rd || 1) - 1) / (lastRound - 1));
  picks.forEach(p => { p.rawValue = p.value; if (p.value < 0) p.value *= S.missWeight(p.round); });
  // Positional draft rank: the order each position came off the board (WR1 = first WR taken).
  const posCount = {};
  picks.slice().sort((a, b) => a.pick_no - b.pick_no).forEach(p => { posCount[p.pos] = (posCount[p.pos] || 0) + 1; p.posDrafted = posCount[p.pos]; });
  const draftVal = {};
  rids.forEach(r => { draftVal[r] = 0; });
  picks.forEach(p => { if (draftVal[p.roster_id] != null) draftVal[p.roster_id] += p.value; });
  S.picks = picks;
  // All of the season's drafts, labeled. Dynasty: rookie (nearly all rookies), startup (a full-roster draft)
  // or supplemental (a short draft of veterans and free agents to fill rosters). Redraft: the one draft.
  S.drafts = (raw.drafts || []).map(dr => ({
    ...dr,
    kind: format !== 'dynasty' ? 'main' : dr.rookieShare >= 0.8 ? 'rookie' : (dr.rounds || 0) >= 12 ? 'startup' : 'supplemental'
  }));
  S.draftValue = draftVal;
  // Kickers and defenses can't be the steal; they still count toward grades.
  const skill = picks.filter(p => p.pos !== 'K' && p.pos !== 'DEF');
  S.steal = skill.length ? skill.slice().sort((a, b) => b.value - a.value)[0] : null;
  const early = picks.filter(p => p.round <= 3);
  S.bust = early.length ? early.slice().sort((a, b) => a.value - b.value)[0] : null;

  // Team MVPs: most starter points for that team.
  const mvp = {};
  rids.forEach(r => {
    const totals = {};
    allWeeks.forEach(w => {
      const m = byWeek[w] && byWeek[w][r];
      if (!m) return;
      m.starters.forEach(pid => { if (pid && pid !== '0') totals[pid] = (totals[pid] || 0) + (m.players_points[pid] || 0); });
    });
    const best = Object.keys(totals).sort((a, b) => totals[b] - totals[a])[0];
    mvp[r] = best ? { pid: best, pts: totals[best], pos: posOf(best) } : null;
  });
  S.mvp = mvp;

  // Weekly power rankings by cumulative points for.
  const cum = {};
  rids.forEach(r => { cum[r] = 0; });
  const power = {};
  rids.forEach(r => { power[r] = []; });
  scoredWeeks.forEach(w => {
    rids.forEach(r => { cum[r] += byWeek[w][r] ? byWeek[w][r].points : 0; });
    rids.slice().sort((a, b) => cum[b] - cum[a]).forEach((r, i) => { power[r].push(i + 1); });
  });
  S.power = power;

  // Weekly highs and lows.
  const allScores = [];
  scoredWeeks.forEach(w => rids.forEach(r => { if (byWeek[w][r]) allScores.push({ rid: r, week: w, pts: byWeek[w][r].points }); }));
  S.weeklyHighs = allScores.slice().sort((a, b) => b.pts - a.pts).slice(0, 10);

  // Manager Score for the season.
  const results = {}; const startSit = {}; const waiv = {}; const trade = {}; const draft = {};
  rids.forEach(r => {
    results[r] = 0.5 * st[r].winPct + 0.5 * st[r].allPlayPct;
    startSit[r] = eff[r].pct;
    waiv[r] = waivers[r].pts;
    trade[r] = tradeNet[r].net;
    draft[r] = draftVal[r];
  });
  // Dynasty drafts are scored after every season is built: the draft part is the manager's scout grade (buildModel).
  const hasDraft = picks.length > 0 && format !== 'dynasty';
  const sc = { results: scale(results), startSit: scale(startSit), waivers: scale(waiv), trades: scale(trade), draft: scale(draft) };
  S.tradeScored = valueMode;
  const W = (format === 'dynasty' && CONFIG.dynastyWeights) || CONFIG.weights;
  const wsum = W.results + W.startSit + W.waivers + W.trades + (hasDraft ? W.draft : 0);
  // League average and spread for each raw stat, kept so profiles can show the math.
  const rawSets = { results, startSit, waivers: waiv, trades: trade, draft };
  S.scoreStats = {};
  Object.keys(rawSets).forEach(k => { const xs = rids.map(r => rawSets[k][r]); S.scoreStats[k] = { mean: mean(xs), sd: sd(xs) }; });
  S.hasDraft = hasDraft;
  S.weightSum = wsum;
  const scores = {};
  rids.forEach(r => {
    let res = sc.results[r];
    let bonus = 0;
    const bonusParts = [];
    if (playoffRids.has(r) && raw.status === 'complete') { bonus += CONFIG.bonus.playoffs; bonusParts.push('playoffs +' + CONFIG.bonus.playoffs); }
    if (S.finalists.indexOf(r) >= 0 && raw.status === 'complete') { bonus += CONFIG.bonus.final; bonusParts.push('final +' + CONFIG.bonus.final); }
    if (S.champion === r) { bonus += CONFIG.bonus.title; bonusParts.push('title +' + CONFIG.bonus.title); }
    res = Math.min(100, res + bonus);
    const parts = { results: res, startSit: sc.startSit[r], waivers: sc.waivers[r], trades: sc.trades[r], draft: hasDraft ? sc.draft[r] : null };
    const total = (W.results * parts.results + W.startSit * parts.startSit + W.waivers * parts.waivers + W.trades * parts.trades + (hasDraft ? W.draft * parts.draft : 0)) / wsum;
    scores[r] = {
      total, parts, games: st[r].games,
      raw: { results: results[r], startSit: startSit[r], waivers: waiv[r], trades: trade[r], draft: draft[r] },
      scaled: { results: sc.results[r], startSit: sc.startSit[r], waivers: sc.waivers[r], trades: sc.trades[r], draft: sc.draft[r] },
      bonus, bonusParts
    };
  });
  S.scores = scores;

  // Schedule swap: this team's scores against each other team's opponents.
  const oppOf = {};
  scoredWeeks.forEach(w => {
    oppOf[w] = {};
    games.filter(g => !g.playoff && g.week === w).forEach(g => { oppOf[w][g.a] = g.b; oppOf[w][g.b] = g.a; });
  });
  const swap = {};
  rids.forEach(x => {
    const results = [];
    rids.forEach(y => {
      if (y === x) return;
      let wins = 0; let losses = 0; let ties = 0;
      scoredWeeks.forEach(w => {
        let opp = oppOf[w][y];
        if (opp == null) return;
        if (opp === x) opp = y;
        const xs = byWeek[w][x] ? byWeek[w][x].points : 0;
        const os = byWeek[w][opp] ? byWeek[w][opp].points : 0;
        if (xs > os) wins++; else if (os > xs) losses++; else ties++;
      });
      results.push({ y, wins, losses, ties });
    });
    swap[x] = results;
  });
  S.swap = swap;

  // Toilet bowl (redraft): Sleeper's losers bracket where the team that LOSES each game moves on, so its final's
  // "winner" finishes last. Checked against the scores of games already played; a consolation bracket (winners move
  // on) has no toilet bowl to lose.
  S.toiletMode = false;
  if (format !== 'dynasty' && (raw.losers || []).some(m => m.p === 1)) {
    let down = 0; let up = 0;
    (raw.losers || []).forEach(m => {
      if (m.w == null || m.l == null) return;
      const [w0, w1] = spanOf(raw, m.r); if (w1 > S.scoredThrough) return;
      let pw = 0; let pl = 0; for (let w = w0; w <= w1; w++) { pw += ((byWeek[w] || {})[m.w] || {}).points || 0; pl += ((byWeek[w] || {})[m.l] || {}).points || 0; }
      if (pw < pl) down++; else if (pw > pl) up++;
    });
    S.toiletMode = down >= up;
  }
  // Playoff odds for a season still being played.
  if (S.isCurrent && !opts.skipOdds) S.odds = simulateOdds(S, raw, byWeek, st);
  S.scoring = raw.scoring || null;
  S.oddsInput = { raw: { winners: raw.winners, playoffWeekStart: raw.playoffWeekStart, playoffSeedType: raw.playoffSeedType, roundSpans: raw.roundSpans, lastWeek: raw.lastWeek, losers: raw.losers }, st };

  return S;
}

function simulateOdds(S, raw, byWeek, st, overrides) {
  // overrides: win chances for this week's games from the player-level sim ("a-b" with a < b → chance a wins).
  const ovr = (a, b, week) => { if (!overrides || week !== S.currentWeek || a == null || b == null) return null;
    const p = overrides[a < b ? a + '-' + b : b + '-' + a]; if (p == null) return null; return Math.random() < (a < b ? p : 1 - p) ? a : b; };
  const lastReg = raw.playoffWeekStart - 1;
  const rids = S.rids;
  const scoresBy = {};
  // Only finished weeks count (not the week being played, and not weeks after an as-of date).
  rids.forEach(r => { scoresBy[r] = S.regWeeks.filter(w => w <= S.scoredThrough).map(w => byWeek[w][r] ? byWeek[w][r].points : null).filter(x => x != null); });
  const all = [].concat.apply([], rids.map(r => scoresBy[r]));
  const leagueMean = mean(all) || 110;
  const leagueSd = sd(all) || 25;
  const params = {};
  rids.forEach(r => {
    const xs = scoresBy[r];
    const n = xs.length;
    // Shrink toward the league average early in the season.
    const m = (sum(xs) + leagueMean * 3) / (n + 3);
    params[r] = { m, s: Math.max(15, n >= 3 ? sd(xs) : leagueSd) };
  });
  const future = [];
  for (let w = S.scoredThrough + 1; w <= lastReg; w++) {
    const groups = {};
    Object.values(byWeek[w] || {}).forEach(m => { if (m.matchup_id != null) (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m.roster_id); });
    Object.values(groups).forEach(g => { if (g.length === 2) future.push([g[0], g[1], w]); });
  }
  const made = {}; const top = {}; const titles = {}; const finals = {}; const byes = {}; const lasts = {}; const toilets = {};
  rids.forEach(r => { made[r] = 0; top[r] = 0; titles[r] = 0; finals[r] = 0; byes[r] = 0; lasts[r] = 0; toilets[r] = 0; });
  // First-round byes go to the top seeds when the playoff field isn't a power of two (6 teams: seeds 1–2).
  let bracketSize = 1; while (bracketSize < S.playoffTeams) bracketSize *= 2;
  const byeCount = bracketSize - S.playoffTeams;
  const N = CONFIG.simulations;
  function normal() { let u = 0; let v = 0; while (u === 0) u = Math.random(); while (v === 0) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  const play = (a, b, r) => {
    if (a == null) return b; if (b == null) return a;
    const [w0, w1] = r ? spanOf(raw, r) : [0, 0];
    let sa = 0; let sb = 0;
    for (let w = w0; w <= w1; w++) {
      const ea = w <= S.scoredThrough && byWeek[w] && byWeek[w][a]; const eb = w <= S.scoredThrough && byWeek[w] && byWeek[w][b];
      sa += ea ? ea.points || 0 : params[a].m + params[a].s * normal(); sb += eb ? eb.points || 0 : params[b].m + params[b].s * normal();
    }
    return sa > sb ? a : b;
  };
  // Standard single elimination with byes for the top seeds (6 teams: 1 and 2 get byes, 3v6 and 4v5).
  function seedOrder(size) { let o = [1]; while (o.length < size) { const n = o.length * 2; o = [].concat.apply([], o.map(x => [x, n + 1 - x])); } return o; }
  function bracketFromSeeds(seeds) {
    let size = 1; while (size < seeds.length) size *= 2;
    let field = seedOrder(size).map(k => seeds[k - 1]);
    let finalists = null; let rd = 0;
    while (field.length > 1) {
      rd++;
      if (field.length === 2) finalists = field.slice();
      const next = [];
      for (let i = 0; i < field.length; i += 2) next.push(play(field[i], field[i + 1], rd));
      field = next;
    }
    return { champ: field[0], finalists: finalists || field };
  }
  // Once the playoffs start, play out Sleeper's real bracket and keep games already decided.
  const bracketLive = S.scoredThrough >= lastReg && (raw.winners || []).some(m => typeof m.t1 === 'number');
  // Regular-season seeds (wins, then points for), used to fill bracket slots Sleeper hasn't set yet.
  const seedRank = rids.slice().sort((a, b) => (st[b].wins + st[b].ties / 2) - (st[a].wins + st[a].ties / 2) || st[b].pf - st[a].pf);
  function bracketFromSleeper() {
    const res = {};
    const matches = raw.winners.filter(m => !m.p || m.p === 1).slice().sort((a, b) => a.r - b.r || a.m - b.m);
    let champ = null; let finalists = null;
    // Sleeper leaves a bye team's next opponent blank (no t2_from) until the round before it is over.
    // Fill those slots from last round's winners that no later game points to: with re-seeding (both KSE
    // leagues) the best bye seed meets the worst seed left; without it, the best bye seed meets the winner
    // of the game whose top seed is worst (6 teams: 1 vs 4/5, 2 vs 3/6).
    const claimed = new Set();
    raw.winners.forEach(m => [m.t1_from, m.t2_from].forEach(f => { if (f && f.w != null) claimed.add(f.w); }));
    const seed = r => { const k = seedRank.indexOf(r); return k < 0 ? 99 : k; };
    const rounds = [...new Set(matches.map(m => m.r))].sort((a, b) => a - b);
    rounds.forEach(rd => {
      const inRound = matches.filter(m => m.r === rd);
      const open = [];
      const sides = inRound.map(m => {
        const side = (t, from) => (typeof t === 'number' ? t : from ? (from.w != null ? (res[from.w] || {}).w : (res[from.l] || {}).l) : null);
        const x = { m, a: side(m.t1, m.t1_from), b: side(m.t2, m.t2_from) };
        if (x.a == null && !m.t1_from && x.b != null) open.push({ x, key: 'a', known: x.b });
        if (x.b == null && !m.t2_from && x.a != null) open.push({ x, key: 'b', known: x.a });
        return x;
      });
      if (open.length) {
        const prev = matches.filter(m => m.r === rd - 1 && !m.p && !claimed.has(m.m) && res[m.m] && res[m.m].w != null);
        open.sort((p, q) => seed(p.known) - seed(q.known));
        if (raw.playoffSeedType === 1) {
          const pool = prev.map(m => res[m.m].w).sort((p, q) => seed(q) - seed(p));
          open.forEach((o, i) => { if (pool[i] != null) o.x[o.key] = pool[i]; });
        } else {
          const top = m => Math.min(seed(m.t1), seed(m.t2));
          prev.sort((p, q) => top(q) - top(p));
          open.forEach((o, i) => { if (prev[i]) o.x[o.key] = res[prev[i].m].w; });
        }
      }
      sides.forEach(({ m, a, b }) => {
        const week = spanOf(raw, m.r)[1];
        let w; if (m.w && week <= S.scoredThrough) w = m.w; else { const sp = spanOf(raw, m.r); w = (sp[0] <= S.currentWeek && S.currentWeek <= sp[1] ? ovr(a, b, S.currentWeek) : null) ?? play(a, b, m.r); }
        res[m.m] = { w, l: w === a ? b : a };
        if (m.p === 1) { champ = w; finalists = [a, b]; }
      });
    });
    return { champ, finalists: finalists || [] };
  }
  // Toilet bowl: the teams that missed the playoffs, worst seeded first (the worst get the byes), and the LOSER of each
  // game moves on; whoever is left loses the toilet bowl. Sleeper's own bracket once it's set.
  const toiletLive = S.toiletMode && S.scoredThrough >= lastReg && (raw.losers || []).some(m => typeof m.t1 === 'number');
  const loserOf = (a, b, r, week) => {
    if (a == null) return b; if (b == null) return a;
    const o = week != null ? ovr(a, b, week) : null;
    const w = o != null ? o : play(a, b, r); return w === a ? b : a;
  };
  function toiletFromSeeds(seeds) {
    let size = 1; while (size < seeds.length) size *= 2;
    let field = seedOrder(size).map(k => seeds[k - 1]); let rd = 0;
    while (field.length > 1) { rd++; const next = []; for (let i = 0; i < field.length; i += 2) next.push(loserOf(field[i], field[i + 1], rd)); field = next; }
    return field[0];
  }
  function toiletFromSleeper() {
    const matches = (raw.losers || []).filter(m => !m.p || m.p === 1).slice().sort((a, b) => a.r - b.r || a.m - b.m);
    const inB = [...new Set([].concat.apply([], (raw.losers || []).filter(m => m.r === 1).map(m => [m.t1, m.t2])).filter(x => typeof x === 'number'))];
    const seedL = r => { const k = seedRank.indexOf(r); return k < 0 ? -1 : k; };  // higher = worse record
    const claimed = new Set(); (raw.losers || []).forEach(m => [m.t1_from, m.t2_from].forEach(f => { if (f && f.w != null) claimed.add(f.w); }));
    const res = {}; let last = null;
    [...new Set(matches.map(m => m.r))].sort((a, b) => a - b).forEach(rd => {
      const open = [];
      const sides = matches.filter(m => m.r === rd).map(m => {
        const side = (t, from) => (typeof t === 'number' ? t : from ? (from.w != null ? (res[from.w] || {}).w : (res[from.l] || {}).l) : null);
        const x = { m, a: side(m.t1, m.t1_from), b: side(m.t2, m.t2_from) };
        if (x.a == null && !m.t1_from && x.b != null) open.push({ x, key: 'a', known: x.b });
        if (x.b == null && !m.t2_from && x.a != null) open.push({ x, key: 'b', known: x.a });
        return x;
      });
      if (open.length) {
        // A bye team's opponent is left blank until the round before ends: the worst bye seed meets the team moving on
        // from the game whose best-record team is worst, as in Sleeper's toilet bowl.
        const prev = matches.filter(m => m.r === rd - 1 && !m.p && !claimed.has(m.m) && res[m.m] && res[m.m].w != null);
        open.sort((p, q) => seedL(q.known) - seedL(p.known));
        const topOf = m => Math.min(seedL(m.t1), seedL(m.t2));
        prev.sort((p, q) => topOf(q) - topOf(p));
        open.forEach((o, i) => { if (prev[i]) o.x[o.key] = res[prev[i].m].w; });
      }
      sides.forEach(({ m, a, b }) => {
        const sp = spanOf(raw, m.r); let w;
        if (m.w != null && sp[1] <= S.scoredThrough) w = m.w;
        else w = loserOf(a, b, m.r, sp[0] <= S.currentWeek && S.currentWeek <= sp[1] ? S.currentWeek : null);
        res[m.m] = { w, l: w === a ? b : a };
        if (m.p === 1) last = w;
      });
    });
    return inB.length ? last : null;
  }
  for (let i = 0; i < N; i++) {
    const wins = {}; const pf = {};
    rids.forEach(r => { wins[r] = st[r].wins + st[r].ties / 2; pf[r] = st[r].pf; });
    future.forEach(([a, b, w]) => {
      const sa = params[a].m + params[a].s * normal();
      const sb = params[b].m + params[b].s * normal();
      pf[a] += sa; pf[b] += sb;
      const o = ovr(a, b, w);
      if (o != null) wins[o]++; else if (sa > sb) wins[a]++; else wins[b]++;
    });
    const order = rids.slice().sort((a, b) => wins[b] - wins[a] || pf[b] - pf[a]);
    const seeds = order.slice(0, S.playoffTeams);
    seeds.forEach(r => { made[r]++; });
    seeds.slice(0, byeCount).forEach(r => { byes[r]++; });
    top[order[0]]++;
    lasts[order[order.length - 1]]++;
    if (S.toiletMode) { const t = toiletLive ? toiletFromSleeper() : toiletFromSeeds(order.slice(S.playoffTeams).reverse()); if (t != null) toilets[t]++; }
    const out = bracketLive ? bracketFromSleeper() : bracketFromSeeds(seeds);
    if (out.champ != null) titles[out.champ]++;
    out.finalists.forEach(r => { if (r != null) finals[r]++; });
  }
  const out = {};
  rids.forEach(r => { out[r] = { playoffs: bracketLive ? (S.playoffRids.has(r) ? 1 : 0) : made[r] / N, first: top[r] / N, bye: byes[r] / N, title: titles[r] / N, final: finals[r] / N, last: lasts[r] / N, toilet: S.toiletMode ? toilets[r] / N : null }; });
  return { byRid: out, remainingWeeks: Math.max(0, lastReg - S.scoredThrough), bracketLive, byeCount };
}

// Redraft: what a traded draft pick is worth, in points above replacement. Once that draft has happened it is the
// expected value of the exact pick (the original team's slot in that round), the same number the draft grades use.
// Before then, the average expected value of that round in the latest draft. Never below 0, like players:
// a late pick that usually yields a below-replacement player is worth nothing, not less than nothing.
function pickValues(built, raws) {
  const by = {};
  built.forEach((S, i) => { by[S.season] = { S, raw: raws[i] }; });
  const latest = built.find(S => S.picks.length && S.picks.some(p => p.expected != null));
  return dp => {
    const B = by[String(dp.season)];
    if (B && B.S.picks.length) {
      const map = B.raw.slotToRoster || {};
      const slot = Object.keys(map).find(k => String(map[k]) === String(dp.orig));
      const p = slot != null ? B.S.picks.find(q => q.round === dp.round && String(q.draft_slot) === String(slot)) : null;
      if (p && p.expected != null) return { value: Math.max(0, p.expected), estimate: false, pickNo: p.pick_no };
    }
    const src = B && B.S.picks.length ? B.S : latest;
    if (!src) return null;
    const xs = src.picks.filter(q => q.round === dp.round && q.expected != null).map(q => q.expected);
    return xs.length ? { value: Math.max(0, mean(xs)), estimate: true, pickNo: null } : null;
  };
}

// Expected positional value by overall pick number, smoothed across the league's finished drafts.
// Only drafts with the same number of teams and a similar number of picks are pooled
// (a 10-team draft isn't compared with a 12-team one, nor a dynasty startup with a rookie draft).
// For a season still in progress, the curve is scaled down to the share of the regular season played.
function draftCurves(seasons) {
  const drafts = seasons.filter(S => S.picks.length);
  const curves = {};
  drafts.forEach(S => {
    const peers = drafts.filter(D => !D.isCurrent && D.rids.length === S.rids.length && Math.abs(D.picks.length - S.picks.length) <= 0.25 * S.picks.length);
    const pool = [].concat.apply([], peers.map(D => D.picks.map(p => ({ k: p.pick_no, v: p.vor }))));
    if (pool.length < 40) return;
    const full = Math.max(1, S.playoffWeekStart - 1);
    const frac = S.isCurrent ? Math.max(1, S.regWeeks.length) / full : 1;
    const memo = {};
    curves[S.season] = k => {
      if (memo[k] != null) return memo[k];
      let ws = 0; let t = 0;
      pool.forEach(q => { const d = Math.abs(q.k - k); if (d <= 8) { const w = 1 - d / 9; ws += w; t += w * q.v; } });
      return (memo[k] = ws ? (t / ws) * frac : 0);
    };
  });
  return curves;
}

// ---------- Dynasty drafts, judged over the long run ----------
// Each drafted player earns his points above a replacement-level starter at his position in every season
// since he was drafted (never below 0 in a season: sitting on a bench costs nothing). That running total is
// compared with what picks near the same slot produced after the same number of seasons in earlier drafts
// of the same kind; with too little history, with the picks around it in the same draft instead.
// ---------- Dynasty trades ----------
// A traded player is worth his value over the trade season (weeks after the trade) and the next three seasons, the
// same per-season value the rookie-draft grades use (points above a replacement-level starter at his position, never
// below 0, with elite seasons multiplied), each later season counting less (100% / 85% / 70% / 55%), judged in a
// vacuum: it doesn't matter which team he was on. A traded rookie pick keeps one fixed value: what a pick in that slot
// is expected to give over the same window, judged from this league's rookie drafts, or the round's average while the
// draft order isn't known.
function dynastyTradeValues(pre) {
  const D = CONFIG.dynTrade || {};
  const N = D.seasons || 4; const decay = D.decay != null ? D.decay : 0.15;
  const wt = i => Math.max(0, 1 - decay * i);
  const wsum = n => { let t = 0; for (let i = 0; i < n; i++) t += wt(i); return t; };
  const by = {}; pre.forEach(S => { by[S.season] = S; });
  const newest = pre.length ? Number(pre[0].season) : 0;
  const tiers = (S, pos) => { const r = S.replacement[pos]; const n = S.rids.length; const tight = !r || (r.rank - 1) <= n * 1.3;
    return (tight ? [2, 4, 8] : [3, 6, 12]).map(x => Math.max(1, Math.round(x * n / 12))); };
  const mult = (S, pid) => { const k = S.posRank[pid]; if (!k) return 1; const t = tiers(S, S.posOf(pid)); return k <= t[0] ? 2 : k <= t[1] ? 1.6 : k <= t[2] ? 1.3 : 1; };
  const restPor = (S, pid, fromWeek) => {
    let pts = 0; let gp = 0;
    S.regWeeks.forEach(w => { if (w < fromWeek) return; let x = null; Object.values(S.byWeek[w] || {}).forEach(m => { if (m.players_points && m.players_points[pid] != null) x = m.players_points[pid]; }); if (x != null && x > 0) { pts += x; gp++; } });
    return Math.max(0, pts - gp * S.replPpg(S.posOf(pid)));
  };
  const player = (season, week, pid) => {
    const Y = Number(season);
    let value = 0; let seasons = 0; const years = [];
    for (let i = 0; i < N; i++) {
      const S = by[String(Y + i)]; if (!S) break;
      const base = (i === 0 ? restPor(S, pid, week) : Math.max(0, S.aboveRepl(pid))) * mult(S, pid) * (S.kdw ? S.kdw(S.posOf(pid)) : 1);
      const v = base * wt(i);
      years.push({ season: S.season, value: v, base, partial: S.isCurrent });
      value += v; seasons++;
    }
    let pts = 0; years.forEach(y => { pts += y.base; });
    return { value, seasons, years, games: null };
  };
  // Expected 4-season value by overall rookie pick, from finished seasons of this league's rookie drafts.
  const classes = dynastyDrafts(pre).filter(C => C.kind === 'rookie' && C.graded && C.picks.length);
  const teams = pre.length ? pre[0].rids.length : 12;
  const pool = [];
  classes.forEach(C => {
    const done = C.years - (C.S && Number(C.season) + C.years - 1 === newest && pre[0].isCurrent ? 1 : 0);
    const n = Math.min(N, done);
    if (n < 1) return;
    C.picks.forEach(p => { let t = 0; for (let i = 0; i < n; i++) t += wt(i) * (p.byYear[i] || 0); pool.push({ at: p.pick_no, v: t * wsum(N) / wsum(n) }); });
  });
  const used = new Set(classes.map(C => C.season)).size;
  const maxPick = Math.max(teams * 3, ...classes.map(C => C.picks.length));
  // Starting chart, used until the league has its own rookie history and blended out as that history builds up
  // (2 finished classes = 40% the league's own, 4 = 57%, 8 = 73%). It comes from real NFL rookies (2017-2025) in a
  // simulated 12-team superflex PPR league: the 4-season value of each overall pick, averaged over five leagues.
  const PRIOR = [184, 177, 170, 163, 156, 149, 142, 134, 125, 116, 107, 99, 92, 85, 79, 74, 68, 63, 59, 57, 54, 51, 47, 44,
    41, 38, 35, 33, 31, 29, 27, 25, 23, 22, 22, 21];
  const prior = k => { const x = (k - 1) * 12 / teams + 1; if (x <= PRIOR.length) { const i = Math.floor(x); const f = x - i;
    return i >= PRIOR.length ? PRIOR[PRIOR.length - 1] : PRIOR[i - 1] * (1 - f) + PRIOR[i] * f; }
    return PRIOR[PRIOR.length - 1] * Math.exp(-(x - PRIOR.length) / 12); };
  const win = Math.max(3, Math.round(teams * 0.75));
  const trust = used / (used + 3);
  const vals = [];
  for (let k = 1; k <= maxPick; k++) {
    let ws = 0; let t = 0;
    pool.forEach(q => { const d = Math.abs(q.at - k); if (d <= win) { const w = 1 - d / (win + 1); ws += w; t += w * q.v; } });
    vals.push(ws ? trust * (t / ws) + (1 - trust) * prior(k) : prior(k));
  }
  const smooth = nonIncreasing(vals);
  const curve = k => Math.max(0, k <= smooth.length ? smooth[Math.max(1, k) - 1] : prior(k));
  const roundAvg = rd => { let t = 0; for (let s = 1; s <= teams; s++) t += curve((rd - 1) * teams + s); return t / teams; };
  const pick = dp => {
    const S = by[String(dp.season)];
    const dr = S && (S.drafts || []).find(x => x.kind === 'rookie' && (x.picks || []).length);
    if (dr && dr.slotToRoster) {
      const slot = Object.keys(dr.slotToRoster).find(k => String(dr.slotToRoster[k]) === String(dp.orig));
      const p = slot != null ? dr.picks.find(q => q.round === dp.round && String(q.draft_slot) === String(slot)) : null;
      if (p) return { value: curve(p.pick_no), estimate: false, pickNo: p.pick_no, slotLabel: dp.round + '.' + String(Number(slot)).padStart(2, '0') };
    }
    return { value: roundAvg(dp.round), estimate: true, pickNo: null, slotLabel: null };
  };
  const yearsIn = season => Math.min(N, newest - Number(season) + 1);
  // The window is complete once its last season is finished.
  const windowDone = season => newest - Number(season) + 1 > N || (newest - Number(season) + 1 === N && !(pre[0] && pre[0].isCurrent));
  return { player, pick, yearsIn, windowDone, N };
}

// Startup history: what a startup pick was worth (the draft grades' Total) after 1-8 seasons, by overall pick in a
// 12-team superflex PPR league. Built from real NFL players (2016 startups) across eight simulated leagues, averaged and
// smoothed. Pick numbers are scaled to the league's size; a season still in progress counts for the share played.
const STARTUP_PTS = [1, 2, 3, 4, 6, 8, 10, 12, 15, 18, 24, 30, 36, 48, 60, 72, 96, 120, 144, 180, 216, 264];
const STARTUP_HISTORY = [
  [103, 103, 102, 102, 96, 90, 88, 81, 71, 68, 62, 58, 58, 58, 58, 57, 36, 23, 20, 17, 8, 3],
  [227, 227, 226, 226, 216, 199, 197, 192, 173, 166, 138, 107, 99, 87, 87, 86, 59, 43, 35, 29, 17, 7],
  [317, 317, 315, 315, 305, 282, 275, 263, 241, 228, 186, 138, 126, 110, 110, 110, 94, 70, 51, 44, 21, 15],
  [361, 361, 361, 361, 357, 333, 328, 316, 288, 268, 217, 164, 148, 128, 128, 128, 106, 89, 57, 48, 22, 17],
  [398, 398, 398, 398, 398, 372, 367, 355, 321, 294, 237, 178, 161, 149, 149, 149, 118, 101, 67, 54, 24, 20],
  [409, 409, 409, 409, 409, 383, 378, 366, 333, 307, 251, 193, 173, 160, 160, 160, 124, 108, 75, 56, 25, 21],
  [413, 413, 413, 413, 413, 388, 384, 373, 338, 313, 258, 201, 179, 170, 170, 170, 128, 114, 80, 56, 26, 23],
  [438, 438, 438, 438, 436, 408, 402, 388, 348, 319, 263, 206, 184, 175, 175, 175, 130, 115, 81, 56, 27, 25]];
function startupHistory(pick, teams, seasons, frac) {
  const x = (pick - 1) * 12 / (teams || 12) + 1;
  const at = row => {
    const P = STARTUP_PTS;
    if (x >= P[P.length - 1]) return row[row.length - 1] * Math.exp(-(x - P[P.length - 1]) / 60);
    let i = 0; while (P[i + 1] < x) i++;
    const f = (x - P[i]) / (P[i + 1] - P[i]);
    return row[i] * (1 - f) + row[i + 1] * f;
  };
  const k = Math.max(1, Math.min(STARTUP_HISTORY.length, seasons));
  const full = at(STARTUP_HISTORY[k - 1]);
  if (frac >= 1 || seasons > STARTUP_HISTORY.length) return full;
  const prev = k > 1 ? at(STARTUP_HISTORY[k - 2]) : 0;
  return prev + (full - prev) * frac;
}

export function dynastyDrafts(seasons) {
  const bySeason = {}; seasons.forEach(S => { bySeason[S.season] = S; });
  const newest = seasons.length ? Number(seasons[0].season) : 0;
  // Elite seasons count extra: ×2 for a top-3 finish at the position, ×1.6 top 6, ×1.3 top 12 (12-team league,
  // scaled to league size). Positions with only about one starter per team (TE, QB in 1-QB) use top 2 / 4 / 8.
  const tiersFor = (S, pos) => {
    const r = S.replacement[pos]; const n = S.rids.length;
    const tight = !r || (r.rank - 1) <= n * 1.3;
    return (tight ? [2, 4, 8] : [3, 6, 12]).map(x => Math.max(1, Math.round(x * n / 12)));
  };
  const seasonOk = S => !S.isCurrent || S.regWeeks.length >= 6;
  const tierMult = (S, pid) => {
    const k = S.posRank[pid]; if (!k) return 1;
    const t = tiersFor(S, S.posOf(pid));
    return k <= t[0] ? 2 : k <= t[1] ? 1.6 : k <= t[2] ? 1.3 : 1;
  };
  const isElite = (S, pid) => { const k = S.posRank[pid]; return !!(k && seasonOk(S) && k <= tiersFor(S, S.posOf(pid))[1]); };
  const yearValue = (S, pid) => Math.max(0, S.aboveRepl(pid)) * tierMult(S, pid);
  // Longevity with diminishing returns: best season 100%, then 90%, 80%, 70%, and 60% for every season after.
  const DIM = [1, 0.9, 0.8, 0.7];
  const careerValue = xs => xs.slice().sort((a, b) => b - a).reduce((t, v, i) => t + v * (DIM[i] != null ? DIM[i] : 0.6), 0);
  const isHit = (S, pid) => { const pos = S.posOf(pid); const r = S.replacement[pos]; const k = S.posRank[pid];
    return !!(r && k && k < r.rank && (!S.isCurrent || S.regWeeks.length >= 6)); };
  const starterPtsFor = (S, owner, pid) => {
    const rid = S.rids.find(x => S.ownerOf[x] === owner); if (rid == null) return 0;
    let t = 0; S.regWeeks.forEach(w => { const e = S.byWeek[w] && S.byWeek[w][rid]; if (e && e.starters.indexOf(pid) >= 0) t += e.players_points[pid] || 0; }); return t;
  };
  const classes = [];
  seasons.slice().reverse().forEach(S => (S.drafts || []).forEach(dr => {
    const Y = Number(S.season);
    const years = []; for (let y = Y; y <= newest; y++) if (bySeason[String(y)]) years.push(bySeason[String(y)]);
    const n = S.rids.length;
    const picks = dr.picks.filter(p => p.player_id).map(p => {
      const owner = S.ownerOf[p.roster_id];
      const byYear = years.map(Sy => yearValue(Sy, p.player_id));
      const hitYears = years.filter(Sy => isHit(Sy, p.player_id)).map(Sy => Sy.season);
      const eliteYears = years.filter(Sy => isElite(Sy, p.player_id)).map(Sy => Sy.season);
      return { ...p, owner, slot: ((p.pick_no - 1) % n) + 1, pos: p.pos || S.posOf(p.player_id), byYear, total: careerValue(byYear), eliteYears, elite: eliteYears.length > 0,
        hit: hitYears.length > 0, hitYears, mgrPts: years.reduce((t, Sy) => t + starterPtsFor(Sy, owner, p.player_id), 0),
        bestFinish: years.map(Sy => Sy.posRank[p.player_id]).filter(Boolean).sort((a, b) => a - b)[0] || null };
    });
    // Was the player later traded away by the manager who drafted him? Kept value is measured like the trade grades:
    // his value (Total) if the drafter kept him; if not, his value in the seasons before the trade (the trade season
    // by the share of its regular-season weeks played first) plus the drafter's share of what came back, valued the way
    // that trade was graded. His share follows his part of what the drafter sent, so a throw-in gets little credit.
    picks.forEach(p => {
      for (const Sy of years) {
        const t = (Sy.trades || []).slice().sort((a, b) => a.created - b.created).find(tr => tr.sides.some(sd => Sy.ownerOf[sd.rid] === p.owner && sd.sent.some(g => g.pid === p.player_id)));
        if (!t) continue;
        const mine = t.sides.find(sd => Sy.ownerOf[sd.rid] === p.owner);
        const to = t.sides.find(sd => sd.got.some(g => g.pid === p.player_id));
        const me = mine.sent.find(g => g.pid === p.player_id);
        const share = mine.valueOut > 0 && me && me.value != null ? me.value / mine.valueOut : (mine.sent.length ? 1 / mine.sent.length : 1);
        // Seasons with the drafter: full seasons before the trade, plus the part of the trade season before it.
        const k = years.indexOf(Sy);
        const reg = Math.max(1, (Sy.playoffWeekStart || 15) - 1);
        const before = p.byYear.slice(0, k).concat([(p.byYear[k] || 0) * Math.min(1, Math.max(0, (t.week - 1) / reg))]);
        p.traded = { season: Sy.season, week: t.week, trade: t, toOwner: to ? Sy.ownerOf[to.rid] : null,
          beforeValue: careerValue(before), returnValue: (mine.valueIn || 0) * share,
          gotNames: mine.got.map(g => g.pid), picksBack: (mine.picks || []).length };
        break;
      }
      p.keptValue = p.traded ? p.traded.beforeValue + p.traded.returnValue : p.total;
    });
    classes.push({ season: S.season, S, kind: dr.kind, draftId: dr.draftId, rounds: dr.rounds, teams: n, years: years.length, graded: dr.kind !== 'supplemental', picks });
  }));
  // Expected value for a slot after k seasons, from older drafts of the same kind and size.
  classes.forEach(C => {
    if (!C.graded || !C.picks.length) return;
    const k = C.years;
    const peers = classes.filter(D => D !== C && D.kind === C.kind && D.teams === C.teams && D.years > k && D.picks.length);
    // If this draft's latest season is still being played, older drafts only get that share of their k-th season.
    const last = seasons[0];
    const frac = last && last.isCurrent && Number(C.season) + k - 1 === Number(last.season) ? Math.max(1, last.regWeeks.length) / Math.max(1, last.playoffWeekStart - 1) : 1;
    const cumK = p => careerValue(p.byYear.slice(0, k - 1).concat([(p.byYear[k - 1] || 0) * frac]));
    const pool = peers.length >= 2 ? [].concat.apply([], peers.map(D => D.picks.map(p => ({ at: p.pick_no, v: cumK(p) })))) : null;
    C.basis = pool ? 'history' : 'class';
    const win = Math.max(3, Math.round(C.teams * (pool ? 0.75 : 1)));
    C.picks.forEach(p => {
      const src = pool || C.picks.map(q => ({ at: q.pick_no, v: q.total }));
      let ws = 0; let t = 0;
      src.forEach(q => { const dd = Math.abs(q.at - p.pick_no); if (dd <= win) { const w = 1 - dd / (win + 1); ws += w; t += w * q.v; } });
      p.expected = ws ? t / ws : 0;
    });
    // Blend with a standard rookie-draft curve (value falling off smoothly by pick), trusting the league's own
    // history more as it builds up: 2 older drafts = 40% history, 4 = 57%, 8 = 73%. Within one draft: 50/50.
    const src0 = pool || C.picks.map(q => ({ at: q.pick_no, v: q.total }));
    // Rookie drafts use the standard drop-off. A startup uses a historical curve instead (STARTUP_HISTORY): what each
    // startup pick was worth after the same number of seasons, from real NFL players in a 12-team superflex PPR league.
    const lam = Math.max(4, C.teams * 1.2);
    const shape = k => Math.exp(-(k - 1) / lam);
    const level = mean(src0.map(q => q.v)) / (mean(src0.map(q => shape(q.at))) || 1);
    const trust = pool ? peers.length / (peers.length + 3) : 0.5;
    C.trust = trust;
    const standard = C.kind === 'startup' ? (at => startupHistory(at, C.teams, k, frac)) : (at => level * shape(at));
    C.picks.forEach(p => { p.expected = trust * p.expected + (1 - trust) * standard(p.pick_no); });
    smoothBySlot(C.picks);
    // Against the picks around it in the same draft, the picks already average out; against history, a strong or
    // weak class should show, so no re-centering (a player with nothing to show is never above his slot).
    const offset = 0;
    const lastRound = C.picks.reduce((mx, p) => Math.max(mx, p.round), 1);
    const missW = rd => (lastRound <= 1 ? 1 : 1.5 - 1.1 * (rd - 1) / (lastRound - 1));
    C.picks.forEach(p => { p.expected += offset; p.raw = p.total - p.expected; p.value = p.raw < 0 ? p.raw * missW(p.round) : p.raw; });
    const z = xs => { const mu = mean(xs); const s = sd(xs) || 1; return x => (x - mu) / s; };
    const pz = z(C.picks.map(p => p.value));
    C.picks.forEach(p => { p.z = pz(p.value); });
    const teams = C.S.rids.map(r => { const ps = C.picks.filter(p => p.roster_id === r);
      return { r, owner: C.S.ownerOf[r], picks: ps, value: ps.reduce((t, p) => t + p.value, 0), hits: ps.filter(p => p.hit).length }; }).filter(t => t.picks.length);
    const tz = z(teams.map(t => t.value));
    teams.forEach(t => { t.z = tz(t.value); });
    C.teams_ = teams.sort((a, b) => b.value - a.value);
  });
  // The same yardsticks, for player pages: one season's value and a career total.
  classes.yearValue = (S, pid) => yearValue(S, pid); classes.tierMult = tierMult; classes.careerValue = careerValue; classes.isElite = (S, pid) => isElite(S, pid); classes.isHit = (S, pid) => isHit(S, pid);
  return classes;
}

// ---------- Scout grade (dynasty): 0–100 for rookie drafting ----------
// Value per pick (vs. slot) 60%, hit rate 25%, elite rate 15%, each scaled so the league average is 50 and one
// standard deviation is 20. Young picks count less (40% in year 1, 70% in year 2, full from year 3), and with few
// picks the grade is pulled toward 50: final = 50 + (raw − 50) × weight ÷ (weight + 4).
export function scoutGrades(classes) {
  const rookie = (classes || []).filter(C => C.kind === 'rookie' && C.teams_);
  const mat = C => (C.years <= 1 ? 0.4 : C.years === 2 ? 0.7 : 1);
  const by = {};
  rookie.forEach(C => C.picks.forEach(p => {
    const w = mat(C);
    const x = by[p.owner] = by[p.owner] || { id: p.owner, W: 0, val: 0, hit: 0, elite: 0, picks: 0 };
    x.W += w; x.val += w * p.value; x.hit += w * (p.hit ? 1 : 0); x.elite += w * (p.elite ? 1 : 0); x.picks++;
  }));
  const list = Object.values(by).filter(x => x.W > 0);
  list.forEach(x => { x.valPer = x.val / x.W; x.hitRate = x.hit / x.W; x.eliteRate = x.elite / x.W; });
  ['valPer', 'hitRate', 'eliteRate'].forEach(k => {
    const xs = list.map(x => x[k]); const mu = mean(xs); const s = sd(xs);
    list.forEach(x => { x['s_' + k] = Math.max(0, Math.min(100, 50 + 20 * (s > 0 ? (x[k] - mu) / s : 0))); x['avg_' + k] = mu; });
  });
  list.forEach(x => {
    x.raw = 0.6 * x.s_valPer + 0.25 * x.s_hitRate + 0.15 * x.s_eliteRate;
    x.shrink = x.W / (x.W + 4);
    x.score = 50 + (x.raw - 50) * x.shrink;
  });
  const out = {}; list.forEach(x => { out[x.id] = x; });
  return out;
}

export function buildModel(data, format) {
  const players = data.players;
  // data.seasons is newest first, so the seasons after season i are 0..i-1 (oldest first).
  const build = opts => data.seasons.map((raw, i) => buildSeason(raw, players, i === 0, data.seasons.slice(0, i).reverse(), format || 'redraft', opts));
  // Two passes: the first works out every pick's positional value, which the slot curves are built from.
  const curves = draftCurves(build({ skipOdds: true }));
  // Redraft trades with draft picks need each pick's expected value, which needs the slot curves: one more pass.
  const hasPickTrades = (format || 'redraft') !== 'dynasty' && data.seasons.some(raw => (raw.transactions || []).some(t => t.type === 'trade' && (t.picks || []).length));
  const pickValue = hasPickTrades ? pickValues(build({ skipOdds: true, curves }), data.seasons) : null;
  // Dynasty trades: values over several seasons need every season built first (one quick pass without odds).
  const dynTrade = (format || 'redraft') === 'dynasty' ? dynastyTradeValues(build({ skipOdds: true, curves })) : null;
  const seasons = build({ curves, pickValue, dynTrade });
  // Dynasty: the draft part of every season's Manager Score is the manager's scout grade (their rookie drafts,
  // career-long); a manager with no graded rookie picks yet gets a neutral 50.
  const dynDrafts = format === 'dynasty' ? dynastyDrafts(seasons) : [];
  const scout = scoutGrades(dynDrafts);
  if (format === 'dynasty' && Object.keys(scout).length) {
    const W = CONFIG.dynastyWeights || CONFIG.weights;
    seasons.forEach(S => {
      S.hasDraft = true; S.draftIsScout = true;
      S.weightSum = W.results + W.startSit + W.waivers + W.trades + W.draft;
      const vals = S.rids.map(r => (scout[S.ownerOf[r]] ? scout[S.ownerOf[r]].score : 50));
      S.scoreStats.draft = { mean: mean(vals), sd: sd(vals) };
      S.rids.forEach((r, i) => {
        const sc = S.scores[r]; const v = vals[i];
        sc.parts.draft = v; sc.raw.draft = v; sc.scaled.draft = v;
        sc.total = (W.results * sc.parts.results + W.startSit * sc.parts.startSit + W.waivers * sc.parts.waivers + W.trades * sc.parts.trades + W.draft * v) / S.weightSum;
      });
    });
  }
  const managers = {};
  data.seasons.forEach(raw => {
    raw.rosters.forEach(r => {
      const id = r.owner_id || ('roster-' + raw.season + '-' + r.roster_id);
      const u = raw.users.find(x => x.user_id === r.owner_id);
      if (!managers[id]) managers[id] = { id, name: u ? u.display_name : 'Team ' + r.roster_id, avatar: u && u.avatar, teamNames: [], seasons: [], claims: [] };
      if (u && u.team_name && managers[id].teamNames.indexOf(u.team_name) < 0) managers[id].teamNames.push(u.team_name);
      managers[id].seasons.push(raw.season);
      // Rosters Sleeper lost the owner of: how this one was matched (see fillOwners in data.js), or unmatched.
      if (!r.owner_id || r.ownerSource) managers[id].claims.push({ season: raw.season, leagueId: raw.leagueId, rid: r.roster_id, source: r.ownerSource || null, moves: r.ownerMoves || null });
    });
  });
  const nameOf = id => (managers[id] ? managers[id].name : 'Unknown');
  const playerName = pid => (players[pid] ? players[pid][0] : pid);
  const playerPos = pid => (players[pid] ? players[pid][1] : '');
  const playerTeam = pid => (players[pid] ? players[pid][2] || null : null);
  const playerInj = pid => (players[pid] ? players[pid][3] || null : null);

  // Career totals per manager.
  const career = {};
  Object.keys(managers).forEach(id => {
    career[id] = { id, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0, maxPf: 0, allPlay: 0, allPlayGames: 0, games: 0, titles: 0, finals: 0, playoffs: 0, lastPlaces: 0,
      luck: 0, regPts: 0, regGames: 0, poPts: 0, poGames: 0, scoreWeighted: 0, scoreGames: 0,
      parts: { results: 0, startSit: 0, waivers: 0, trades: 0, draft: 0 }, draftGames: 0,
      tradeNet: 0, trades: 0, waiverPts: 0, benchLeft: 0, effActual: 0, effOptimal: 0, bySeason: [] };
  });
  seasons.forEach(S => {
    S.rids.forEach(r => {
      const id = S.ownerOf[r];
      const c = career[id];
      const s = S.st[r];
      c.wins += s.wins; c.losses += s.losses; c.ties += s.ties; c.pf += s.pf; c.pa += s.pa; c.games += s.games;
      c.maxPf += s.maxPf; c.allPlay += s.allPlay; c.allPlayGames += s.allPlayGames;
      c.luck += s.luck; c.regPts += s.pf; c.regGames += s.games;
      if (S.champion === r) c.titles++;
      if (S.status === 'complete' && S.finalists.indexOf(r) >= 0) c.finals++;
      if (S.status === 'complete' && S.playoffRids.has(r)) c.playoffs++;
      if (S.lastPlace === r) c.lastPlaces++;
      const sc = S.scores[r];
      const g = Math.max(1, sc.games);
      c.scoreWeighted += sc.total * g; c.scoreGames += g;
      ['results', 'startSit', 'waivers', 'trades'].forEach(k => { c.parts[k] += sc.parts[k] * g; });
      if (sc.parts.draft != null) { c.parts.draft += sc.parts.draft * g; c.draftGames += g; }
      c.tradeNet += S.tradeNet[r].net; c.trades += S.tradeNet[r].count;
      c.waiverPts += S.waivers[r].pts;
      c.benchLeft += S.efficiency[r].benchLeft; c.effActual += S.efficiency[r].actual; c.effOptimal += S.efficiency[r].optimal;
      c.bySeason.push({ season: S.season, rid: r, score: sc.total, rank: s.rank, wins: s.wins, losses: s.losses, ties: s.ties,
        champion: S.champion === r, runnerUp: S.runnerUp === r, last: S.lastPlace === r, current: S.isCurrent });
    });
    S.games.filter(g => g.playoff).forEach(g => {
      [[g.a, g.ap], [g.b, g.bp]].forEach(([r, p]) => { const c = career[S.ownerOf[r]]; c.poPts += p; c.poGames++; });
    });
  });
  Object.values(career).forEach(c => {
    c.score = c.scoreGames ? c.scoreWeighted / c.scoreGames : 0;
    ['results', 'startSit', 'waivers', 'trades'].forEach(k => { c.parts[k] = c.scoreGames ? c.parts[k] / c.scoreGames : 0; });
    c.parts.draft = c.draftGames ? c.parts.draft / c.draftGames : null;
    c.winPct = c.games ? (c.wins + c.ties / 2) / c.games : 0;
    c.allPlayPct = c.allPlayGames ? c.allPlay / c.allPlayGames : 0;
    c.ppg = c.regGames ? c.regPts / c.regGames : 0;
    c.poPpg = c.poGames ? c.poPts / c.poGames : null;
    c.clutch = c.poPpg != null && c.ppg ? c.poPpg / c.ppg - 1 : null;
    c.effPct = c.effOptimal ? c.effActual / c.effOptimal : 0;
  });
  const leaderboard = Object.values(career).filter(c => c.games > 0).sort((a, b) => b.score - a.score);

  // Every game, all seasons.
  const allGames = [].concat.apply([], seasons.map(S => S.games.map(g => ({ ...g, ao: S.ownerOf[g.a], bo: S.ownerOf[g.b] }))));
  const newest = seasons.length ? seasons[0].season : null;

  // Single-game and streak records.
  // "New record" only while the record was set in the latest finished week; it drops off once the next week is played.
  const lastWeek = seasons.length ? seasons[0].scoredThrough : null;
  const isFresh = (season, week) => season === newest && week != null && week === lastWeek;
  const rec = (label, value, fmt, who, season, week, detail, endWeek) => ({ label, value, display: fmt(value), who, season, week, detail, isNew: isFresh(season, week != null ? week : endWeek) });
  const pts = x => round2(x).toFixed(2).replace(/\.?0+$/, '') ;
  const records = [];
  if (allGames.length) {
    const flat = [].concat.apply([], allGames.map(g => [
      { o: g.ao, p: g.ap, op: g.bp, oo: g.bo, g }, { o: g.bo, p: g.bp, op: g.ap, oo: g.ao, g }
    ]));
    const hi = flat.slice().sort((a, b) => b.p - a.p)[0];
    const lo = flat.filter(x => x.p > 0 && !x.g.playoff).sort((a, b) => a.p - b.p)[0];
    const blow = allGames.slice().sort((a, b) => Math.abs(b.ap - b.bp) - Math.abs(a.ap - a.bp))[0];
    const close = allGames.filter(g => g.ap !== g.bp).sort((a, b) => Math.abs(a.ap - a.bp) - Math.abs(b.ap - b.bp))[0];
    const lossHi = flat.filter(x => x.p < x.op).sort((a, b) => b.p - a.p)[0];
    const winLo = flat.filter(x => x.p > x.op).sort((a, b) => a.p - b.p)[0];
    const winner = g => (g.ap > g.bp ? g.ao : g.bo);
    const loser = g => (g.ap > g.bp ? g.bo : g.ao);
    // owner = a manager in that game, so the page can open it.
    records.push({ ...rec('Highest score', hi.p, pts, nameOf(hi.o), hi.g.season, hi.g.week), owner: hi.o });
    if (lo) records.push({ ...rec('Lowest score', lo.p, pts, nameOf(lo.o), lo.g.season, lo.g.week), owner: lo.o });
    records.push({ ...rec('Biggest blowout', Math.abs(blow.ap - blow.bp), x => '+' + pts(x), nameOf(winner(blow)) + ' over ' + nameOf(loser(blow)), blow.season, blow.week), owner: winner(blow) });
    if (close) records.push({ ...rec('Closest game', Math.abs(close.ap - close.bp), pts, nameOf(winner(close)) + ' over ' + nameOf(loser(close)), close.season, close.week), owner: winner(close) });
    // Streaks within a regular season.
    let bestW = null; let bestL = null;
    seasons.forEach(S => {
      S.rids.forEach(r => {
        const seq = S.games.filter(g => !g.playoff && (g.a === r || g.b === r)).sort((a, b) => a.week - b.week)
          .map(g => { const mine = g.a === r ? g.ap : g.bp; const theirs = g.a === r ? g.bp : g.ap; return { w: g.week, res: mine > theirs ? 'W' : mine < theirs ? 'L' : 'T' }; });
        ['W', 'L'].forEach(kind => {
          let run = 0; let start = 0;
          seq.forEach((x, i) => {
            if (x.res === kind) { if (run === 0) start = x.w; run++; } else run = 0;
            const cur = { n: run, o: S.ownerOf[r], season: S.season, from: start, to: x.w };
            if (run > 0) {
              if (kind === 'W' && (!bestW || run > bestW.n)) bestW = cur;
              if (kind === 'L' && (!bestL || run > bestL.n)) bestL = cur;
            }
          });
        });
      });
    });
    if (bestW) records.push(rec('Longest win streak', bestW.n, String, nameOf(bestW.o), bestW.season, null, 'Weeks ' + bestW.from + '–' + bestW.to, bestW.to));
    if (bestL) records.push(rec('Longest losing streak', bestL.n, String, nameOf(bestL.o), bestL.season, null, 'Weeks ' + bestL.from + '–' + bestL.to, bestL.to));
    if (lossHi) records.push({ ...rec('Most pts in a loss', lossHi.p, pts, nameOf(lossHi.o), lossHi.g.season, lossHi.g.week), owner: lossHi.o });
    if (winLo) records.push({ ...rec('Fewest pts in a win', winLo.p, pts, nameOf(winLo.o), winLo.g.season, winLo.g.week), owner: winLo.o });
  }

  // Head-to-head.
  const h2h = {};
  allGames.forEach(g => {
    const k = [g.ao, g.bo].sort().join('|');
    const x = h2h[k] = h2h[k] || { a: [g.ao, g.bo].sort()[0], b: [g.ao, g.bo].sort()[1], aw: 0, bw: 0, t: 0, margin: 0, games: 0, playoff: 0, list: [] };
    const aPts = g.ao === x.a ? g.ap : g.bp;
    const bPts = g.ao === x.a ? g.bp : g.ap;
    if (aPts > bPts) x.aw++; else if (bPts > aPts) x.bw++; else x.t++;
    x.margin += Math.abs(aPts - bPts); x.games++; if (g.playoff) x.playoff++;
    x.list.push({ season: g.season, week: g.week, aPts, bPts, playoff: g.playoff });
  });
  const h2hRecord = (p, q) => {
    const k = [p, q].sort().join('|');
    const x = h2h[k];
    if (!x) return { w: 0, l: 0, t: 0, games: 0, margin: 0, playoff: 0, list: [] };
    const mine = x.a === p;
    return { w: mine ? x.aw : x.bw, l: mine ? x.bw : x.aw, t: x.t, games: x.games, margin: x.games ? x.margin / x.games : 0, playoff: x.playoff,
      list: x.list.map(m => ({ season: m.season, week: m.week, mine: mine ? m.aPts : m.bPts, theirs: mine ? m.bPts : m.aPts, playoff: m.playoff })) };
  };
  const rivalry = Object.values(h2h).filter(x => x.games >= 3)
    .sort((p, q) => (q.games - Math.abs(q.aw - q.bw) * 1.5 + q.playoff) - (p.games - Math.abs(p.aw - p.bw) * 1.5 + p.playoff))[0] || null;

  // Every trade, all seasons, with owner ids.
  // Trade grades: each side's net against every trade side in this league's history.
  // A = one of the most lopsided wins, C = about even, F = one of the worst losses.
  const tradeSides = [].concat.apply([], seasons.map(S => [].concat.apply([], S.trades.map(t => t.sides))));
  if (tradeSides.length) {
    const nets = tradeSides.map(x => x.net); const mu = mean(nets); const spread = sd(nets) || 1;
    tradeSides.forEach(x => { x.z = (x.net - mu) / spread; x.grade = x.z >= 1 ? 'A' : x.z >= 0.33 ? 'B' : x.z >= -0.33 ? 'C' : x.z >= -1 ? 'D' : 'F'; });
  }
  const allTrades = [].concat.apply([], seasons.map(S => S.trades.map(t => ({ ...t, sides: t.sides.map(s => ({ ...s, owner: S.ownerOf[s.rid] })) }))));
  let heist = null;
  allTrades.forEach(t => t.sides.forEach(s => { if (!heist || s.net > heist.side.net) heist = { trade: t, side: s }; }));

  // Schedule swap, career.
  const swapCareer = {};
  Object.keys(career).forEach(id => { swapCareer[id] = { actualW: 0, actualL: 0, actualT: 0, avgW: 0, avgL: 0, bestW: 0, bestL: 0, worstW: 0, worstL: 0 }; });
  seasons.forEach(S => {
    S.rids.forEach(r => {
      const x = swapCareer[S.ownerOf[r]];
      const s = S.st[r];
      x.actualW += s.wins; x.actualL += s.losses; x.actualT += s.ties;
      const list = S.swap[r];
      if (!list.length) return;
      x.avgW += mean(list.map(v => v.wins)); x.avgL += mean(list.map(v => v.losses));
      const best = list.slice().sort((a, b) => b.wins - a.wins)[0];
      const worst = list.slice().sort((a, b) => a.wins - b.wins)[0];
      x.bestW += best.wins; x.bestL += best.losses; x.worstW += worst.wins; x.worstL += worst.losses;
    });
  });

  return {
    seasons, managers, career, leaderboard, records, h2h, h2hRecord, rivalry, allTrades, heist, swapCareer,
    nameOf, playerName, playerPos, playerTeam, playerInj, newest,
    dynDrafts, scout
  };
}
