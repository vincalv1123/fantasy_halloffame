// Loads everything the Hall of Fame needs from Sleeper's public API.
// Finished seasons never change, so they are cached in the browser;
// the current season is always fetched fresh.


const API = 'https://api.sleeper.app/v1';
const CACHE_VERSION = 'v8'; // v8: moves carry who made them, so ownerless rosters can be matched to a manager

// A commissioner's score edit is stored as custom_points; it replaces the computed score when set.
const scoreOf = m => (m.custom_points != null ? m.custom_points : m.points) || 0;

async function get(path) {
  const res = await fetch(API + path);
  if (!res.ok) throw new Error('Sleeper returned ' + res.status + ' for ' + path);
  return res.json();
}

// Saved copies live in IndexedDB, which allows hundreds of MB (localStorage stops at ~5 MB,
// about 10 seasons of two leagues). Copies an older version left in localStorage move over on first read.
const DB_NAME = 'hof'; const STORE = 'cache';
const PREFIX = 'hof:';
let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise(resolve => {
      try {
        if (!window.indexedDB) return resolve(null);
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (e) { resolve(null); }
    });
    // Drop localStorage copies from older cache versions; they only take up room.
    dbPromise.then(db => { if (db) try {
      Object.keys(localStorage).filter(k => k.indexOf(PREFIX) === 0 && k.indexOf(PREFIX + CACHE_VERSION + ':') !== 0).forEach(k => localStorage.removeItem(k));
    } catch (e) { /* storage blocked */ } });
  }
  return dbPromise;
}
function idb(db, mode, fn) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(STORE, mode); const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req && req.result); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    } catch (e) { reject(e); }
  });
}

export async function cacheGet(key) {
  const k = PREFIX + CACHE_VERSION + ':' + key;
  const db = await openDb();
  if (db) {
    try { const v = await idb(db, 'readonly', st => st.get(k)); if (v !== undefined) return v; } catch (e) { /* fall through */ }
  }
  let v = null;
  try { const raw = localStorage.getItem(k); v = raw ? JSON.parse(raw) : null; } catch (e) { v = null; }
  if (v && db) {
    // Move it over so localStorage frees up.
    try { await idb(db, 'readwrite', st => st.put(v, k)); localStorage.removeItem(k); } catch (e) { /* keep the old copy */ }
  }
  return v;
}

