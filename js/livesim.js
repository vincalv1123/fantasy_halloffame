// Win chances for this week's matchups, player by player.
// Each starter still to play gets a random score around his own numbers: recent form (last 4 healthy games played)
// blended with his season average, scaled by how many fantasy points his opponent's defense allows to his position
// (shrunk halfway toward average), then blended with Sleeper's projection for the week (his own games count for
// less early in the season: about 8% after one game, up to 50/50 after six). Questionable players
// can sit; teammates rise and fall together. In the playoffs it runs live: finished players are locked in and
// players in progress only have their remaining share of the game simulated (game clock from ESPN's scoreboard).
import { cacheGet, cacheSet } from './data.js?v=202701012000';

const API = 'https://api.sleeper.app/v1';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ESPN_TO_SLEEPER = { WSH: 'WAS' };
const POS = ['qb', 'rb', 'wr', 'te'];
const RHO = 0.3;
const SIMS = 20000;
const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sdev = xs => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) * (x - m)))); };
const median = xs => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const normal = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

// Finished weeks of player stats are saved in the browser, so each is downloaded once.
const statMem = {};
async function weekStats(season, w) {
  const k = season + ':' + w;
  if (statMem[k]) return statMem[k];
  let d = await cacheGet('pstats:' + k);
  if (!d) {
    const r = await fetch(`${API}/stats/nfl/regular/${season}/${w}`);
    d = r.ok ? await r.json() : {};
    if (d && Object.keys(d).length) await cacheSet('pstats:' + k, d);
  }
  return (statMem[k] = d || {});
}
const projMem = {};
async function projections(season, w) {
  const k = season + ':' + w;
  if (projMem[k] && Date.now() - projMem[k].at < 30 * 60 * 1000) return projMem[k].d;
  let d = {};
  try { const r = await fetch(`${API}/projections/nfl/regular/${season}/${w}`); if (r.ok) d = await r.json(); } catch (e) { /* none */ }
  projMem[k] = { at: Date.now(), d };
  return d;
}
// Opponents and game clock. If ESPN can't be reached, matchups are skipped and a player with points counts as done.
async function schedule(season, w) {
  try {
    const r = await fetch(`${ESPN}?seasontype=2&week=${w}&dates=${season}`);
    if (!r.ok) return null;
    const j = await r.json(); const out = {};
    (j.events || []).forEach(ev => {
      const c = ev.competitions && ev.competitions[0]; if (!c) return;
      const teams = (c.competitors || []).map(x => ESPN_TO_SLEEPER[x.team.abbreviation] || x.team.abbreviation);
      const s = ev.status || c.status || {}; const state = s.type && s.type.state;
      let left = 1;
      if (state === 'post') left = 0;
      else if (state === 'in') {
        const per = s.period || 1; const [mm, ss] = String(s.displayClock || '15:00').split(':').map(Number);
        left = per > 4 ? 0.03 : Math.max(0.02, ((4 - per) * 15 + (mm || 0) + (ss || 0) / 60) / 60);
      }
      teams.forEach((t, i) => { out[t] = { opp: teams[1 - i], left, state }; });
    });
    return out;
  } catch (e) { return null; }
}

// live = true: lock in what's been scored and simulate only what's left. false: a pregame chance for the week.
// opts.asOf: a past week (no injury chances: the lineup shows who played). opts.scoring: fallback scoring settings.
export async function winChances(S, M, week, live, opts = {}) {
  const scoring = S.scoring || opts.scoring;
  if (!scoring) return null;
  const pts = s => { let t = 0; for (const k in scoring) { const v = s[k]; if (v) t += scoring[k] * v; } return t; };
  const weeks = []; for (let w = 1; w < week; w++) weeks.push(w);
  const [stats, proj, sched] = await Promise.all([Promise.all(weeks.map(w => weekStats(S.season, w))), projections(S.season, week), schedule(S.season, week)]);

  // Fantasy points each defense allows to each position: season and last 6 weeks, against the league average.
  const def = {};
  stats.forEach((wk, i) => { for (const id in wk) { if (!/^[A-Z]{2,3}$/.test(id)) continue; const d = wk[id];
    POS.forEach(p => { const v = d['fan_pts_allow_' + p]; if (v == null) return; const o = ((def[id] = def[id] || {})[p] = def[id][p] || { all: [], recent: [] }); o.all.push(v); if (weeks[i] > week - 7) o.recent.push(v); }); } });
  const lg = {}; POS.forEach(p => { lg[p] = mean(Object.keys(def).filter(t => def[t][p]).map(t => mean(def[t][p].all))) || 1; });
  const factor = (team, pos) => { const o = team && def[team] && def[team][pos]; if (!o || !o.all.length) return 1;
    const a = mean(o.all); const b = o.recent.length ? mean(o.recent) : a; return 1 + 0.5 * ((a + b) / 2 / lg[pos] - 1); };

  const memo = {};
  const model = pid => {
    if (memo[pid]) return memo[pid];
    const pos = (M.playerPos(pid) || '').toLowerCase(); const team = M.playerTeam(pid);
    const rows = [];
    stats.forEach(wk => { const s = wk[pid]; if (!s || !s.gp) return; rows.push({ p: pts(s), sh: s.tm_off_snp ? (s.off_snp || 0) / s.tm_off_snp : null }); });
    const shares = rows.map(r => r.sh).filter(x => x); const med = shares.length ? median(shares) : null;
    const xs = rows.filter(r => r.sh == null || med == null || r.sh >= 0.6 * med).map(r => r.p);   // healthy games played
    const pr = proj[pid] ? pts(proj[pid]) : 0;
    const g = sched && team ? sched[team] : null;
    const base = xs.length ? 0.6 * mean(xs.slice(-4)) + 0.4 * mean(xs) : (pr || 8);
    const f = POS.includes(pos) ? factor(g && g.opp, pos) : 1;
    // Trust his own games more as they pile up: 1 game ≈ 8%, reaching half-and-half with the projection at 6 games.
    const hw = 0.5 * Math.min(1, xs.length / 6);
    const m = pr > 0 ? hw * base * f + (1 - hw) * pr : base * f;
    const sd = Math.max(xs.length > 2 ? sdev(xs) : 0.45 * m, 0.35 * m, 4);
    const pout = opts.asOf ? 0 : { Questionable: 0.06, Doubtful: 0.7, Out: 1, IR: 1, Sus: 1, PUP: 1 }[M.playerInj(pid)] || 0;
    return (memo[pid] = { m, sd, pout, team: team || pid, left: g ? g.left : null, state: g ? g.state : null });
  };

  const groups = {};
  Object.values(S.byWeek[week] || {}).forEach(m => { if (m.matchup_id != null) (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m); });
  const pairs = {}; const byRid = {};
  Object.values(groups).filter(g => g.length === 2).forEach(([A, B]) => {
    const side = t => (t.starters || []).filter(p => p && p !== '0').map(p => {
      const x = model(p); const cur = live ? (t.players_points || {})[p] || 0 : 0;
      let left = 1;
      if (live) left = x.state === 'post' ? 0 : x.left != null ? x.left : (cur !== 0 ? 0 : 1);
      return { x, cur, left };
    });
    const sa = side(A); const sb = side(B);
    const teams = [...new Set(sa.concat(sb).map(o => o.x.team))];
    const NS = opts.sims || SIMS;
    let wins = 0; const ta = new Float32Array(NS); const tb = new Float32Array(NS);
    for (let i = 0; i < NS; i++) {
      const z = {}; teams.forEach(t => { z[t] = normal(); });
      const draw = o => {
        if (o.left <= 0) return o.cur;
        if (o.x.pout && o.left >= 1 && Math.random() < o.x.pout) return o.cur;
        const e = RHO * z[o.x.team] + Math.sqrt(1 - RHO * RHO) * normal();
        return Math.max(o.cur - 2, o.cur + o.left * o.x.m + Math.sqrt(o.left) * o.x.sd * e);
      };
      let a = 0; let b = 0;
      sa.forEach(o => { a += draw(o); }); sb.forEach(o => { b += draw(o); });
      if (a > b) wins++; else if (a === b) wins += 0.5;
      ta[i] = a; tb[i] = b;
    }
    const pA = wins / NS; const ra = A.roster_id; const rb = B.roster_id;
    pairs[ra < rb ? ra + '-' + rb : rb + '-' + ra] = ra < rb ? pA : 1 - pA;
    byRid[ra] = { win: pA, proj: median(Array.from(ta)), samples: ta, opp: rb }; byRid[rb] = { win: 1 - pA, proj: median(Array.from(tb)), samples: tb, opp: ra };
  });
  return { pairs, byRid, live, schedule: !!sched };
}