export async function cacheSet(key, value) {
  const k = PREFIX + CACHE_VERSION + ':' + key;
  const db = await openDb();
  if (db) {
    try { await idb(db, 'readwrite', st => st.put(value, k)); return; } catch (e) { /* fall back below */ }
  }
  try { localStorage.setItem(k, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
}

// Refresh button: forget the saved copies of finished seasons so the next load pulls everything from Sleeper.
// Player names are kept (they refresh daily on their own).
export async function clearSavedSeasons() {
  const keep = k => k.indexOf(':players') >= 0;
  try { Object.keys(localStorage).filter(k => k.indexOf(PREFIX) === 0 && !keep(k)).forEach(k => localStorage.removeItem(k)); } catch (e) { /* storage blocked */ }
  const db = await openDb();
  if (!db) return;
  try {
    const keys = await idb(db, 'readonly', st => st.getAllKeys());
    const drop = (keys || []).filter(k => typeof k === 'string' && k.indexOf(PREFIX) === 0 && !keep(k));
    if (drop.length) await idb(db, 'readwrite', st => { drop.forEach(k => st.delete(k)); return null; });
  } catch (e) { /* nothing to clear */ }
}

// Player names and positions. The full list is ~5 MB, so keep a slim copy for a day.
async function loadPlayers() {
  const cached = await cacheGet('players2');
  if (cached && Date.now() - cached.at < 24 * 3600 * 1000) return cached.players;
  const all = await get('/players/nfl');
  const players = {};
  for (const id in all) {
    const p = all[id];
    const pos = p.position || (p.fantasy_positions && p.fantasy_positions[0]) || '';
    const name = pos === 'DEF' ? (p.last_name ? p.first_name + ' ' + p.last_name : id) : ((p.first_name || '') + ' ' + (p.last_name || '')).trim();
    players[id] = [name || id, pos, p.team || null, p.injury_status || null];
  }
  await cacheSet('players2', { at: Date.now(), players });
  return players;
}

// Find this season's version of the league: start from the visitor's account and pick the league
// whose history chain contains the chosen one, so a renewed league shows up automatically.
async function findCurrentLeagueId(state, leagueId, username) {
  if (!username) return leagueId;
  try {
    const user = await get('/user/' + encodeURIComponent(username));
    if (!user || !user.user_id) return leagueId;
    for (const season of [state.season, String(Number(state.season) + 1)]) {
      const leagues = await get('/user/' + user.user_id + '/leagues/nfl/' + season);
      for (const lg of leagues || []) {
        let id = lg.league_id;
        for (let hops = 0; id && id !== '0' && hops < 20; hops++) {
          if (id === leagueId) return lg.league_id;
          const prev = id === lg.league_id ? lg.previous_league_id : (await get('/league/' + id)).previous_league_id;
          id = prev;
        }
      }
    }
  } catch (e) { /* fall back below */ }
  return leagueId;
}

async function loadSeason(league, state, isCurrent) {
  const id = league.league_id;
  const pstart = league.settings.playoff_week_start || 15;
  const [users, rosters, winners, losers, draftList] = await Promise.all([
    get('/league/' + id + '/users'),
    get('/league/' + id + '/rosters'),
    get('/league/' + id + '/winners_bracket').catch(() => []),
    get('/league/' + id + '/losers_bracket').catch(() => []),
    get('/league/' + id + '/drafts').catch(() => [])
  ]);
  // Weeks each playoff round covers, from the league's settings: the rounds the bracket needs, and
  // Sleeper's round type (0 = one week a round, 1 = two-week final, 2 = two weeks a round).
  const rounds = Math.max((winners || []).reduce((x, m) => Math.max(x, m.r || 0), 0), Math.ceil(Math.log2(Math.max(2, league.settings.playoff_teams || 6))));
  const roundType = league.settings.playoff_round_type || 0;
  const roundSpans = []; let wk = pstart;
  for (let r = 1; r <= rounds; r++) { const len = roundType === 2 || (roundType === 1 && r === rounds) ? 2 : 1; roundSpans.push([wk, wk + len - 1]); wk += len; }
  const lastWeek = wk - 1;
  const weeks = [];
  for (let w = 1; w <= lastWeek; w++) weeks.push(w);
  // Every draft this season (dynasty leagues can have a rookie draft and a supplemental draft).
  const mapPick = p => ({ round: p.round, pick_no: p.pick_no, draft_slot: p.draft_slot, player_id: p.player_id, roster_id: p.roster_id, picked_by: p.picked_by,
    pos: p.metadata && p.metadata.position, yearsExp: p.metadata && p.metadata.years_exp != null ? Number(p.metadata.years_exp) : null });
  const listed = (draftList || []).slice();
  if (league.draft_id && !listed.some(x => x.draft_id === league.draft_id)) listed.push({ draft_id: league.draft_id, status: 'complete' });
  const drafts = (await Promise.all(listed.filter(x => x.status === 'complete' || x.draft_id === league.draft_id).map(async x => {
    const [ps0, info] = await Promise.all([get('/draft/' + x.draft_id + '/picks').catch(() => []), get('/draft/' + x.draft_id).catch(() => null)]);
    const ps = ps0 || [];
    const withPlayer = ps.filter(p => p.player_id);
    const rookies = withPlayer.filter(p => p.metadata && String(p.metadata.years_exp) === '0').length;
    return { draftId: x.draft_id, type: x.type || null, rounds: (x.settings && x.settings.rounds) || withPlayer.reduce((m, p) => Math.max(m, p.round), 0),
      start: x.start_time || 0, main: x.draft_id === league.draft_id, rookieShare: withPlayer.length ? rookies / withPlayer.length : 0, picks: ps.map(mapPick),
      slotToRoster: (info && info.slot_to_roster_id) || x.slot_to_roster_id || null };
  }))).filter(x => x.picks.length).sort((a, b) => a.start - b.start);
  // The draft the season pages grade: the league's own draft, or in dynasty the rookie draft when there is one.
  const isDynasty = league.settings && league.settings.type === 2;
  const rookieDraft = isDynasty ? drafts.filter(x => x.rookieShare >= 0.8).sort((a, b) => b.picks.length - a.picks.length)[0] : null;
  const primary = rookieDraft || drafts.find(x => x.main) || drafts[drafts.length - 1] || null;
  const matchups = await Promise.all(weeks.map(w => get('/league/' + id + '/matchups/' + w).catch(() => [])));
  const transactions = await Promise.all(weeks.concat([lastWeek + 1]).map(w => get('/league/' + id + '/transactions/' + w).catch(() => [])));
  // Managers who later left the league drop off the users list; look them up directly.
  const known = new Set(users.map(u => u.user_id));
  const missing = rosters.map(r => r.owner_id).filter(o => o && !known.has(o));
  const extra = await Promise.all(missing.map(o => get('/user/' + o).catch(() => null)));
  extra.forEach(u => { if (u && u.user_id) users.push({ user_id: u.user_id, display_name: u.display_name, metadata: {}, avatar: u.avatar }); });
  const scoredThrough = isCurrent
    ? (league.settings.last_scored_leg || Math.max(0, (state.week || 1) - 1))
    : lastWeek;
  return {
    leagueId: id,
    season: league.season,
    name: league.name,
    status: league.status,
    totalRosters: league.total_rosters,
    rosterPositions: league.roster_positions,
    playoffWeekStart: pstart,
    scoring: league.scoring_settings || null,
    roundSpans, lastWeek,
    playoffTeams: league.settings.playoff_teams || 6,
    playoffSeedType: league.settings.playoff_seed_type || 0,
    waiverType: league.settings.waiver_type,
    waiverBudget: league.settings.waiver_budget,
    scoredThrough,
    currentWeek: isCurrent ? state.week : null,
    users: users.map(u => ({ user_id: u.user_id, display_name: u.display_name, team_name: u.metadata && u.metadata.team_name, avatar: u.avatar })),
    rosters: rosters.map(r => ({ roster_id: r.roster_id, owner_id: r.owner_id, taxi: r.taxi || [], reserve: r.reserve || [], players: r.players || [] })),
    winners, losers,
    picks: primary ? primary.picks : [],
    // Draft slot -> original roster, so a traded pick can be found in the draft (and valued at its slot).
    slotToRoster: primary ? primary.slotToRoster : null,
    drafts,
    matchups: matchups.map(week => (week || []).map(m => ({
      roster_id: m.roster_id, matchup_id: m.matchup_id, points: scoreOf(m),
      starters: m.starters || [], players: m.players || [], players_points: m.players_points || {}
    }))),
    transactions: [].concat.apply([], transactions).filter(t => t && t.status === 'complete').map(t => ({
      type: t.type, leg: t.leg, adds: t.adds || {}, drops: t.drops || {}, roster_ids: t.roster_ids || [],
      bid: t.settings && t.settings.waiver_bid, created: t.created, creator: t.creator || null,
      picks: (t.draft_picks || []).map(d => ({ season: d.season, round: d.round, from: d.previous_owner_id, to: d.owner_id, orig: d.roster_id }))
    }))
  };
}

export async function loadAll(league, onProgress) {
  const state = await get('/state/nfl');
  const currentId = await findCurrentLeagueId(state, league.leagueId, league.username);
  const chain = [];
  let id = currentId;
  while (id && id !== '0' && chain.length < 30) {
    const lg = await get('/league/' + id);
    if (!lg) break;
    chain.push(lg);
    id = lg.previous_league_id;
  }
  const seasons = [];
  for (let i = 0; i < chain.length; i++) {
    const lg = chain[i];
    const done = lg.status === 'complete';
    onProgress && onProgress('Loading ' + lg.season + ' season…');
    let season = done ? await cacheGet('season:' + lg.league_id) : null;
    if (!season) {
      season = await loadSeason(lg, state, !done);
      if (done) await cacheSet('season:' + lg.league_id, season);
    }
    seasons.push(season);
  }
  seasons.forEach(fixDraftRosters);
  await fillOwners(seasons);
  onProgress && onProgress('Loading player names…');
  const players = await loadPlayers();
  const out = { state, seasons: seasons.sort((a, b) => Number(b.season) - Number(a.season)), players };
  lastData = out;
  return out;
}

// ---------- managers Sleeper lost ----------
// When a manager leaves mid-season, Sleeper can clear the roster's owner, so the team shows as "Team 10".
// Each such roster gets its manager from, in order: a name this browser saved for it, then whoever made that
// roster's own moves (waiver and free-agent adds) that season, since Sleeper still records who made each move.
let lastData = null;
const OWNERS_KEY = 'hofOwners'; // { "<leagueId>:<rosterId>": userId }, kept outside the season cache
function savedOwners() { try { return JSON.parse(localStorage.getItem(OWNERS_KEY) || '{}'); } catch (e) { return {}; } }
export function saveOwner(leagueId, rid, userId) {
  const o = savedOwners();
  if (userId) o[leagueId + ':' + rid] = userId; else delete o[leagueId + ':' + rid];
  try { localStorage.setItem(OWNERS_KEY, JSON.stringify(o)); return true; } catch (e) { return false; }
}
// Who made a roster's own moves that season: { userId: count }, plus the total.
function moveMakers(season, rid) {
  const by = {}; let total = 0;
  (season.transactions || []).forEach(t => {
    if (t.type === 'trade' || !t.creator || (t.roster_ids || []).length !== 1 || String(t.roster_ids[0]) !== String(rid)) return;
    by[t.creator] = (by[t.creator] || 0) + 1; total++;
  });
  return { by, total };
}
async function addUser(season, userId) {
  if (season.users.some(u => u.user_id === userId)) return;
  const u = await get('/user/' + userId).catch(() => null);
  season.users.push({ user_id: userId, display_name: u ? u.display_name : 'Unknown manager', team_name: null, avatar: u ? u.avatar : null });
}
async function fillOwners(seasons) {
  const saved = savedOwners();
  for (const season of seasons) {
    for (const r of season.rosters) {
      // Only rosters Sleeper left without an owner (or ones this browser re-assigned).
      const key = season.leagueId + ':' + r.roster_id;
      if (r.owner_id && !saved[key]) continue;
      if (r.originalOwner === undefined) r.originalOwner = r.owner_id || null;
      const clash = saved[key] && season.rosters.some(x => x !== r && x.owner_id === saved[key]);
      if (saved[key] && !clash) { r.owner_id = saved[key]; r.ownerSource = 'saved'; await addUser(season, r.owner_id); continue; }
      if (r.originalOwner) { r.owner_id = r.originalOwner; continue; }
      const m = moveMakers(season, r.roster_id);
      const top = Object.keys(m.by).sort((a, b) => m.by[b] - m.by[a])[0];
      // Most of the roster's moves, and not someone who already has a roster that season (a commissioner fixing things).
      if (top && m.by[top] >= 3 && m.by[top] / m.total >= 0.6 && !season.rosters.some(x => x.owner_id === top)) {
        r.owner_id = top; r.ownerSource = 'moves'; r.ownerMoves = { made: m.by[top], total: m.total };
        await addUser(season, top);
      }
    }
  }
}
// Checks a Sleeper username against a roster's history: the roster's moves that season, the person's other
// seasons in this league, and whether Sleeper still lists the league among theirs.
export async function checkOwner(leagueId, rid, username) {
  const user = await get('/user/' + encodeURIComponent(username.trim())).catch(() => null);
  if (!user || !user.user_id) return { found: false };
  const seasons = (lastData && lastData.seasons) || [];
  const season = seasons.find(x => x.leagueId === leagueId);
  if (!season) return { found: true, user, error: 'season not loaded' };
  const m = moveMakers(season, rid);
  const made = m.by[user.user_id] || 0;
  const elsewhere = seasons.filter(x => x !== season && x.rosters.some(r => r.owner_id === user.user_id)).map(x => x.season).sort();
  const taken = season.rosters.find(r => r.owner_id === user.user_id && String(r.roster_id) !== String(rid));
  const theirs = await get('/user/' + user.user_id + '/leagues/nfl/' + season.season).catch(() => []);
  const listed = (theirs || []).some(l => l.league_id === leagueId);
  const confirmed = !taken && (made > 0 && made / Math.max(1, m.total) >= 0.5 || (m.total === 0 && (elsewhere.length > 0 || listed)));
  return { found: true, user, season: season.season, made, total: m.total, elsewhere, listed, taken: !!taken, confirmed };
}

// Sleeper sometimes credits a draft's picks to the wrong roster (seen when two managers' rosters were unassigned:
// their drafts came back switched). Each draft is checked against week 1: if a roster's picks are mostly on a
// different roster's week 1 lineup, and those swaps pair up one to one, the picks (and the draft's slot map) move.
function fixDraftRosters(season) {
  const wk1 = season.matchups && season.matchups[0];
  if (!wk1 || !wk1.length) return;
  const holder = {}; wk1.forEach(m => (m.players || []).forEach(pid => { holder[pid] = m.roster_id; }));
  const lists = (season.drafts || []).map(d => d.picks).concat([season.picks || []]);
  (season.drafts || []).forEach(d => {
    const by = {};
    d.picks.forEach(p => { if (!p.player_id || holder[p.player_id] == null) return; const c = by[p.roster_id] = by[p.roster_id] || {}; c[holder[p.player_id]] = (c[holder[p.player_id]] || 0) + 1; });
    const move = {};
    Object.keys(by).forEach(rid => {
      const c = by[rid]; const n = Object.values(c).reduce((a, b) => a + b, 0);
      const top = Object.keys(c).sort((a, b) => c[b] - c[a])[0];
      if (n >= 3 && top !== rid && c[top] / n >= 0.6) move[rid] = top;
    });
    // Only clean swaps: every roster moved away from is moved into, one to one.
    const from = Object.keys(move); const to = from.map(k => move[k]);
    if (!from.length || new Set(to).size !== to.length || to.some(t => !move[t])) return;
    const fix = rid => (move[String(rid)] != null ? Number(move[String(rid)]) : rid);
    const ids = new Set(d.picks.map(p => p.player_id + ':' + p.pick_no));
    const isPrimary = (season.picks || []).some(p => ids.has(p.player_id + ':' + p.pick_no));
    lists.forEach(list => list.forEach(p => { if (ids.has(p.player_id + ':' + p.pick_no) && !p._rosterFixed) { p.roster_id = fix(p.roster_id); p._rosterFixed = true; } }));
    if (d.slotToRoster) Object.keys(d.slotToRoster).forEach(k => { d.slotToRoster[k] = fix(d.slotToRoster[k]); });
    if (isPrimary && season.slotToRoster && season.slotToRoster !== d.slotToRoster) Object.keys(season.slotToRoster).forEach(k => { season.slotToRoster[k] = fix(season.slotToRoster[k]); });
  });
}

// Just the current week's scores, for the live tab's refresh.
export async function loadLiveWeek(leagueId, week) {
  const list = await get('/league/' + leagueId + '/matchups/' + week);
  return (list || []).map(m => ({ ...m, points: scoreOf(m) }));
}

// ---------- start screen ----------
export async function lookupUser(username) {
  const res = await fetch(API + '/user/' + encodeURIComponent(username.trim()));
  if (!res.ok) return null;
  return res.json();
}

export async function nflState() { return get('/state/nfl'); }

// The visitor's football leagues for this season and last, newest version of each league only.
export async function userLeagues(userId, season) {
  const seasons = [String(season), String(Number(season) - 1)];
  const lists = await Promise.all(seasons.map(s => get('/user/' + userId + '/leagues/nfl/' + s).catch(() => [])));
  const all = [].concat.apply([], lists);
  const superseded = new Set(all.map(l => l.previous_league_id).filter(Boolean));
  return all.filter(l => !superseded.has(l.league_id)).map(l => ({
    id: l.league_id, name: l.name, season: l.season, teams: l.total_rosters, status: l.status, avatar: l.avatar,
    format: l.settings && l.settings.type === 2 ? 'dynasty' : l.settings && l.settings.type === 1 ? 'keeper' : 'redraft',
    superflex: (l.roster_positions || []).indexOf('SUPER_FLEX') >= 0
  })).sort((a, b) => Number(b.season) - Number(a.season) || a.name.localeCompare(b.name));
}

export async function leagueInfo(id) {
  const l = await get('/league/' + id);
  if (!l) return null;
  return { id: l.league_id, name: l.name, season: l.season, format: l.settings && l.settings.type === 2 ? 'dynasty' : l.settings && l.settings.type === 1 ? 'keeper' : 'redraft' };
}

// One week of player stats (box-score numbers) for the matchup pop-up. Finished weeks are kept in memory.
const STAT_KEYS = ['pass_cmp', 'pass_att', 'pass_yd', 'pass_td', 'pass_int', 'rush_att', 'rush_yd', 'rush_td', 'rec', 'rec_tgt', 'rec_yd', 'rec_td', 'fum_lost',
  'fgm', 'fga', 'fgm_lng', 'xpm', 'xpa', 'sack', 'int', 'fum_rec', 'def_td', 'safe', 'pts_allow'];
const statCache = {};
export async function loadWeekStats(season, week, live) {
  const key = season + ':' + week;
  if (!live && statCache[key]) return statCache[key];
  const all = await get('/stats/nfl/regular/' + season + '/' + week);
  const slim = {};
  Object.keys(all || {}).forEach(id => {
    const x = all[id]; const o = {}; let any = false;
    STAT_KEYS.forEach(k => { if (x[k] != null) { o[k] = x[k]; any = true; } });
    if (any) slim[id] = o;
  });
  statCache[key] = slim;
  return slim;
}
