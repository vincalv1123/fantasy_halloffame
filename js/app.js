// Renders the Hall of Fame for any Sleeper league.
// The league comes from the address (?league=<id>&u=<username>); without one, the start screen shows.
// Routes: #all, #search, #drafts[@season], #awards, #s<season>, #m-<managerId>[@season], #vs-<id>~<id>.

import { CONFIG } from './config.js?v=202701011830';
import { loadAll, loadLiveWeek, loadWeekStats, lookupUser, nflState, userLeagues, leagueInfo, clearSavedSeasons, checkOwner, saveOwner } from './data.js?v=202701011830';
import { buildModel, optimalPoints, rerunOdds } from './model.js?v=202701011830';
import { winChances } from './livesim.js?v=202701011830';
import { parse as parseQuery, answer as answerQuery, EXAMPLES, HELP, examplesFor } from './search.js?v=202701011830';
import { helperHtml, bindHelper } from './helper.js?v=202701011830';

const $app = document.getElementById('app');
const $tabs = document.getElementById('tabs');
let M = null;
const params = new URLSearchParams(location.search);
let LG = null; // { key, name, leagueId, username, format }
const PX = '#';
let liveTimer = null;
const $leagues = document.getElementById('leagues');

// ---------- helpers ----------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = x => (Math.round(x * 10) / 10).toFixed(1);
const f2 = x => (Math.round(x * 100) / 100).toFixed(2);
const comma = x => Number(x).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signed = (x, d = 1) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(d);
const pct3 = x => x.toFixed(3).replace(/^0/, '');
// Redraft trades are graded on value over replacement (in a vacuum); dynasty on starter points.
const tradeLineup = () => !LG || LG.format !== 'dynasty';
const tradeLine = net => tradeLineup() ? 'net ' + signed(net) + ' pts over replacement' : 'net ' + signed(net) + ' in 4-season value';
// Dynasty trade status: grades firm up as the four seasons play out.
const tradeStatus = t => (!t.dyn || !t.yearsIn ? '' : (t.windowDone ? 'Final' : t.yearsIn === 1 ? 'Early' : 'Settling') + ' · year ' + t.yearsIn + ' of 4');
const tradeWhen = t => (t.draftDay ? 'draft day' : 'Week ' + t.week);
const wl = (w, l, t) => w + '–' + l + (t ? '–' + t : '');
const name = id => esc(M.nameOf(id));
const mlink = id => PX + 'm-' + encodeURIComponent(id);
const sign = x => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const TROPHY = (color, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/></svg>`;
const DOWN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#F0907A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12l7 7 7-7"/></svg>';
const MARK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/></svg>';
const GOLD = '#E8B04B';
const SEARCH_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const section = (inner, cls = '') => `<section class="${cls}"><div class="wrap">${inner}</div></section>`;
const seasonOf = s => M.seasons.find(x => x.season === s);
// A season counts as finished once its champion is decided, even before Sleeper starts next year's league.
const completed = () => M.seasons.filter(s => !s.isCurrent || s.champion != null);
// Long yearly lists show the newest few; the rest sit behind "Show all".
const capList = (items, n) => items.slice(0, n).join('') + (items.length > n ? `<details class="more-dd"><summary>Show all ${items.length}</summary><div class="rows">${items.slice(n).join('')}</div><button type="button" class="linkbtn more-hide" data-hide>Hide</button></details>` : '');
document.addEventListener('click', e => { const b = e.target.closest('[data-hide]'); if (!b) return; const d = b.closest('details'); d.open = false; const r = d.getBoundingClientRect(); if (r.top < 0) d.scrollIntoView({ block: 'center' }); });
const posLabel = pid => { const p = M.playerPos(pid); return p ? ' · ' + p : ''; };
// Every player name opens his page in this league (see viewPlayer); a capture-phase handler below follows the tap
// even when the name sits inside a row that opens something else.
const player = pid => `<span class="plink" data-player="${esc(pid)}">${esc(M.playerName(pid))}</span>`;
const sum = xs => xs.reduce((t, x) => t + x, 0);

// ---------- sortable tables ----------
// A table whose sortable column headers re-sort its rows in place. Each column:
// { key, label, left?, desc? (default direction), cell(row, i) }. Rows carry their sort values in row.v.
const SORTS = {};
let sortSeq = 0;
function sortTable(cols, rows, opts) {
  const id = 'sort' + (++sortSeq);
  SORTS[id] = { cols, rows, key: opts.key, desc: opts.desc !== false, cut: opts.cut, cutKey: opts.cutKey || opts.key };
  return `<div class="scroll"><table class="table sortable" id="${id}">${sortHead(id)}<tbody>${sortBody(id)}</tbody></table></div>`;
}
function sortHead(id) {
  const T = SORTS[id];
  return '<thead><tr>' + T.cols.map(c => {
    const align = c.left ? ' style="text-align:left"' : '';
    if (!c.sortable) return `<th${align}>${c.label}</th>`;
    const on = T.key === c.key;
    return `<th${align} aria-sort="${on ? (T.desc ? 'descending' : 'ascending') : 'none'}"><button type="button" class="sort${on ? ' on' : ''}" data-sort="${id}" data-key="${c.key}">${c.label}<span class="arrow" aria-hidden="true">${on ? (T.desc ? '↓' : '↑') : '↕'}</span></button></th>`;
  }).join('') + '</tr></thead>';
}
function sortBody(id) {
  const T = SORTS[id];
  const rows = T.rows.slice().sort((a, b) => (T.desc ? b.v[T.key] - a.v[T.key] : a.v[T.key] - b.v[T.key]) || (b.v.tie || 0) - (a.v.tie || 0));
  return rows.map((r, i) => `<tr class="${T.cut && T.key === T.cutKey && T.desc && i === T.cut ? 'cut' : ''}">${T.cols.map(c => c.cell(r, i)).join('')}</tr>`).join('');
}
document.addEventListener('click', e => {
  // Any click on the switch flips it to the other side.
  const sw = e.target.closest('.modeswitch');
  if (!sw) return;
  const t = sw.querySelector('button[data-atmode]:not(.on)');
  if (!t) return;
  const box = t.closest('section');
  box.querySelectorAll('button[data-atmode]').forEach(b => { const on = b === t; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  box.querySelectorAll('[data-at]').forEach(d => { d.hidden = d.dataset.at !== t.dataset.atmode; });
  t.parentNode.dataset.mode = t.dataset.atmode;
});
document.addEventListener('click', e => {
  const b = e.target.closest('button[data-sort]');
  if (!b) return;
  const T = SORTS[b.dataset.sort];
  if (!T) return;
  const k = b.dataset.key;
  if (T.key === k) T.desc = !T.desc; else { T.key = k; T.desc = T.cols.find(c => c.key === k).desc !== false; }
  const tbl = document.getElementById(b.dataset.sort);
  tbl.querySelector('thead').outerHTML = sortHead(b.dataset.sort);
  tbl.querySelector('tbody').innerHTML = sortBody(b.dataset.sort);
  const nb = tbl.querySelector(`button[data-key="${k}"]`); if (nb) nb.focus();
});

const cellNum = (txt, color) => `<td${color ? ` style="color:${color}"` : ''}>${txt}</td>`;
// Managers with a team in the newest season get a green dot in the all-time tables.
function nowDot(id) {
  const S = M.seasons[0];
  const inNow = S && S.rids.some(r => S.ownerOf[r] === id);
  return inNow ? '<span class="dot" title="In the league this season" style="display:inline-block;margin-right:7px;vertical-align:middle"></span>' : '<span style="display:inline-block;width:13px"></span>';
}
const NOW_NOTE = '<span class="dot" style="display:inline-block;vertical-align:middle;margin-right:4px"></span> = in the league this season. ';
function standingsColumns(extra) {
  return [
    { key: 'pos', label: '#', cell: (r, i) => `<td class="rk">${i + 1}</td>` },
    { key: 'name', label: 'Team', left: true, cell: r => `<td class="t"><a href="${r.href}" style="text-decoration:none">${r.name}</a>${r.tag || ''}</td>` }
  ].concat(extra || []).concat([
    { key: 'wins', label: 'W–L', sortable: true, cell: r => cellNum(r.wl) },
    { key: 'pf', label: 'PF', sortable: true, cell: r => cellNum(comma(r.v.pf)) },
    { key: 'pa', label: 'PA', sortable: true, cell: r => cellNum(comma(r.v.pa), '#C9D3D2') },
    { key: 'maxPf', label: 'Max PF', sortable: true, cell: r => cellNum(comma(r.v.maxPf), '#C9D3D2') },
    { key: 'ap', label: 'All-play', sortable: true, cell: r => cellNum(pct3(r.v.ap), '#C9D3D2') }
  ]);
}

// ---------- trade pop-up ----------
const TRADES = [];
function tradeAttr(t) { let i = TRADES.indexOf(t); if (i < 0) i = TRADES.push(t) - 1; return ` data-trade="${i}"`; }
function openTrade(i) {
  const t = TRADES[i];
  if (!t) return;
  const S = seasonOf(t.season);
  const ownerOf = s => s.owner || (S ? S.ownerOf[s.rid] : null);
  const dynasty = LG && LG.format === 'dynasty';
  let dlg = document.getElementById('trade-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'trade-modal';
    dlg.className = 'modal trade';
    dlg.setAttribute('aria-labelledby', 'trade-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  const pickLabel = d => `${d.season} round ${d.round} pick${d.pickNo && S ? ' <span class="note">(' + d.round + '.' + String(((d.pickNo - 1) % S.rids.length) + 1).padStart(2, '0') + ')</span>' : ''}${S && d.orig !== d.to && d.orig !== d.from && S.ownerOf[d.orig] ? ` <span class="note">(originally ${name(S.ownerOf[d.orig])}'s)</span>` : ''}`;
  const pickVal = d => (t.valueMode && d.value != null ? `<span class="num" style="font-size:13px">${f1(d.value)}${d.estimate ? ' <span class="note">' + (t.dyn ? 'round avg.' : 'est.') + '</span>' : ''}</span>` : '<span class="note">pick</span>');
  const playerVal = g => (!t.valueMode ? `<span class="num" style="font-size:13px">${f1(g.pts)} pts</span>`
    : t.dyn ? `<span class="num" style="font-size:13px" title="${(g.years || []).map(y => y.season + ': ' + f1(y.value)).join(' · ')}">${f1(g.value)} <span class="note">· ${(g.years || []).map(y => f1(y.value)).join(' / ')}</span></span>`
    : `<span class="num" style="font-size:13px">${f1(g.value)} <span class="note">· ${f1(g.pts)} pts, ${g.games} g</span></span>`);
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="trade-title" style="font-size:18px">Trade · ${t.season} ${tradeWhen(t)}${tradeStatus(t) ? ' <span class="note" style="font-size:13px;font-weight:400">' + tradeStatus(t) + '</span>' : ''}</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="tsides">${t.sides.map(s => { const id = ownerOf(s);
      return `<div class="side"><div class="line2"><a class="name" href="${mlink(id)}" style="text-decoration:none" data-close>${name(id)}</a>
        <span style="display:flex;align-items:center">${s.grade ? `<span class="grade sm" style="background:${GRADE_COLORS[s.grade]};margin-right:8px">${s.grade}</span>` : ''}<span class="num ${sign(s.net)}" style="font-size:16px">${signed(s.net)}</span></span></div>
        ${t.valueMode ? `<div class="note" style="margin:2px 0 6px">Got ${f1(s.valueIn)} · gave ${f1(s.valueOut)}</div>` : ''}
        <span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">Received</span>
        <div class="rows">${s.got.map(g => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:9px 0">
            <span style="font-size:14px">${player(g.pid)} <span class="note">${esc(M.playerPos(g.pid))}</span></span>${playerVal(g)}</div>`).join('')}
          ${(s.picks || []).map(d => `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:9px 0"><span style="font-size:14px">${pickLabel(d)}</span>${pickVal(d)}</div>`).join('')}
          ${!s.got.length && !(s.picks || []).length ? '<p class="note" style="margin:8px 0 0">Nothing on record (FAAB or other).</p>' : ''}</div></div>`; }).join('')}</div>
    <p class="note" style="margin:0">${t.valueMode && t.dyn ? 'Judged in a vacuum over four seasons: each player is worth his value in the trade season (weeks after the trade) and the next three, counted at 100% / 85% / 70% / 55%. A season\u2019s value is his points above a replacement-level starter at his position (never below 0), doubled for a top-3 finish (×1.6 top 6, ×1.3 top 12), the same number the rookie-draft grades use. It doesn\u2019t matter which team he played for. Each pick keeps a fixed value: what a pick in its slot is expected to give over the same four seasons (round avg. = the draft order wasn\u2019t set yet). The number by each name is value got minus value given. Each player\u2019s per-season values follow his total.'
      : t.valueMode
      ? (t.draftDay
        ? 'A draft-day pick trade. Each pick is worth the points above a replacement-level starter that a pick in that slot is expected to give (the same number the draft grades use, never below 0). The number by each name is value got minus value given.'
        : 'Judged in a vacuum: each player is worth his points above a replacement-level starter at his position for the rest of the season after the trade (every game he played, for any team), never below 0. So depth near replacement level adds little, and one star beats two average players. The number by each name is value got minus value given; pts and g = his rest-of-season points and games.')
      : 'Pts = starter points each player scored for his new team after the trade' + (dynasty ? ', including later seasons while he stayed' : ', rest of that season') + '. The number by each name is the net. Picks count as 0.'} Grade: each side against every trade side in this league\u2019s history (A = one of its most lopsided wins, C = about even, F = one of its worst losses).</p>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
// All-time rankings popup: the top (or bottom) 5 behind a bests & worsts card. Rows open their trade, draft or game.
let RANKS = {};
function openRank(key) {
  const R = RANKS[key];
  if (!R) return;
  let dlg = document.getElementById('rank-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'rank-modal';
    dlg.className = 'modal trade';
    dlg.setAttribute('aria-labelledby', 'rank-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="rank-title" style="font-size:18px">${R.title}</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="rows">${R.rows}</div>
    <p class="note" style="margin:0">Finished seasons. Tap a row for the details.</p>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => { const b = e.target.closest('[data-rank]'); if (b) { e.preventDefault(); openRank(b.dataset.rank); } });
document.addEventListener('click', e => {
  const b = e.target.closest('[data-trade]');
  const link = e.target.closest('a');
  if (b && !(link && b.contains(link))) { e.preventDefault(); openTrade(Number(b.dataset.trade)); }
});

// ---------- tabs ----------
// The newest 5 seasons get their own tab; older ones live in an "Older" picker (the one open also gets a tab).
function seasonTabs(route) {
  const pill = s => `<a class="pill${route.view === 'season' && route.season === s.season ? ' on' : ''}" href="${PX}s${s.season}">${s.isCurrent ? '<span class="dot"></span>' : ''}${s.season}</a>`;
  const recent = M.seasons.slice(0, 5); const older = M.seasons.slice(5);
  const out = recent.map(pill);
  if (older.length) {
    const open = older.find(s => route.view === 'season' && route.season === s.season);
    if (open) out.push(pill(open));
    out.push(`<select class="pill older-sel" aria-label="Older seasons"><option value="">${open ? 'Other years' : 'Older'}</option>${older.map(s => `<option value="${s.season}">${s.season}</option>`).join('')}</select>`);
  }
  return out;
}
document.addEventListener('change', e => { const sel = e.target.closest && e.target.closest('select.older-sel'); if (sel && sel.value) location.hash = PX + 's' + sel.value; });
function renderTabs(route) {
  const items = [`<a class="pill${route.view === 'all' ? ' on' : ''}" href="${PX}all">All-Time</a>`, `<a class="pill${route.view === 'records' ? ' on' : ''}" href="${PX}records">Records</a>`, `<a class="pill${route.view === 'recap' ? ' on' : ''}" href="${PX}recap">Weekly recap</a>`, `<a class="pill${route.view === 'playoffs' ? ' on' : ''}" href="${PX}playoffs">Playoffs</a>`, `<a class="pill${route.view === 'search' ? ' on' : ''}" href="${PX}search">${SEARCH_ICON} Stat search</a>`, `<a class="pill${route.view === 'compare' ? ' on' : ''}" href="${PX}vs">Head to head</a>`,
    `<a class="pill${route.view === 'drafts' ? ' on' : ''}" href="${PX}drafts">Drafts</a>`, `<a class="pill${route.view === 'awards' ? ' on' : ''}" href="${PX}awards">Awards</a>`, `<a class="pill${route.view === 'matchups' ? ' on' : ''}" href="${PX}matchups">Matchup history</a>`]
    .concat(['<span class="tabs-label" aria-hidden="true">Seasons</span>'])
    .concat(seasonTabs(route));
  $tabs.innerHTML = items.join('');
  const on = $tabs.querySelector('.on');
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ---------- All-Time ----------
function viewAll() {
  const parts = allTimeParts();
  return parts.main.join('') + section(`<a class="btn" href="${PX}records">More records and stats →</a>`);
}

// ---------- Finish grid (All-Time tab) ----------
// Every manager's regular-season finish, every season. Gold = champion, silver = runner-up, brown = last place.
function finishGridHtml(seasons) {
  const cols = `grid-template-columns:var(--fname, 140px) repeat(${seasons.length}, minmax(46px, 1fr))`;
  const head = `<div class="frow" style="${cols}"><span></span>${seasons.map(S => `<a class="fhead" href="${PX}s${S.season}">${S.season}${S.status === 'complete' ? '' : '*'}</a>`).join('')}</div>`;
  const rows = M.leaderboard.slice().sort((a, b) => b.winPct - a.winPct).map(c => `<div class="frow" style="${cols}"><a class="fname" href="${mlink(c.id)}">${name(c.id)}</a>${seasons.map(S => {
    const r = S.rids.find(x => S.ownerOf[x] === c.id);
    if (r == null) return '<span class="fcell empty"></span>';
    const st = S.st[r];
    const po = S.playoffRids.has(r) && (S.status === 'complete' || bracketStarted(S));
    const cls = S.champion === r ? 'champ' : S.runnerUp === r ? 'runner' : S.lastPlace === r ? 'last' : po ? 'po' : '';
    const what = S.champion === r ? 'Champion' : S.runnerUp === r ? 'Runner-up' : S.lastPlace === r ? 'Last place' : po ? 'Playoffs' : 'Missed playoffs';
    return `<a class="fcell ${cls}" href="${PX}s${S.season}" title="${S.season}: ${what} · ${wl(st.wins, st.losses, st.ties)}">${S.champion === r ? '★ ' : ''}${st.rank}</a>`;
  }).join('')}</div>`).join('');
  const key = (c, t) => `<span><i class="fcell ${c}"></i>${t}</span>`;
  return { grid: `<div class="scroll"><div class="fgrid">${head}${rows}</div></div>`, key: `<div class="fkey">${key('champ', 'Champion')}${key('runner', 'Runner-up')}${key('last', 'Last place')}${key('po', 'Playoffs')}${key('', 'Missed')}</div>` };
}
function finishGrid() {
  const all = M.seasons.slice().reverse();
  if (!all.length || M.leaderboard.length < 2) return '';
  const shown = all.slice(-10);
  const g = finishGridHtml(shown);
  return section(`<div class="head"><h2>Finish grid</h2>${all.length > shown.length ? `<button type="button" class="btn sm" data-finish-all>All ${all.length} seasons</button>` : '<span class="note">Regular-season finish, every year</span>'}</div>
    ${g.grid}${g.key}
    <span class="note">Number = regular-season finish.${all.length > shown.length ? ' Last ' + shown.length + ' seasons shown.' : ''}${all.some(S => S.status !== 'complete') ? ' * = season in progress.' : ''} Dashed = not in the league that year. Tap a box for that season.</span>`);
}
function openFinishAll() {
  let dlg = document.getElementById('finish-modal');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'finish-modal'; dlg.className = 'modal xwide'; dlg.setAttribute('aria-labelledby', 'finish-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]') || e.target.closest('a[href]')) dlg.close(); });
  }
  const all = M.seasons.slice().reverse(); const g = finishGridHtml(all);
  dlg.innerHTML = `<div class="modal-card"><div class="line2" style="align-items:center"><h2 id="finish-title" style="font-size:18px">Finish grid · every season</h2>
    <button type="button" class="close" data-close aria-label="Close">✕</button></div>${g.grid}${g.key}</div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const sc = dlg.querySelector('.scroll'); if (sc) sc.scrollLeft = sc.scrollWidth;
}
document.addEventListener('click', e => { if (e.target.closest('[data-finish-all]')) { e.preventDefault(); openFinishAll(); } });

// ---------- Records tab ----------
document.addEventListener('click', e => { const b = e.target.closest('[data-mid]'); if (!b) return; const mid = b.closest('table').querySelector('tbody.mid'); if (!b.dataset.label) b.dataset.label = b.textContent; mid.hidden = !mid.hidden; b.textContent = mid.hidden ? b.dataset.label : 'Show less'; });
function viewRecords() {
  const parts = allTimeParts();
  const seasons = M.seasons.slice().reverse();
  const done = completed();
  const out = [section(`<div class="eyebrow">${MARK} ${esc(LG.name)} · records</div>
    <h1>Records and stats <span class="soft">from every season.</span></h1>`, 'hero')];
  const pctS = v => (v >= 0 ? '+' : '') + (v * 100).toFixed(1) + '%';
  // Over 10 rows: the top 5 and bottom 5 show; the middle opens with Show all.
  const midCap = rows => rows.length <= 10 ? rows.join('') : rows.slice(0, 5).join('') + `</tbody><tbody class="mid" hidden>${rows.slice(5, -5).join('')}</tbody><tbody><tr class="midbtn"><td colspan="9"><button type="button" class="linkbtn" data-mid>Show all ${rows.length}</button></td></tr>` + rows.slice(-5).join('');
  const rate = v => v.toFixed(3).replace(/^0/, '');
  const ppgOf = (S, r) => S.st[r].pf / Math.max(1, S.st[r].games);
  const lgPpg = S => S.rids.reduce((t, x) => t + ppgOf(S, x), 0) / S.rids.length;

  // Season comparisons: every title run and every last-place season against each other.
  const champs = done.filter(S => S.champion != null).map(S => { const r = S.champion; const st = S.st[r];
    const po = S.games.filter(g => g.playoff && (g.a === r || g.b === r)).map(g => (g.a === r ? g.ap : g.bp));
    return { S, r, st, ppg: ppgOf(S, r), vs: ppgOf(S, r) / lgPpg(S) - 1, poPpg: po.length ? sum(po) / po.length : 0, ap: st.allPlayPct }; }).sort((a, b) => b.ap - a.ap);
  const lasts = done.filter(S => S.lastPlace != null).map(S => { const r = S.lastPlace; const st = S.st[r];
    return { S, r, st, ppg: ppgOf(S, r), vs: ppgOf(S, r) / lgPpg(S) - 1, ap: st.allPlayPct }; }).sort((a, b) => a.ap - b.ap);
  if (champs.length) {
    const who = x => `<a href="${mlink(x.S.ownerOf[x.r])}" style="text-decoration:none">${name(x.S.ownerOf[x.r])}</a> <span class="note">${x.S.season}</span>`;
    const tiles = [['Most dominant title', champs[0], `Would have beaten ${Math.round(champs[0].ap * 100)}% of the league each week`, 'gold-t']];
    if (lasts.length) tiles.push(['Most deserved last place', lasts[0], `${pctS(lasts[0].vs)} vs. league scoring`, 'down']);
    if (lasts.length > 1) { const u = lasts[lasts.length - 1]; tiles.push(['Unluckiest last place', u, `Best all-play of any last place (${rate(u.ap)})`, '']); }
    out.push(section(`<div class="head"><h2>Season comparisons</h2><span class="note">Finished seasons</span></div>
      <div class="cmp3">${tiles.map(t => `<div class="cmp"><span class="k ${t[3]}">${t[0]}</span><b>${name(t[1].S.ownerOf[t[1].r])} ${t[1].S.season}</b><span class="note">${t[2]}</span></div>`).join('')}</div>
      <h3 class="subh">Title runs, ranked</h3>
      <div class="scroll"><table class="table"><thead><tr><th>#</th><th style="text-align:left">Champion</th><th>Record</th><th>Seed</th><th>PPG</th><th>vs. league</th><th>Playoff PPG</th><th>All-play</th></tr></thead><tbody>
      ${midCap(champs.map((x, i) => `<tr><td class="rk">${i + 1}</td><td class="t"><span class="gold-t">★</span> ${who(x)}</td><td>${wl(x.st.wins, x.st.losses, x.st.ties)}</td><td>${x.st.rank}</td><td>${f1(x.ppg)}</td><td class="up">${pctS(x.vs)}</td><td>${f1(x.poPpg)}</td><td>${rate(x.ap)}</td></tr>`))}</tbody></table></div>
      ${lasts.length ? `<h3 class="subh">Last-place seasons, worst first</h3>
      <div class="scroll"><table class="table"><thead><tr><th>#</th><th style="text-align:left">Last place</th><th>Record</th><th>PPG</th><th>vs. league</th><th>All-play</th></tr></thead><tbody>
      ${midCap(lasts.map((x, i) => `<tr><td class="rk">${i + 1}</td><td class="t">${who(x)}</td><td>${wl(x.st.wins, x.st.losses, x.st.ties)}</td><td>${f1(x.ppg)}</td><td class="${x.vs >= 0 ? 'up' : 'down'}">${pctS(x.vs)}</td><td>${rate(x.ap)}</td></tr>`))}</tbody></table></div>` : ''}
      <span class="note">Ranked by all-play: how often a team would have won playing every other team every week, which takes schedule luck out. vs. league = points per game compared with that year's league average.</span>`));
  }

  // Streaks and droughts (regular season; streaks carry over between seasons).
  const seq = {};
  seasons.forEach(S => S.games.filter(g => !g.playoff && g.week <= S.scoredThrough).slice().sort((a, b) => a.week - b.week).forEach(g => {
    [[g.a, g.ap, g.bp], [g.b, g.bp, g.ap]].forEach(([r, me, th]) => { const o = S.ownerOf[r]; (seq[o] = seq[o] || []).push({ res: me > th ? 'W' : me < th ? 'L' : 'T', season: S.season, week: g.week }); });
  }));
  const nowIds = new Set(M.seasons[0] ? M.seasons[0].rids.map(r => M.seasons[0].ownerOf[r]) : []);
  const streaks = [];
  Object.keys(seq).forEach(o => { const list = seq[o]; let cur = null; let n = 0; let start = null;
    list.forEach((x, i) => { if (x.res === cur) n++; else { if (cur) streaks.push({ o, res: cur, n, from: start, to: list[i - 1], active: false }); cur = x.res; n = 1; start = x; } });
    if (cur) streaks.push({ o, res: cur, n, from: start, to: list[list.length - 1], active: nowIds.has(o) }); });
  if (streaks.length) {
    const span = x => `${x.from.season} W${x.from.week} → ${x.to.season} W${x.to.week}${x.active ? ' <span class="up">· active</span>' : ''}`;
    const stTable = (res, label) => `<div class="scroll"><table class="table"><thead><tr><th>Manager</th><th>${label}</th><th style="text-align:left">Span</th></tr></thead><tbody>
      ${streaks.filter(x => x.res === res).sort((a, b) => b.n - a.n).slice(0, 5).map(x => `<tr><td class="t"><a href="${mlink(x.o)}" style="text-decoration:none">${name(x.o)}</a></td><td class="${res === 'W' ? 'up' : 'down'}">${x.n}</td><td style="text-align:left;font-family:var(--font)">${span(x)}</td></tr>`).join('')}</tbody></table></div>`;
    const active = streaks.filter(x => x.active && x.res !== 'T').sort((a, b) => b.n - a.n).slice(0, 8);
    const dr = M.leaderboard.map(c => { const mine = done.filter(S => S.rids.some(r => S.ownerOf[r] === c.id));
      const t = mine.filter(S => S.champion != null && S.ownerOf[S.champion] === c.id).map(S => S.season).pop() || null;
      const p2 = mine.filter(S => S.rids.some(r => S.ownerOf[r] === c.id && S.playoffRids.has(r))).map(S => S.season).pop() || null;
      return { id: c.id, yrs: mine.length, t, p: p2 }; }).filter(x => x.yrs).sort((a, b) => (a.t || '0').localeCompare(b.t || '0') || (a.p || '0').localeCompare(b.p || '0'));
    out.push(section(`<div class="head"><h2>Streaks &amp; droughts</h2><span class="note">Regular season</span></div>
      ${active.length ? `<div class="chips">${active.map(x => `<a class="tag ${x.res === 'W' ? 'up' : 'down'} streak" href="${mlink(x.o)}"><b>${x.res}${x.n}</b> ${name(x.o)}</a>`).join('')}</div>` : ''}
      <div class="two"><div><h3 class="subh">Longest win streaks</h3>${stTable('W', 'Wins')}</div><div><h3 class="subh">Longest losing streaks</h3>${stTable('L', 'Losses')}</div></div>
      <h3 class="subh">Droughts</h3>
      <div class="scroll"><table class="table"><thead><tr><th>Manager</th><th>Seasons</th><th>Last playoffs</th><th>Last title</th></tr></thead><tbody>
      ${dr.map(x => `<tr><td class="t">${nowDot(x.id)}<a href="${mlink(x.id)}" style="text-decoration:none">${name(x.id)}</a></td><td>${x.yrs}</td><td>${x.p || '<span class="down">never</span>'}</td><td>${x.t ? `<span class="gold-t">★ ${x.t}</span>` : '<span class="note">never</span>'}</td></tr>`).join('')}</tbody></table></div>
      <span class="note">${NOW_NOTE}Streak chips are the ones still going. Streaks carry over from one season to the next. Droughts count finished seasons.</span>`));
  }

  // Player hall of fame: starter points only.
  const starts = []; const seasonP = {}; const started = {};
  seasons.forEach(S => { const lastW = Math.min(S.scoredThrough, S.lastWeek);
    for (let w = 1; w <= lastW; w++) Object.values(S.byWeek[w] || {}).forEach(m => { const o = S.ownerOf[m.roster_id];
      (m.starters || []).forEach(p => { if (!p || p === '0') return; const pts = (m.players_points || {})[p] || 0;
        starts.push({ p, pts, o, S, w });
        if (w < S.playoffWeekStart) { const k = S.season + '|' + o + '|' + p; seasonP[k] = (seasonP[k] || 0) + pts; }
        if (['K', 'DEF'].indexOf(M.playerPos(p)) < 0) { const k = o + '|' + p; const x = started[k] = started[k] || { n: 0, pts: 0 }; x.n++; x.pts += pts; } }); }); });
  if (starts.length) {
    const pos = p => `<span class="note">${esc(M.playerPos(p) || '')}</span>`;
    const top = starts.sort((a, b) => b.pts - a.pts).slice(0, 10);
    const topS = Object.keys(seasonP).map(k => { const [sn, o, p] = k.split('|'); return { sn, o, p, pts: seasonP[k] }; }).sort((a, b) => b.pts - a.pts).slice(0, 10);
    const sig = {}; Object.keys(started).forEach(k => { const [o, p] = k.split('|'); const v = started[k]; if (!sig[o] || v.n > sig[o].n || (v.n === sig[o].n && v.pts > sig[o].pts)) sig[o] = { p, n: v.n, pts: v.pts }; });
    out.push(section(`<div class="head"><h2>Player hall of fame</h2><span class="note">Starter points only</span></div>
      <h3 class="subh">Best single-game starts</h3>
      <div class="scroll"><table class="table"><thead><tr><th>Player</th><th style="text-align:left">Started by</th><th>When</th><th>Pts</th></tr></thead><tbody>
      ${top.map(x => { const key = gameKey(x.S, x.w, ridOf(x.S, x.o)); return `<tr><td class="t">${player(x.p)} ${pos(x.p)}</td><td class="t" style="font-weight:400">${name(x.o)}</td><td>${key ? `<button type="button" class="linkbtn" data-matchup="${key}">${x.S.season} · W${x.w}</button>` : x.S.season + ' · W' + x.w}</td><td>${f2(x.pts)}</td></tr>`; }).join('')}</tbody></table></div>
      <h3 class="subh">Best seasons on a roster</h3>
      <div class="scroll"><table class="table"><thead><tr><th>Player</th><th style="text-align:left">Team</th><th>Year</th><th>Pts</th></tr></thead><tbody>
      ${topS.map(x => `<tr><td class="t">${player(x.p)} ${pos(x.p)}</td><td class="t" style="font-weight:400">${name(x.o)}</td><td>${x.sn}${seasonOf(x.sn) && seasonOf(x.sn).status !== 'complete' ? '*' : ''}</td><td>${f1(x.pts)}</td></tr>`).join('')}</tbody></table></div>
      <h3 class="subh">Signature players</h3>
      <div class="sigs">${M.leaderboard.filter(c => sig[c.id]).map(c => `<div class="sig"><span class="note">${name(c.id)}</span><b>${player(sig[c.id].p)}</b><span class="note num">${sig[c.id].n} starts · ${f1(sig[c.id].pts)} pts</span></div>`).join('')}</div>
      <span class="note">Regular season and playoffs for single games; regular season for full seasons. Signature player = most starts for that manager (kickers and defenses left out).${seasons.some(S => S.status !== 'complete') ? ' * = season in progress.' : ''} Tap a week for the game.</span>`));
  }

  // Bench heartbreaks: losses the manager's own best lineup would have won.
  const hb = [];
  seasons.forEach(S => S.games.filter(g => g.week <= S.scoredThrough && g.ap !== g.bp).forEach(g => {
    const lose = g.ap < g.bp; const lr = lose ? g.a : g.b; const lp = lose ? g.ap : g.bp; const wr = lose ? g.b : g.a; const wp = lose ? g.bp : g.ap;
    const m = S.byWeek[g.week] && S.byWeek[g.week][lr]; if (!m) return;
    const taxi = (S.taxi && S.taxi[lr]) || new Set();
    const pool = m.players.filter(p => !taxi.has(p) || m.starters.indexOf(p) >= 0);
    const best = Math.max(optimalPoints(S.startSlots || S.slots, pool, m.players_points || {}, S.posOf), lp);
    if (best > wp) hb.push({ S, g, lr, wr, lp, wp, best });
  }));
  if (hb.length) {
    const count = {}; hb.forEach(x => { const o = x.S.ownerOf[x.lr]; count[o] = (count[o] || 0) + 1; });
    const cnt = Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, 8); const mx = count[cnt[0]];
    out.push(section(`<div class="head"><h2>Bench heartbreaks</h2><span class="note">Losses the bench would have won</span></div>
      <div class="scroll"><table class="table"><thead><tr><th>Game</th><th>Score</th><th>Best lineup</th><th>Would've won by</th></tr></thead><tbody>
      ${hb.sort((a, b) => (b.best - b.wp) - (a.best - a.wp)).slice(0, 10).map(x => { const key = gameKey(x.S, x.g.week, x.lr); const when = `${x.S.season} · Week ${x.g.week}${x.g.playoff ? ' · Playoffs' : ''}`;
        return `<tr><td class="t"><b>${name(x.S.ownerOf[x.lr])}</b> <span class="note">lost to</span> <span style="font-weight:400">${name(x.S.ownerOf[x.wr])}</span><br><span class="note" style="font-weight:400">${key ? `<button type="button" class="linkbtn" data-matchup="${key}">${when}</button>` : when}</span></td>
        <td style="color:#C9D3D2">${f2(x.lp)}–${f2(x.wp)}</td><td>${f2(x.best)}</td><td class="down" style="font-weight:600">+${f1(x.best - x.wp)}</td></tr>`; }).join('')}</tbody></table></div>
      <h3 class="subh">Most heartbreaks</h3>
      <div class="rows">${cnt.map(o => `<a class="row hbc-row" href="${mlink(o)}"><span style="font-size:14px">${name(o)}</span><span class="bar"><i style="width:${count[o] / mx * 100}%;background:#F0907A"></i></span><span class="num" style="text-align:right">${count[o]}</span></a>`).join('')}</div>
      <span class="note">Best lineup = the most that week's roster could have scored. The red number is how much it would have won by. Tap a game for the lineups.</span>`));
  }

  // Consistency: spread of weekly scores.
  const cons = M.leaderboard.map(c => { const xs = [];
    seasons.forEach(S => S.rids.forEach(r => { if (S.ownerOf[r] !== c.id) return; S.regWeeks.forEach(w => { if (w <= S.scoredThrough && S.byWeek[w] && S.byWeek[w][r]) xs.push(S.byWeek[w][r].points); }); }));
    if (xs.length < 4) return null; xs.sort((a, b) => a - b);
    const mn = sum(xs) / xs.length; const q = f => xs[Math.min(xs.length - 1, Math.floor(f * (xs.length - 1)))];
    return { id: c.id, n: xs.length, mean: mn, sd: Math.sqrt(sum(xs.map(x => (x - mn) * (x - mn))) / xs.length), min: xs[0], q1: q(0.25), med: q(0.5), q3: q(0.75), max: xs[xs.length - 1] }; }).filter(Boolean).sort((a, b) => a.sd - b.sd);
  if (cons.length > 1) {
    const lo = Math.floor(Math.min.apply(null, cons.map(x => x.min)) / 20) * 20; const hi = Math.ceil(Math.max.apply(null, cons.map(x => x.max)) / 20) * 20;
    const X = v => ((v - lo) / (hi - lo) * 100).toFixed(1);
    const ticks = []; for (let v = lo; v <= hi; v += 20) ticks.push(`<span style="left:${X(v)}%">${v}</span>`);
    out.push(section(`<div class="head"><h2>Consistency rating</h2><span class="note">Weekly scores · regular season</span></div>
      <div class="scroll"><div class="cons">
      <div class="cons-row cons-head"><span>Manager</span><div class="cons-axis">${ticks.join('')}</div><span>Avg</span><span>Swing</span></div>
      ${cons.map((x, i) => `<a class="cons-row" href="${mlink(x.id)}"><span class="name">${name(x.id)}${i === 0 ? ' <span class="up cons-tag">steadiest</span>' : i === cons.length - 1 ? ' <span class="down cons-tag">wildest</span>' : ''}</span>
        <div class="cons-plot"><i class="cons-range" style="left:${X(x.min)}%;width:${X(x.max) - X(x.min)}%"></i><i class="cons-box" style="left:${X(x.q1)}%;width:${X(x.q3) - X(x.q1)}%"></i><i class="cons-med" style="left:${X(x.med)}%"></i></div>
        <span class="num">${f1(x.mean)}</span><span class="num" style="color:#C9D3D2">±${f1(x.sd)}</span></a>`).join('')}
      </div></div>
      <span class="note">Line = lowest to highest week. Box = the middle half of their weeks. White tick = a typical week. Swing = how far a usual week lands from their average. Sorted steadiest to wildest.</span>`));
  }

  return out.join('') + parts.rec.join('');
}

function allTimeParts() {
  const done = completed();
  const first = M.seasons.length ? M.seasons[M.seasons.length - 1].season : '';
  const main = []; const rec = [];
  let out = main;
  out.push(section(`<div class="eyebrow">${MARK} ${esc(LG.name)} · all-time archive since ${first}</div>
    <h1>Every title, record and trade <span class="soft">since the league began.</span></h1>
    ${searchForm('home-q', '')}`, 'hero'));

  const reign = done.find(s => s.champion);
  if (reign) {
    const id = reign.ownerOf[reign.champion];
    const st = reign.st[reign.champion];
    const c = M.career[id];
    out.push(`<section class="paper"><div class="wrap">
      <div class="line2"><span class="label">Reigning champion</span>${TROPHY(GOLD, 26)}</div>
      <a href="${mlink(id)}" class="big" style="text-decoration:none">${name(id)} <span class="soft">${reign.season}</span></a>
      <div class="stats"><div><span>Record</span><span>${wl(st.wins, st.losses, st.ties)}</span></div>
      <div><span>Points for</span><span>${comma(st.pf)}</span></div>
      <div><span>Titles</span><span>${c.titles}</span></div></div></div></section>`);
  }

  if (done.length) {
    out.push(section(`<h2>Trophy case</h2><div class="rows">${capList(done.map(s => `
      <a class="row r-trophy" href="${PX}s${s.season}"><span class="year">${s.season}</span>
      <span class="stack"><span class="name">${s.champion ? name(s.ownerOf[s.champion]) : '—'}</span>
      <span class="sub">Runner-up ${s.runnerUp ? name(s.ownerOf[s.runnerUp]) : '—'} · Last ${s.lastPlace ? name(s.ownerOf[s.lastPlace]) : '—'}</span></span>
      ${TROPHY(GOLD)}</a>`), 5)}</div>`));

    out.push(section(`<div class="head"><h2>Wall of Shame</h2><span class="note">${LG.format === 'dynasty' ? 'Worst record, every year' : 'Toilet bowl losers, every year'}</span></div>
      <div class="rows">${capList(done.filter(s => s.lastPlace).map(s => { const st = s.st[s.lastPlace]; return `
      <a class="row r-trophy" href="${mlink(s.ownerOf[s.lastPlace])}"><span class="year">${s.season}</span>
      <span class="stack"><span class="name">${name(s.ownerOf[s.lastPlace])}</span><span class="sub">${s.toiletBowl ? 'Lost the toilet bowl · ' : ''}${wl(st.wins, st.losses, st.ties)} regular season</span></span>${DOWN}</a>`; }), 5)}</div>`));
  }

  const lb = M.leaderboard;
  // Per-season mode divides by seasons played. The season in progress counts as the share of its regular season played.
  const curS = M.seasons.find(S => S.isCurrent && S.status !== 'complete');
  const yrsOf = c => c.bySeason.reduce((t, b) => {
    if (!(curS && b.season === curS.season)) return t + 1;
    return t + Math.min(1, (curS.st[b.rid] ? curS.st[b.rid].games : 0) / Math.max(1, curS.playoffWeekStart - 1));
  }, 0);
  const doneYrs = c => c.bySeason.filter(b => !(curS && b.season === curS.season)).length;
  const atRow = (c, avg) => {
    const y = Math.max(yrsOf(c), 1e-9); const dy = doneYrs(c);
    const rec = avg ? f1(c.wins / y) + '–' + f1(c.losses / y) + (c.ties ? '–' + f1(c.ties / y) : '') : wl(c.wins, c.losses, c.ties);
    return { name: nowDot(c.id) + name(c.id), href: mlink(c.id), wl: rec,
      tag: c.titles ? ` <span class="note gold-t">${'★'.repeat(Math.min(c.titles, 5))}</span>` : '',
      v: { wins: c.winPct, pf: avg ? c.pf / y : c.pf, pa: avg ? c.pa / y : c.pa, maxPf: avg ? c.maxPf / y : c.maxPf, ap: c.allPlayPct,
        seasons: c.bySeason.length, titles: avg ? (dy ? c.titles / dy : 0) : c.titles, tie: avg ? c.pf / y : c.pf } };
  };
  const atCols = avg => standingsColumns([{ key: 'seasons', label: 'Yrs', sortable: true, cell: r => cellNum(String(r.v.seasons), '#8A9C9F') }])
    .concat([{ key: 'titles', label: avg ? 'Titles/yr' : 'Titles', sortable: true, cell: r => cellNum(avg ? r.v.titles.toFixed(2) : String(r.v.titles)) }]);
  out.push(section(`<div class="head"><h2>All-time standings</h2><div class="modeswitch" role="group" aria-label="Totals or per-season averages" data-mode="total">
      <button type="button" class="on" data-atmode="total" aria-pressed="true">Total</button><button type="button" data-atmode="avg" aria-pressed="false">Per season</button></div></div>
    <div data-at="total">${sortTable(atCols(false), lb.map(c => atRow(c, false)), { key: 'wins' })}
      <span class="note">${NOW_NOTE}Regular season · tap a column to sort. W–L sorts by win %. ★ = titles.</span></div>
    <div data-at="avg" hidden>${sortTable(atCols(true), lb.map(c => atRow(c, true)), { key: 'wins' })}
      <span class="note">${NOW_NOTE}Regular season, averaged per season played${curS ? ` (${curS.season} counts as the part played so far)` : ''}. Win % and all-play are already rates. Titles/yr counts finished seasons only.</span></div>`));
  out.push(section(`<div class="head"><h2>Manager Score</h2><span class="note">Career · 0–100 · 50 is average</span></div>
    <div class="rows">${lb.map((c, i) => {
      const best = i === 0; const worst = i === lb.length - 1 && lb.length > 1;
      const color = best ? GOLD : worst ? '#F0907A' : '#7E9093';
      return `<details class="sdd"><summary class="row r-score"><span class="num" style="font-size:13px;color:${best ? GOLD : '#8A9C9F'}">${i + 1}</span>
        <span class="stack" style="gap:7px"><span style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><a class="name" href="${mlink(c.id)}">${name(c.id)}</a>
        ${best ? '<span class="tag gold">Best manager</span>' : ''}${worst ? '<span class="tag down">Worst manager</span>' : ''}</span>
        <span class="bar"><i style="width:${c.score}%;background:${color}"></i></span></span>
        <span class="val">${Math.round(c.score)}</span></summary>${scoreParts(careerPartRows(c), mlink(c.id), 'Career')}</details>`;
    }).join('')}</div><span class="note">Tap a row for the score's parts. Tap a name for the manager's profile.</span>`));
  if (LG.format === 'dynasty' && M.scout && Object.keys(M.scout).length) {
    const sc = Object.values(M.scout).sort((x, y) => y.score - x.score);
    out.push(section(`<div class="head"><h2>Scout grade</h2><span class="note">Rookie drafting · 0–100 · 50 is average</span></div>
      <div class="rows">${sc.map((x, i) => `<a class="row r-score" href="${mlink(x.id)}"><span class="num" style="font-size:13px;color:${i === 0 ? GOLD : '#8A9C9F'}">${i + 1}</span>
        <span class="stack" style="gap:7px"><span class="name">${name(x.id)}</span><span class="bar"><i style="width:${x.score}%;background:${i === 0 ? GOLD : '#7E9093'}"></i></span></span>
        <span class="val">${Math.round(x.score)}</span></a>`).join('')}</div>
      <span class="note">From every rookie draft: value per pick vs. slot (60%), hit rate (25%) and elite rate (15%), with young picks counting less. It’s also the draft part of the Manager Score in dynasty (20%). <a href="${PX}drafts">Rookie drafts →</a></span>`));
  }

  // Everything from here to the head-to-head grid lives on the Records tab.
  out = rec;
  // Streaks have their own section (Streaks & droughts), so only single games here.
  const gameRecs = M.records.filter(r => !/streak/i.test(r.label || r.title || r.name || ''));
  if (gameRecs.length) {
    out.push(section(`<h2>Single-game records</h2><div class="tiles">${gameRecs.map(r => `
      ${(() => { const S = seasonOf(r.season); const key = r.week && r.owner ? gameKey(S, r.week, ridOf(S, r.owner)) : null;
        const inner = `${r.isNew ? '<span class="tag gold" style="align-self:flex-start">New record</span>' : ''}
      <span class="k">${esc(r.label)}</span><span class="v">${esc(r.display)}</span><span class="w">${esc(r.who)}</span>
      <span class="d">${r.season}${r.week ? ' · Week ' + r.week : ''}${r.detail ? ' · ' + esc(r.detail) : ''}</span>`;
        return key ? `<button type="button" class="tile tbtn" data-matchup="${key}">${inner}</button>` : `<div class="tile">${inner}</div>`; })()}`).join('')}</div>
    <span class="note">Tap a record to see that game's lineups.</span>`));
  }

  const byLuck = lb.slice().sort((a, b) => b.luck - a.luck);
  if (byLuck.length > 1) {
    const L = byLuck[0]; const U = byLuck[byLuck.length - 1];
    out.push(section(`<div class="head"><h2>Luck Index</h2><span class="note">Actual wins minus expected wins</span></div>
      <div class="cards"><a class="card" href="${mlink(L.id)}"><span class="k">Luckiest</span><span class="v up">${signed(L.luck)}</span><span class="name">${name(L.id)}</span></a>
      <a class="card" href="${mlink(U.id)}"><span class="k">Unluckiest</span><span class="v down">${signed(U.luck)}</span><span class="name">${name(U.id)}</span></a></div>
      <p class="lead">Expected wins come from all-play: each week, how many teams your score would have beaten.</p>
      <details class="calc"><summary>Career luck · every manager</summary><div class="calc-body" style="padding-top:4px"><div class="rows">
        <div class="row luck-row head-row"><span>Manager</span><span>Wins</span><span>Expected</span><span>Luck</span></div>
        ${byLuck.map(c => `<a class="row luck-row" href="${mlink(c.id)}"><span class="name" style="font-size:14px">${name(c.id)}</span>
          <span class="num">${f1(c.wins + c.ties / 2)}</span><span class="num" style="color:#8A9C9F">${f1(c.allPlay)}</span>${luckCell(c.luck)}</a>`).join('')}</div>
        <span class="note">Regular season, all years. Luck = wins minus expected wins.</span></div></details>`));
  }

  // Rivalries: the closest (most games, tightest series, playoff meetings) and the most lopsided.
  const riv = M.rivalry; const heist = M.heist;
  const pairs = Object.values(M.h2h).filter(x => x.games >= 3);
  // Lopsided score = win gap × the leader's win share, so 6–0 beats 8–2, and 8–2 beats 3–0.
  const lop = pairs.map(x => { const lead = x.aw >= x.bw; const w = Math.max(x.aw, x.bw); const l = Math.min(x.aw, x.bw);
    return { x, top: lead ? x.a : x.b, bot: lead ? x.b : x.a, w, l, score: (w - l) * (w / x.games) }; })
    .filter(p => p.w > p.l).sort((p, q) => q.score - p.score || q.w - p.w || q.x.margin - p.x.margin)[0] || null;
  const rivCard = (label, top, bot, rec, note) => `<a class="box" href="${PX}vs-${encodeURIComponent(top)}~${encodeURIComponent(bot)}" style="text-decoration:none">
      <span class="k note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">${label}</span>
      <div class="line2"><span class="name" style="font-weight:600">${name(top)} vs ${name(bot)}</span><span class="num">${rec}</span></div>
      <span class="note">${note}</span></a>`;
  if (riv || lop) {
    let html = '<h2>Rivalries</h2>';
    if (riv) html += rivCard('Closest rivalry', riv.a, riv.b, wl(riv.aw, riv.bw, riv.t),
      `${riv.games} games · average margin ${f1(riv.margin / riv.games)} pts${riv.playoff ? ' · ' + riv.playoff + ' playoff meeting' + (riv.playoff > 1 ? 's' : '') : ''}`);
    if (lop) html += rivCard('Most lopsided rivalry', lop.top, lop.bot, wl(lop.w, lop.l, lop.x.t),
      `${name(lop.top)} has won ${Math.round(lop.w / lop.x.games * 100)}% of ${lop.x.games} games · average margin ${f1(lop.x.margin / lop.x.games)} pts`);
    html += '<span class="note">Closest = most games, tightest series and playoff meetings (needs 3+ games). Most lopsided = win gap × the leader\'s win share. Tap one for the full head-to-head.</span>';
    out.push(section(html));
  }

  // All-time bests and worsts. Each single-play card opens its top 5 (or bottom 5); each career card drops down to every manager.
  const done2 = completed();
  const flat = f => [].concat.apply([], done2.map(f));
  const hdr = (t, cls) => `<span class="note${cls ? ' ' + cls : ''}" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">${t}</span>`;
  const gradeTag = g => (g ? `<span class="grade sm" style="background:${GRADE_COLORS[g]};margin-right:8px">${g}</span>` : '');
  const pickups = flat(S => [].concat.apply([], S.rids.map(r => (S.waivers[r].list || []).map(x => ({ S, r, ...x }))))).sort((p, q) => q.pts - p.pts).slice(0, 10);
  const finished = new Set(done2.map(S => S.season));
  const wins = [].concat.apply([], M.allTrades.filter(t => finished.has(t.season)).map(t => t.sides.map(sd => ({ t, sd })))).sort((p, q) => q.sd.net - p.sd.net).slice(0, 5);
  const steals = flat(S => (S.steal ? S.picks.filter(p => p.pos !== 'K' && p.pos !== 'DEF').map(p => ({ S, p })) : [])).sort((p, q) => q.p.value - p.p.value).slice(0, 5);
  const busts = flat(S => (S.bust ? S.picks.filter(p => p.round <= 3).map(p => ({ S, p })) : [])).sort((p, q) => p.p.value - q.p.value).slice(0, 5);
  const blunders = flat(S => (S.blunders || []).map(b => ({ S, b }))).sort((p, q) => q.b.gap - p.b.gap).slice(0, 5);
  // Each ranking: its card (the No. 1) and the rows its popup lists.
  RANKS = {};
  const cards = [];
  const rankCard = (key, title, cls, list, card, row) => {
    if (!list.length) return;
    RANKS[key] = { title, rows: list.map((x, i) => row(x, i + 1)).join('') };
    cards.push(`<details class="box career-dd"><summary style="list-style:none;cursor:pointer">${hdr(title + ' · tap for the ' + (cls === 'up' ? 'top' : 'bottom') + ' ' + list.length, cls)}${card(list[0])}</summary>
      <div class="rows" style="margin-top:8px">${RANKS[key].rows}</div></details>`);
  };
  const rrow = (n, attrs, main, sub, val, cls) => `<button type="button" class="row rowbtn" ${attrs} style="grid-template-columns:28px minmax(0,1fr) auto;text-align:left;width:100%">
    <span class="year">${n}</span><span class="stack"><span class="name" style="font-size:14px">${main}</span><span class="sub">${sub}</span></span><span class="num ${cls}" style="font-size:14px;display:flex;align-items:center">${val}</span></button>`;
  rankCard('pickup', 'Best waiver pickup', 'up', pickups,
    x => `<div class="line2"><span style="font-weight:600">${player(x.pid)} <span class="note">${esc(M.playerPos(x.pid))}</span></span><span class="num up">${signed(x.pts)} over repl.</span></div>
      <span class="note">${name(x.S.ownerOf[x.r])} · ${x.S.season} · added Week ${x.week}${x.bid ? ' for $' + x.bid : ''} · ${f1(x.raw)} pts in ${x.starts} start${x.starts === 1 ? '' : 's'}</span>`,
    (x, n) => `<a class="row" href="${mlink(x.S.ownerOf[x.r])}@${x.S.season}" data-close style="grid-template-columns:28px minmax(0,1fr) auto;text-decoration:none">
      <span class="year">${n}</span><span class="stack"><span class="name" style="font-size:14px">${player(x.pid)} <span class="note">${esc(M.playerPos(x.pid))}</span></span><span class="sub">${name(x.S.ownerOf[x.r])} · ${x.S.season} · Week ${x.week}${x.bid ? ' · $' + x.bid : ''} · ${f1(x.raw)} pts in ${x.starts} start${x.starts === 1 ? '' : 's'}</span></span><span class="num up" style="font-size:14px">${signed(x.pts)}</span></a>`);
  const others = x => x.t.sides.filter(o => o.owner !== x.sd.owner).map(o => name(o.owner)).join(' & ');
  rankCard('trade', 'Best trade win', 'up', wins.filter(x => x.sd.net > 0),
    x => `<div class="line2"><span style="font-weight:600">${name(x.sd.owner)} over ${others(x)}</span><span style="display:flex;align-items:center">${gradeTag(x.sd.grade)}<span class="num up">${signed(x.sd.net)}</span></span></div>
      <span class="note">${x.t.season} · ${tradeWhen(x.t)} · got ${x.sd.got.map(g => player(g.pid)).join(', ') || 'picks'} · ${LG.format === 'dynasty' ? 'value gained over four seasons' : 'value over replacement gained, rest of season'}</span>`,
    (x, n) => rrow(n, tradeAttr(x.t), `${name(x.sd.owner)} over ${others(x)}`, `${x.t.season} · ${tradeWhen(x.t)} · got ${x.sd.got.map(g => player(g.pid)).join(', ') || 'picks'}`, gradeTag(x.sd.grade) + signed(x.sd.net), 'up'));
  const pickRow = cls => (x, n) => rrow(n, `data-draft-team="${x.S.season}:${x.p.roster_id}"`, `${player(x.p.player_id)} <span class="note">${esc(x.p.pos)}</span>`,
    `${name(x.S.ownerOf[x.p.roster_id])} · ${x.S.season} · pick ${x.p.pick_no} · finished ${esc(x.p.pos)}${x.S.posRank[x.p.player_id] || '—'} · ${f1(x.p.pts)} pts`, signed(x.p.value, 0) + ' vs. slot', cls);
  if (LG.format !== 'dynasty') rankCard('steal', 'Best steal of the draft', 'up', steals,
    x => `<div class="line2"><span style="font-weight:600">${player(x.p.player_id)} <span class="note">${esc(x.p.pos)}</span></span><span class="num up">R${x.p.round} → ${esc(x.p.pos)}${x.S.posRank[x.p.player_id]}</span></div>
      <span class="note">${name(x.S.ownerOf[x.p.roster_id])} · ${x.S.season} · pick ${x.p.pick_no} · ${f1(x.p.pts)} pts</span>`, pickRow('up'));
  if (LG.format !== 'dynasty') rankCard('bust', 'Worst bust of the draft', 'down', busts,
    x => `<div class="line2"><span style="font-weight:600">${player(x.p.player_id)} <span class="note">${esc(x.p.pos)}</span></span><span class="num down">R${x.p.round} → ${esc(x.p.pos)}${x.S.posRank[x.p.player_id] || '—'}</span></div>
      <span class="note">${name(x.S.ownerOf[x.p.roster_id])} · ${x.S.season} · pick ${x.p.pick_no} · ${f1(x.p.pts)} pts</span>`, pickRow('down'));
  const blunderNote = b => (b.wouldHaveWon ? ' · would have won' : b.lostBy != null ? ' · lost by ' + f1(b.lostBy) : '');
  rankCard('blunder', 'Worst bench blunder', 'down', blunders,
    x => `<div class="line2"><span style="font-weight:600">${name(x.S.ownerOf[x.b.rid])}</span><span class="num down">${f1(x.b.gap)} pts</span></div>
      <span class="note">${x.S.season} · Week ${x.b.week} · left on the bench${blunderNote(x.b)}</span>`,
    (x, n) => { const key = gameKey(x.S, x.b.week, x.b.rid);
      return rrow(n, key ? `data-matchup="${key}"` : '', name(x.S.ownerOf[x.b.rid]), `${x.S.season} · Week ${x.b.week} · left on the bench${blunderNote(x.b)}`, f1(x.b.gap) + ' pts', 'down'); });

  // Career: waivers, trades and draft value. One card each with the best and worst; it drops down to every manager.
  if (M.seasons.length) {
    const a = allTimeTotals();
    const career = (title, k, ok, fmt, detail) => {
      const list = a.list.filter(ok || (() => true)).sort((p, q) => q[k] - p[k]);
      if (!list.length) return;
      const best = list[0]; const worst = list[list.length - 1];
      cards.push(`<details class="box career-dd"><summary style="list-style:none;cursor:pointer">${hdr(title + ' · tap for every manager')}
        <div class="line2" style="margin-top:4px"><span><span class="note up">Best</span> <span style="font-weight:600">${name(best.id)}</span></span><span class="num ${sign(best[k])}">${fmt(best[k])}</span></div>
        <div class="line2"><span><span class="note down">Worst</span> <span style="font-weight:600">${name(worst.id)}</span></span><span class="num ${sign(worst[k])}">${fmt(worst[k])}</span></div></summary>
        <div class="rows" style="margin-top:8px">${list.map((x, i) => `<a class="row" href="${mlink(x.id)}" style="grid-template-columns:28px minmax(0,1fr) auto;text-decoration:none">
          <span class="year">${i + 1}</span><span class="stack"><span class="name" style="font-size:14px">${name(x.id)}</span><span class="sub">${detail(x)}</span></span><span class="num ${sign(x[k])}" style="font-size:14px">${fmt(x[k])}</span></a>`).join('')}</div></details>`);
    };
    career('Waivers, career', 'waiver', null, v => signed(v) + ' over repl.', x => x.adds + ' pickup' + (x.adds === 1 ? '' : 's'));
    career('Trade +/−, career', 'trade', x => x.trades > 0, v => signed(v), x => x.trades + ' trade' + (x.trades === 1 ? '' : 's') + ' · value got minus value given');
    career('Draft value vs. slot, career', 'draft', x => x.drafts > 0, v => signed(v, 0), x => x.picks + ' picks in ' + x.drafts + ' draft' + (x.drafts === 1 ? '' : 's'));
  }
  if (cards.length) out.push(section(`<div class="head"><h2>All-time bests &amp; worsts</h2><span class="note">Finished seasons</span></div><div style="display:flex;flex-direction:column;gap:10px">${cards.join('')}</div>
    <span class="note">Single plays come from finished seasons. Career totals include ${M.seasons[0] && M.seasons[0].isCurrent ? M.seasons[0].season + ' so far' : 'every season'}, matching each manager\u2019s profile. Waiver pickups count points above a replacement-level starter at their position for every start.</span>`));

  // Schedule swap
  const swaps = lb.map(c => ({ c, s: M.swapCareer[c.id] })).filter(x => x.s && (x.s.actualW + x.s.actualL) > 0)
    .map(x => ({ ...x, diff: x.s.actualW - x.s.avgW })).sort((a, b) => b.diff - a.diff);
  if (swaps.length > 2) {
    const max = swaps[0]; const min = swaps[swaps.length - 1];
    out.push(section(`<h2>Schedule swap</h2><p class="lead">Your career record if you had played each other manager's schedule instead of your own.</p>
      <div class="scroll"><table class="table"><thead><tr><th>Manager</th><th>Actual</th><th>Swap avg</th><th>Best / worst</th></tr></thead><tbody>
      ${swaps.map(x => `<tr><td class="t"><a href="${mlink(x.c.id)}" style="text-decoration:none">${name(x.c.id)}</a>
        ${x === max && x.diff >= 1 ? ' <span class="tag up">Lucky</span>' : ''}${x === min && x.diff <= -1 ? ' <span class="tag down">Robbed</span>' : ''}</td>
        <td>${wl(x.s.actualW, x.s.actualL, x.s.actualT)}</td><td style="color:#C9D3D2">${Math.round(x.s.avgW)}–${Math.round(x.s.avgL)}</td>
        <td style="color:#8A9C9F">${x.s.bestW}–${x.s.bestL} / ${x.s.worstW}–${x.s.worstL}</td></tr>`).join('')}</tbody></table></div>`));
  }

  // Clutch
  const clutch = lb.filter(c => c.clutch != null && c.poGames >= 2).sort((a, b) => b.clutch - a.clutch);
  if (clutch.length) {
    out.push(section(`<div class="head"><h2>Clutch rating</h2><span class="note">Playoff vs. regular-season points per game</span></div>
      <div class="rows">${clutch.map(c => {
        const v = c.clutch * 100; const w = Math.min(50, Math.abs(v) * 3.5); const up = v >= 0;
        return `<a class="row" href="${mlink(c.id)}" style="grid-template-columns:minmax(0,1fr) 110px 64px">
          <span class="stack"><span class="name" style="font-size:14px">${name(c.id)}</span><span class="sub">${c.poGames} playoff games${c.titles ? ' · ' + c.titles + ' title' + (c.titles > 1 ? 's' : '') : ''}</span></span>
          <span class="bar thick" style="position:relative;overflow:visible"><i style="position:absolute;top:0;${up ? 'left' : 'right'}:50%;width:${w}%;background:${up ? '#5FC79B' : '#F0907A'}"></i>
          <i style="position:absolute;left:50%;top:-4px;width:1px;height:14px;background:#4A6168;border-radius:0"></i></span>
          <span class="num ${up ? 'up' : 'down'}" style="text-align:right;font-size:14px">${signed(v)}%</span></a>`;
      }).join('')}</div>`));
  }

  out = main;
  const fg = finishGrid();
  if (fg) out.push(fg);

  // Head-to-head grid
  if (lb.length > 1) {
    const ids = lb.map(c => c.id);
    const short = ids.map(id => esc(M.nameOf(id).slice(0, 4)));
    const head = '<tr><th></th>' + short.map((s, i) => `<th scope="col" title="${name(ids[i])}">${s}</th>`).join('') + '</tr>';
    const body = ids.map((a, i) => '<tr><th scope="row" class="rowh">' + short[i] + '</th>' + ids.map(b => {
      if (a === b) return '<td style="background:#13252A;color:#4A6168">—</td>';
      const r = M.h2hRecord(a, b);
      if (!r.games) return '<td style="background:#13252A;color:#4A6168">·</td>';
      const d = r.w - r.l; const al = Math.min(0.6, 0.14 + Math.abs(d) * 0.14);
      const bg = d > 0 ? `rgba(95,199,155,${al})` : d < 0 ? `rgba(240,144,122,${al})` : '#1A2F34';
      return `<td style="background:${bg}"><a class="h2hlink" href="${PX}vs-${encodeURIComponent(a)}~${encodeURIComponent(b)}" title="${name(a)} vs ${name(b)}: ${wl(r.w, r.l, r.t)}">${wl(r.w, r.l, r.t)}</a></td>`;
    }).join('') + '</tr>').join('');
    out.push(section(`<div class="head"><h2>Head-to-head</h2><span class="note">Row's record vs. column</span></div>
      <div class="scroll"><table class="h2h"><thead>${head}</thead><tbody>${body}</tbody></table></div>
      <span class="note">Green = the row's manager owns that matchup. Includes playoff games. Tap a box for the full head-to-head.</span>
      <a class="btn" href="${PX}vs-${encodeURIComponent(ids[0])}~${encodeURIComponent(ids[1])}">Compare two managers →</a>`));
  }
  return { main, rec };
}

// A section whose heading opens and closes it (no box), like the season page's Trades.
const ddSection = (title, note, body) => section(`<details class="calc trades-dd"><summary><h2>${title}</h2><span class="note">${note}</span></summary><div class="calc-body">${body}</div></details>`);
const luckCell = x => `<span class="num ${sign(x)}" style="font-size:14px;text-align:right">${signed(x)}</span>`;

// ---------- Season ----------
const HL = ['#E8B04B', '#C9D3D2', '#F0907A', '#6FB7E0', '#B59CE6'];
// Before any clicks: champion gold, runner-up silver, last place brown.
const HL_DEFAULT = ['#E8B04B', '#C9D3D2', '#A9713F'];

function powerChart(S, highlight, pal = HL) {
  const weeks = S.regWeeks.length;
  if (weeks < 2) return '<p class="lead">The chart appears after Week 2.</p>';
  const n = S.rids.length;
  const x = i => 24 + i * (316 / (weeks - 1));
  const y = r => 10 + (r - 1) * (190 / Math.max(1, n - 1));
  const mid = Math.ceil(n / 2);
  const line = (rid, color, width) => `<polyline fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" points="${S.power[rid].map((r, i) => x(i).toFixed(1) + ',' + y(r).toFixed(1)).join(' ')}"/>`;
  const base = S.rids.filter(r => highlight.indexOf(r) < 0).map(r => line(r, '#3B5258', 1.5)).join('');
  const top = highlight.slice().reverse().map(r => { const c = pal[highlight.indexOf(r)] || HL[highlight.indexOf(r)]; const last = S.power[r][weeks - 1];
    return line(r, c, 2.6) + `<circle cx="${x(weeks - 1)}" cy="${y(last)}" r="3.5" fill="${c}"/>`; }).join('');
  const midW = Math.ceil(weeks / 2);
  return `<div class="scroll"><svg viewBox="0 0 350 232" width="100%" style="max-width:560px;display:block" role="img" aria-label="Weekly power rankings by points for">
    <g stroke="#1F3237" stroke-width="1"><line x1="24" y1="${y(1)}" x2="340" y2="${y(1)}"/><line x1="24" y1="${y(mid)}" x2="340" y2="${y(mid)}"/><line x1="24" y1="${y(n)}" x2="340" y2="${y(n)}"/></g>
    <g fill="#8A9C9F" font-size="10"><text x="0" y="${y(1) + 3.5}">1</text><text x="0" y="${y(mid) + 3.5}">${mid}</text><text x="0" y="${y(n) + 3.5}">${n}</text>
    <text x="${x(0)}" y="224" text-anchor="middle">W1</text><text x="${x(midW - 1)}" y="224" text-anchor="middle">W${midW}</text><text x="340" y="224" text-anchor="end">W${weeks}</text></g>
    ${base}${top}
    <polyline id="phover" fill="none" stroke="#F1F4F3" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round" points="" pointer-events="none"/>
    <g class="ppts">${S.rids.map(r => S.power[r].map((rk, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(rk).toFixed(1)}" r="5" data-rid="${r}" data-i="${i}" tabindex="-1"/>`).join('')).join('')}</g>
    <circle id="pdot" r="4" fill="#F1F4F3" stroke="#0C171A" stroke-width="1.5" pointer-events="none" style="display:none"/>
    </svg></div><div class="ptip" id="ptip" hidden></div>`;
}

// Hover (or tap) a point on the power rankings chart to see that team's week: rank, total PF, that week's score.
function powerWeekData(S) {
  if (S._powerData) return S._powerData;
  const out = {};
  S.rids.forEach(r => { let cum = 0; out[r] = S.regWeeks.map(w => { const p = S.byWeek[w][r] ? S.byWeek[w][r].points : 0; cum += p; return { w, p, cum }; }); });
  S._powerData = out;
  return out;
}
function bindPowerHover(S) {
  const box = document.getElementById('power');
  if (!box || box.dataset.hover) return;
  box.dataset.hover = '1';
  const data = powerWeekData(S);
  const show = c => {
    const svg = box.querySelector('svg'); const tip = document.getElementById('ptip');
    if (!svg || !tip) return;
    const r = Number(c.dataset.rid); const i = Number(c.dataset.i);
    const d = data[r][i]; const rank = S.power[r][i];
    const prev = i > 0 ? S.power[r][i - 1] : null;
    const move = prev == null || prev === rank ? '' : prev > rank ? ` <span class="up">▲${prev - rank}</span>` : ` <span class="down">▼${rank - prev}</span>`;
    tip.innerHTML = `<b>${name(S.ownerOf[r])}</b><span>Week ${d.w}</span><span>Rank <b class="num">${rank}</b>${move} · PF <b class="num">${comma(d.cum)}</b></span><span>Scored <b class="num">${f2(d.p)}</b> that week</span>`;
    tip.hidden = false;
    const pts = S.power[r].map((rk, k) => { const cc = svg.querySelector(`circle[data-rid="${r}"][data-i="${k}"]`); return cc.getAttribute('cx') + ',' + cc.getAttribute('cy'); }).join(' ');
    svg.querySelector('#phover').setAttribute('points', pts);
    const dot = svg.querySelector('#pdot'); dot.setAttribute('cx', c.getAttribute('cx')); dot.setAttribute('cy', c.getAttribute('cy')); dot.style.display = '';
    const br = box.getBoundingClientRect(); const cr = c.getBoundingClientRect();
    const left = Math.min(Math.max(cr.left - br.left + cr.width / 2 - tip.offsetWidth / 2, 0), br.width - tip.offsetWidth);
    let top = cr.top - br.top - tip.offsetHeight - 10; if (top < 0) top = cr.bottom - br.top + 10;
    tip.style.left = left + 'px'; tip.style.top = top + 'px';
  };
  const hide = () => {
    const tip = document.getElementById('ptip'); if (tip) tip.hidden = true;
    const svg = box.querySelector('svg'); if (!svg) return;
    const h = svg.querySelector('#phover'); if (h) h.setAttribute('points', '');
    const dot = svg.querySelector('#pdot'); if (dot) dot.style.display = 'none';
  };
  box.addEventListener('pointerover', e => { const c = e.target.closest('circle[data-rid]'); if (c) show(c); });
  box.addEventListener('click', e => { const c = e.target.closest('circle[data-rid]'); if (c) show(c); else hide(); });
  box.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
}

// Series history between this week's opponents (games before this week).
function matchupPreview(S, ra, rb, week) {
  const a = S.ownerOf[ra]; const b = S.ownerOf[rb];
  const r = M.h2hRecord(a, b);
  const past = r.list.filter(g => !(g.season === S.season && g.week >= week)).sort((x, y) => Number(y.season) - Number(x.season) || y.week - x.week);
  const sa = S.st[ra]; const sb = S.st[rb];
  const ppg = st => (st.games ? f1(st.pf / st.games) : '—');
  let series;
  if (!past.length) series = 'First meeting';
  else {
    const w = past.filter(g => g.mine > g.theirs).length; const l = past.filter(g => g.mine < g.theirs).length;
    series = w === l ? `Series tied ${w}–${l}` : `${w > l ? name(a) : name(b)} leads ${Math.max(w, l)}–${Math.min(w, l)}`;
    const last = past[0];
    series += ` · last met ${last.season} W${last.week}, ${last.mine > last.theirs ? name(a) : last.mine < last.theirs ? name(b) : 'tie'} ${f2(Math.max(last.mine, last.theirs))}–${f2(Math.min(last.mine, last.theirs))}`;
  }
  return `<div class="preview"><span>${series}</span><span>This season: ${wl(sa.wins, sa.losses, sa.ties)} · ${ppg(sa)} PPG vs ${wl(sb.wins, sb.losses, sb.ties)} · ${ppg(sb)} PPG</span>
    <a href="${PX}vs-${encodeURIComponent(a)}~${encodeURIComponent(b)}">Full head-to-head →</a></div>`;
}

// Title (and playoff) odds table; rebuilt when the live win chances come in.
function oddsSection(S) {
  if (!S.odds || S.champion) return '';
  const nm = r => name(S.ownerOf[r]);
  const ml = r => mlink(S.ownerOf[r]);
      const O = S.odds;
      const pctLabel = x => { const p = x * 100; return p >= 99.5 && p < 100 ? '>99%' : p > 0 && p < 0.5 ? '<1%' : Math.round(p) + '%'; };
      const rows = S.rids.slice().sort((a, b) => O.byRid[b].title - O.byRid[a].title || O.byRid[b].playoffs - O.byRid[a].playoffs);
      const showPlayoffs = !O.bracketLive;
      const fav = rows[0];
      return section(`<div class="head"><h2>${showPlayoffs ? 'Playoff and title odds' : 'Title odds'}</h2><span class="note">${CONFIG.simulations.toLocaleString()} simulated seasons</span></div>
        <p class="lead">${nm(fav)} is the title favorite at ${pctLabel(O.byRid[fav].title)}.</p>
        <div class="scroll"><table class="table"><thead><tr><th>Team</th>${showPlayoffs ? '<th>Playoffs</th>' : ''}${showPlayoffs && O.byeCount ? '<th>Bye</th>' : ''}<th>Final</th><th>Title</th></tr></thead><tbody>
        ${rows.map((r, i) => { const o = O.byRid[r]; const st = S.st[r];
          return `<tr><td class="t"><a href="${ml(r)}" style="text-decoration:none">${nm(r)}</a> <span class="note">${wl(st.wins, st.losses, st.ties)}</span></td>
            ${showPlayoffs ? `<td>${pctLabel(o.playoffs)}</td>` : ''}${showPlayoffs && O.byeCount ? `<td>${pctLabel(o.bye)}</td>` : ''}<td style="color:#C9D3D2">${pctLabel(o.final)}</td>
            <td><span style="display:inline-flex;align-items:center;gap:8px;justify-content:flex-end"><span class="bar thick" style="width:60px;display:inline-block"><i style="width:${o.title * 100}%;background:${i === 0 ? GOLD : '#C9D3D2'}"></i></span>${pctLabel(o.title)}</span></td></tr>`; }).join('')}</tbody></table></div>
        <span class="note">${showPlayoffs ? 'Every remaining regular-season game, then the playoff bracket (top ' + S.playoffTeams + (O.byeCount ? ', with first-round byes for the top ' + O.byeCount : '') + '), is played out using each team\'s scoring this season.' : 'The rest of the bracket is played out using each team\'s scoring this season. Games already played count as they happened.'}</span>`);
}

function liveGames(S, week, list) {
  const groups = {};
  (list || []).forEach(m => { if (m.matchup_id != null) (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m); });
  const games = Object.values(groups).filter(g => g.length === 2);
  if (!games.length) return '<p class="lead">No matchups this week.</p>';
  const final = week <= S.scoredThrough;
  return games.map(([a, b]) => {
    const aLead = a.points >= b.points;
    return `<div class="box mclick" data-matchup="${S.season}:${week}:${a.matchup_id}" role="button" tabindex="0" aria-label="Lineups and player stats"><div class="top-line"><span>Week ${week}</span><span>${final ? 'Final' : 'Live'} · tap for lineups</span></div><div class="game">
      <a class="${aLead ? 'lead-t' : 'trail-t'}" href="${mlink(S.ownerOf[a.roster_id])}" style="text-decoration:none">${name(S.ownerOf[a.roster_id])}</a><span class="score">${f2(a.points || 0)}</span>
      <a class="${aLead ? 'trail-t' : 'lead-t'}" href="${mlink(S.ownerOf[b.roster_id])}" style="text-decoration:none">${name(S.ownerOf[b.roster_id])}</a><span class="score">${f2(b.points || 0)}</span></div>
      ${final ? '' : `<div class="wp" data-wp="${a.roster_id}-${b.roster_id}">${wpHtml(S, a.roster_id, b.roster_id)}</div>`}
      ${matchupPreview(S, a.roster_id, b.roster_id, week)}</div>`;
  }).join('');
}
// Win-chance bar for a matchup card (filled in once the player-level sim has run).
function wpHtml(S, a, b) {
  const W = S.liveWP; if (!W || !W.byRid[a] || !W.byRid[b]) return '';
  const pa = W.byRid[a].win; const pct = x => { const p = x * 100; return p > 99.5 ? '>99%' : p < 0.5 ? '<1%' : Math.round(p) + '%'; };
  return `<div class="wp-row"><span class="note">${W.live ? 'Live win chance' : 'Pregame win chance'}</span><span class="note">Projected ${f1(W.byRid[a].proj)}–${f1(W.byRid[b].proj)}</span></div>
    <div class="wp-bar" role="img" aria-label="${pct(pa)} to ${pct(1 - pa)}"><i style="width:${(pa * 100).toFixed(1)}%"></i></div>
    <div class="wp-row"><b class="num">${pct(pa)}</b><b class="num">${pct(1 - pa)}</b></div>`;
}
// Runs the player-level sim: once a week in the regular season (pregame), every refresh in the playoffs (live).
async function runWinChances(S, week) {
  const live = week >= S.playoffWeekStart;
  if (!live && S.liveWP && S.liveWP.week === week) return paintWinChances(S);
  try {
    const r = await winChances(S, M, week, live);
    if (!r || !Object.keys(r.byRid).length) return;
    r.week = week; S.liveWP = r;
    if (!S.champion) rerunOdds(S, r.pairs);
    paintWinChances(S);
  } catch (e) { /* keep what's showing */ }
}
function paintWinChances(S) {
  document.querySelectorAll('[data-wp]').forEach(el => { const [a, b] = el.dataset.wp.split('-').map(Number); el.innerHTML = wpHtml(S, a, b); });
  const box = document.getElementById('odds-wrap'); if (box) box.innerHTML = oddsSection(S);
}

// Every award a season hands out. The season tab shows the tile set; the Awards page shows all of them.
const SEASON_TILE_AWARDS = ['waiver', 'trade', 'steal', 'scout', 'bust', 'fleeced', 'blunder', 'sacko'];
function seasonAwards(S) {
  const aw = [];
  const done = !S.isCurrent || S.champion != null;
  if (S.champion) aw.push({ key: 'champion', k: 'Champion', rid: S.champion, v: wl(S.st[S.champion].wins, S.st[S.champion].losses, S.st[S.champion].ties), d: 'Won the title', cls: 'gold-t', good: true, major: true });
  if (S.runnerUp) aw.push({ key: 'runnerUp', k: 'Runner-up', rid: S.runnerUp, v: wl(S.st[S.runnerUp].wins, S.st[S.runnerUp].losses, S.st[S.runnerUp].ties), d: 'Lost the final', cls: '', good: true });
  const top = S.standings[0];
  if (top && done) aw.push({ key: 'regSeason', k: 'Regular-season champ', rid: top.rid, v: wl(top.wins, top.losses, top.ties), d: comma(top.pf) + ' PF · No. 1 seed', cls: 'gold-t', good: true, major: true });
  const ranked = S.rids.slice().sort((a, b) => S.scores[b].total - S.scores[a].total);
  if (ranked.length) {
    aw.push({ key: 'bestMgr', k: 'Best manager', rid: ranked[0], v: String(Math.round(S.scores[ranked[0]].total)), d: 'Highest Manager Score', cls: 'gold-t', good: true, major: true });
    aw.push({ key: 'worstMgr', k: 'Worst manager', rid: ranked[ranked.length - 1], v: String(Math.round(S.scores[ranked[ranked.length - 1]].total)), d: 'Lowest Manager Score', cls: 'bad-t', good: false });
  }
  const wk = S.rids.slice().sort((a, b) => S.waivers[b].pts - S.waivers[a].pts)[0];
  if (wk != null) {
    const w = S.waivers[wk];
    aw.push({ key: 'waiver', k: 'Waiver Wire King', rid: wk, v: signed(w.pts), d: 'Pts above replacement from pickups' + (w.perDollar != null ? ' · ' + f1(w.perDollar) + ' per FAAB dollar' : '') + (w.best ? ' · best add: ' + player(w.best.pid) : ''), cls: 'gold-t', good: true });
  }
  let toy = null;
  S.trades.forEach(t => t.sides.forEach(x => { if (!toy || x.net > toy.s.net) toy = { t, s: x }; }));
  if (toy && toy.s.net > 0) aw.push({ key: 'trade', k: 'Trade of the Year', rid: toy.s.rid, open: tradeAttr(toy.t), v: signed(toy.s.net), d: tradeWhen(toy.t) + ' · got ' + (toy.s.got.map(g => player(g.pid)).join(', ') || 'picks'), cls: 'gold-t', good: true });
  // Fleeced: the other end of a lopsided trade, the side that lost the most value in a single trade.
  let flc = null;
  S.trades.forEach(t => t.sides.forEach(x => { if (!flc || x.net < flc.s.net) flc = { t, s: x }; }));
  if (flc && flc.s.net < 0) {
    const gave = flc.s.sent.map(g => player(g.pid)).concat(flc.t.picks.filter(d => d.from === flc.s.rid).map(d => 'R' + d.round + ' pick'));
    const to = flc.t.sides.filter(x => x !== flc.s).map(x => name(S.ownerOf[x.rid])).join(' & ');
    aw.push({ key: 'fleeced', k: 'Fleeced', rid: flc.s.rid, open: tradeAttr(flc.t), v: signed(flc.s.net), d: tradeWhen(flc.t) + ' · gave ' + (gave.join(', ') || 'picks') + ' to ' + to, cls: 'bad-t', good: false });
  }
  // Dynasty: Scout of the Year replaces Steal of the Draft. It adds up what each manager's rookie-draft picks
  // produced that season (players in their first 3 seasons), so a finished season's winner never changes.
  if (LG.format === 'dynasty' && M && M.dynDrafts && M.dynDrafts.length) {
    const Y = Number(S.season); const tot = {};
    M.dynDrafts.filter(C => C.kind === 'rookie').forEach(C => {
      const off = Y - Number(C.season); if (off < 0 || off > 2) return;
      C.picks.forEach(p => { const v = p.byYear[off] || 0; const t = tot[p.owner] = tot[p.owner] || { v: 0, n: 0, best: null }; t.v += v; t.n++; if (!t.best || v > t.best.v) t.best = { p, v }; });
    });
    const win = Object.entries(tot).filter(([o]) => S.rids.some(r => S.ownerOf[r] === o)).sort((x, y) => y[1].v - x[1].v)[0];
    if (win && win[1].v > 0) {
      const rid = S.rids.find(r => S.ownerOf[r] === win[0]); const t = win[1];
      aw.push({ key: 'scout', k: 'Scout of the Year', rid, v: '+' + Math.round(t.v), d: 'Pts above replacement from ' + t.n + ' young rookie pick' + (t.n === 1 ? '' : 's') + (t.best && t.best.v > 0 ? ' · best: ' + player(t.best.p.player_id) : ''), cls: 'gold-t', good: true });
    }
  }
  if (S.steal && LG.format !== 'dynasty') aw.push({ key: 'steal', k: 'Steal of the Draft', rid: S.steal.roster_id, open: ` data-draft-team="${S.season}:${S.steal.roster_id}"`, v: 'R' + S.steal.round + ' → ' + esc(S.steal.pos) + S.posRank[S.steal.player_id], d: player(S.steal.player_id) + ', round ' + S.steal.round + ', finished ' + esc(S.steal.pos) + S.posRank[S.steal.player_id] + (S.isCurrent ? ' so far' : ''), cls: 'gold-t', good: true });
  if (S.bust) aw.push({ key: 'bust', k: 'Bust of the Draft', rid: S.bust.roster_id, open: ` data-draft-team="${S.season}:${S.bust.roster_id}"`, v: 'R' + S.bust.round + ' → ' + esc(S.bust.pos) + (S.posRank[S.bust.player_id] || '—'), d: player(S.bust.player_id) + ', round ' + S.bust.round + (S.posRank[S.bust.player_id] ? ', finished ' + esc(S.bust.pos) + S.posRank[S.bust.player_id] : ', barely played') + (S.isCurrent ? ' so far' : ''), cls: 'bad-t', good: false });
  const hi = S.weeklyHighs[0];
  if (hi) aw.push({ key: 'highScore', k: 'Highest score', rid: hi.rid, open: (k => (k ? ` data-matchup="${k}"` : ''))(gameKey(S, hi.week, hi.rid)), v: f2(hi.pts), d: 'Week ' + hi.week, cls: 'gold-t', good: true });
  const byLuck = S.standings.slice().sort((a, b) => b.luck - a.luck);
  if (byLuck.length > 1) {
    aw.push({ key: 'luckiest', k: 'Luckiest', rid: byLuck[0].rid, v: signed(byLuck[0].luck), d: 'Wins above expected', cls: 'up', good: true });
    aw.push({ key: 'unluckiest', k: 'Unluckiest', rid: byLuck[byLuck.length - 1].rid, v: signed(byLuck[byLuck.length - 1].luck), d: 'Wins below expected', cls: 'bad-t', good: false });
  }
  if (S.benchBlunder && S.benchBlunder.gap > 0) {
    const b = S.benchBlunder;
    aw.push({ key: 'blunder', k: 'Bench Blunder', rid: b.rid, open: (k => (k ? ` data-matchup="${k}"` : ''))(gameKey(S, b.week, b.rid)), v: f1(b.gap) + ' pts', d: 'Week ' + b.week + ' points left on the bench' + (b.wouldHaveWon ? ' · would have won' : b.lostBy != null ? ' · lost by ' + f1(b.lostBy) : ''), cls: 'bad-t', good: false });
  }
  const lastR = S.lastPlace != null ? S.st[S.lastPlace] : S.standings[S.standings.length - 1];
  aw.push({ key: 'sacko', k: S.isCurrent ? 'Sacko watch' : 'Sacko', rid: lastR.rid, v: wl(lastR.wins, lastR.losses, lastR.ties),
    d: (S.isCurrent ? 'Worst record so far · ' : S.toiletBowl ? 'Lost the toilet bowl · ' : 'Worst record · ') + comma(lastR.pf) + ' PF', cls: 'sacko-t2', good: false });
  // Dynasty leagues don't hand out Waiver Wire King or Bust of the Draft (trades are graded over four seasons).
  return LG.format === 'dynasty' ? aw.filter(x => ['waiver', 'bust'].indexOf(x.key) < 0) : aw;
}

// ---------- Season recap image ----------
// A 1080×1350 card (fits phones and Instagram) drawn straight onto a canvas, so it saves as a real PNG.
function recapSection(S) {
  return section(`<details class="calc recap-dd" data-recap="${S.season}"><summary><h2>Season recap</h2><span class="note">Save it as an image</span></summary>
    <div class="calc-body"><div class="recap-wrap"><p class="note">Making the image…</p></div></div></details>`);
}
const plain = h => { const d = document.createElement('div'); d.innerHTML = String(h == null ? '' : h); return (d.textContent || '').replace(/\s+/g, ' ').trim(); };
function recapData(S) {
  const nmP = r => plain(name(S.ownerOf[r]));
  const aw = seasonAwards(S); const by = k => aw.find(a => a.key === k);
  const fin = S.games.find(g => g.playoff && g.placement === 1);
  let finalLine = '';
  if (fin && S.champion != null) { const cs = fin.a === S.champion ? fin.ap : fin.bp; const os = fin.a === S.champion ? fin.bp : fin.ap; finalLine = `Beat ${S.runnerUp != null ? nmP(S.runnerUp) : 'the field'} ${f2(cs)}–${f2(os)} in the final`; }
  const st = S.st[S.champion];
  const pfTop = S.standings.slice().sort((a, b) => b.pf - a.pf)[0];
  const top = S.standings[0];
  const last = S.lastPlace != null ? S.lastPlace : S.standings[S.standings.length - 1].rid;
  const lastSt = S.st[last];
  const pick = ['bestMgr', 'waiver', 'trade', LG.format === 'dynasty' ? 'scout' : 'steal', 'highScore', 'luckiest', 'unluckiest', 'fleeced', 'bust', 'worstMgr']
    .map(by).filter(Boolean).slice(0, 8)
    .map(a => ({ k: a.k, who: nmP(a.rid), v: plain(a.v), d: plain(a.d), bad: a.good === false }));
  if (pick.length % 2) pick.pop(); // the grid is two across
  return {
    league: LG.name, season: S.season, champ: nmP(S.champion),
    champSub: [finalLine, st ? wl(st.wins, st.losses, st.ties) + ' regular season · No. ' + st.rank + ' seed' : ''].filter(Boolean),
    tiles: [
      { k: 'Regular-season champ', who: plain(name(S.ownerOf[top.rid])), v: wl(top.wins, top.losses, top.ties) },
      { k: 'Points leader', who: plain(name(S.ownerOf[pfTop.rid])), v: comma(pfTop.pf) + ' PF' },
      { k: LG.format === 'dynasty' || !S.toiletBowl ? 'Sacko' : 'Sacko · lost the toilet bowl', who: nmP(last), v: lastSt ? wl(lastSt.wins, lastSt.losses, lastSt.ties) : '', bad: true }
    ],
    awards: pick,
    standings: S.standings.map(x => ({ rank: x.rank, who: plain(name(S.ownerOf[x.rid])), rec: wl(x.wins, x.losses, x.ties), pf: comma(x.pf), champ: x.rid === S.champion, last: x.rid === last }))
  };
}
function drawRecap(D) {
  const W = 1080, H = 1350, P = 64;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const C = { bg: '#0C171A', panel: '#13252A', line: '#1F3237', fg: '#F1F4F3', fg2: '#C9D3D2', mu: '#8A9C9F', gold: '#E8B04B', goldBg: '#2A2414', down: '#F0907A', downBg: '#2E1F1C' };
  const F = (w, px, mono) => `${w} ${px}px ${mono ? '"Geist Mono", ui-monospace, Menlo, monospace' : 'Geist, "Helvetica Neue", Arial, sans-serif'}`;
  const rr = (x, y, w, h, r, fill, stroke) => { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); if (fill) { c.fillStyle = fill; c.fill(); } if (stroke) { c.strokeStyle = stroke; c.lineWidth = 2; c.stroke(); } };
  const fit = (t, max) => { t = String(t); if (c.measureText(t).width <= max) return t; while (t.length > 1 && c.measureText(t + '…').width > max) t = t.slice(0, -1); return t + '…'; };
  const txt = (t, x, y, font, color, max, align) => { c.font = font; c.fillStyle = color; c.textAlign = align || 'left'; c.fillText(max ? fit(t, max) : t, x, y); };
  const cap = t => String(t).toUpperCase();
  c.fillStyle = C.bg; c.fillRect(0, 0, W, H);
  // Header
  let y = P + 24;
  c.font = F(600, 22); c.fillStyle = C.mu; c.textAlign = 'left';
  if ('letterSpacing' in c) c.letterSpacing = '3px';
  c.fillText(fit(cap(D.league + ' · ' + D.season + ' season recap'), W - 2 * P), P, y);
  if ('letterSpacing' in c) c.letterSpacing = '0px';
  // Champion block
  y += 34;
  rr(P, y, W - 2 * P, 236, 24, C.goldBg, C.gold);
  // trophy
  const tx = P + 44, ty = y + 50;
  c.save(); c.translate(tx, ty); c.scale(3.2, 3.2); c.strokeStyle = C.gold; c.lineWidth = 1.8; c.lineCap = 'round'; c.lineJoin = 'round';
  c.stroke(new Path2D('M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4')); c.restore();
  const cx = P + 160;
  txt('CHAMPION', cx, y + 64, F(600, 22), C.gold);
  txt(D.champ, cx, y + 130, F(700, 64), C.fg, W - P - cx - 36);
  D.champSub.forEach((l, i) => txt(l, cx, y + 176 + i * 34, F(400, 24), C.fg2, W - P - cx - 36));
  y += 236 + 28;
  // Headline tiles
  const tw = (W - 2 * P - 2 * 20) / 3;
  D.tiles.forEach((t, i) => { const x = P + i * (tw + 20);
    rr(x, y, tw, 132, 18, t.bad ? C.downBg : C.panel, C.line);
    txt(cap(t.k), x + 22, y + 38, F(600, 16), t.bad ? C.down : C.mu, tw - 44);
    txt(t.who, x + 22, y + 82, F(700, 30), C.fg, tw - 44);
    txt(t.v, x + 22, y + 114, F(500, 21, true), C.fg2, tw - 44); });
  y += 132 + 40;
  // Awards
  txt('AWARDS', P, y, F(600, 18), C.mu); y += 18;
  const aw = (W - 2 * P - 20) / 2, ah = 104;
  D.awards.forEach((a, i) => { const x = P + (i % 2) * (aw + 20); const yy = y + Math.floor(i / 2) * (ah + 14);
    rr(x, yy, aw, ah, 16, C.panel, C.line);
    txt(cap(a.k), x + 20, yy + 32, F(600, 15), a.bad ? C.down : C.gold, aw - 150);
    txt(a.v, x + aw - 20, yy + 32, F(500, 20, true), a.bad ? C.down : C.fg2, 130, 'right');
    txt(a.who, x + 20, yy + 64, F(700, 26), C.fg, aw - 40);
    txt(a.d, x + 20, yy + 90, F(400, 17), C.mu, aw - 40); });
  y += Math.ceil(D.awards.length / 2) * (ah + 14) + 26;
  // Standings (two columns)
  txt('REGULAR-SEASON STANDINGS', P, y, F(600, 18), C.mu); y += 14;
  const n = D.standings.length; const per = Math.ceil(n / 2); const colW = (W - 2 * P - 40) / 2;
  const rowH = Math.min(42, Math.floor((H - P - 40 - y) / Math.max(1, per)));
  D.standings.forEach((r, i) => { const col = i < per ? 0 : 1; const x = P + col * (colW + 40); const yy = y + (i % per) * rowH + rowH * 0.78;
    const color = r.champ ? C.gold : r.last ? C.down : C.fg;
    txt(String(r.rank), x + 22, yy, F(500, 19, true), C.mu, 40, 'right');
    txt((r.champ ? '★ ' : '') + r.who, x + 38, yy, F(r.champ ? 700 : 500, 21), color, colW - 220);
    txt(r.rec, x + colW - 108, yy, F(500, 19, true), C.fg2, 100, 'right');
    txt(r.pf, x + colW, yy, F(400, 19, true), C.mu, 100, 'right'); });
  // Footer
  txt('Hall of Fame · ' + location.host + location.pathname.replace(/index\.html$/, ''), W / 2, H - 34, F(400, 17), C.mu, W - 2 * P, 'center');
  return cv;
}
async function buildRecap(box, S) {
  const wrap = box.querySelector('.recap-wrap');
  try { if (document.fonts && document.fonts.load) await Promise.all([document.fonts.load('700 40px Geist'), document.fonts.load('500 20px "Geist Mono"')]); } catch (e) { /* fall back fonts */ }
  const cv = drawRecap(recapData(S));
  const fname = (LG.name + ' ' + S.season + ' recap').replace(/[^A-Za-z0-9 _-]/g, '').replace(/\s+/g, '-') + '.png';
  const url = cv.toDataURL('image/png');
  wrap.innerHTML = `<img class="recap-img" src="${url}" alt="${esc(LG.name)} ${S.season} season recap: ${esc(plain(name(S.ownerOf[S.champion])))} won the title">
    <div class="chips"><a class="btn" href="${url}" download="${fname}">Save image</a>${navigator.canShare ? '<button type="button" class="btn ghost" data-recap-share>Share</button>' : ''}</div>
    <span class="note">On a phone you can also press and hold the image to save it.</span>`;
  const sh = wrap.querySelector('[data-recap-share]');
  if (sh) sh.addEventListener('click', () => cv.toBlob(b => { const f = new File([b], fname, { type: 'image/png' });
    if (navigator.canShare({ files: [f] })) navigator.share({ files: [f], title: LG.name + ' ' + S.season + ' recap' }).catch(() => {}); else sh.remove(); }, 'image/png'));
}
document.addEventListener('toggle', e => { const d = e.target; if (!(d instanceof HTMLElement) || !d.matches('details[data-recap]') || !d.open || d.dataset.built) return;
  d.dataset.built = '1'; const S = seasonOf(d.dataset.recap); if (S) buildRecap(d, S); }, true);

function viewSeason(S) {
  const out = [];
  const nm = r => name(S.ownerOf[r]);
  const ml = r => mlink(S.ownerOf[r]);
  const liveWeek = S.isCurrent && S.currentWeek && S.currentWeek <= S.lastWeek ? S.currentWeek : null;
  if (S.isCurrent) {
    out.push(section(`<div class="eyebrow"><span class="tag live"><span class="dot"></span>Live</span><span id="updated">Scores refresh every ${CONFIG.liveRefreshSeconds} seconds</span></div>
      <h1>${S.season} season. <span class="soft">${liveWeek ? 'Week ' + liveWeek + ' is underway.' : 'Through Week ' + S.scoredThrough + '.'}</span></h1>`, 'hero'));
    if (liveWeek) out.push(section(`<div class="head"><h2>This week's matchups</h2><span class="note">Current score</span></div><div id="live-games" style="display:flex;flex-direction:column;gap:10px">${liveGames(S, liveWeek, Object.values(S.byWeek[liveWeek] || {}))}</div>`));
    if (!S.champion && bracketStarted(S)) out.push(bracketSection(S));
    if (S.odds && !S.champion) out.push(`<div id="odds-wrap">${oddsSection(S)}</div>`);
  } else {
    const rounds = S.games.filter(g => g.playoff).reduce((m, g) => Math.max(m, g.round || 0), 0);
    out.push(section(`<div class="eyebrow">Season complete · ${S.regWeeks.length} weeks + ${rounds} playoff rounds</div>
      <h1>${S.season} season. <span class="soft">${S.champion ? nm(S.champion) + ' beat ' + (S.runnerUp ? nm(S.runnerUp) : 'the field') + ' for the title.' : ''}</span></h1>
      <div class="chips">${S.champion ? `<a class="chip gold" href="${ml(S.champion)}" style="text-decoration:none">${TROPHY(GOLD, 13)} Champion · ${nm(S.champion)}</a>` : ''}
      ${S.runnerUp ? `<span class="chip">Runner-up · ${nm(S.runnerUp)}</span>` : ''}${S.lastPlace ? `<span class="chip">Last · ${nm(S.lastPlace)}</span>` : ''}</div>`, 'hero'));
  }
  if (S.champion) out.push(recapSection(S));

  const stRows = S.standings.map(x => ({ name: nm(x.rid), href: ml(x.rid), wl: wl(x.wins, x.losses, x.ties),
    v: { wins: S.standings.length - x.rank, pf: x.pf, pa: x.pa, maxPf: x.maxPf, ap: x.allPlayPct, tie: x.pf } }));
  out.push(section(`<div class="head"><h2>${S.isCurrent ? 'Standings' : 'Final standings'}</h2><span class="note">Tap a column to sort</span></div>
    ${sortTable(standingsColumns(), stRows, { key: 'wins', cut: S.playoffTeams })}
    <span class="note">Dashed line = playoff cut (top ${S.playoffTeams}), shown when sorted by W–L. Max PF = points from the best possible lineup every week. All-play = win rate if you'd played every team every week.</span>`));
  if (!(S.isCurrent && !S.champion) && bracketStarted(S)) out.push(bracketSection(S));

  const defaultHL = [S.champion || S.standings[0].rid, S.runnerUp || (S.standings[1] && S.standings[1].rid), S.lastPlace || S.standings[S.standings.length - 1].rid].filter((v, i, a) => v && a.indexOf(v) === i);
  const defPal = defaultHL.length === 3 ? HL_DEFAULT : HL;
  out.push(section(`<div class="head"><h2>Power rankings</h2><span class="note">Rank by total points for, each week</span></div>
    <div id="power" data-season="${S.season}">${powerChart(S, defaultHL, defPal)}</div>
    <div class="legend" id="power-legend">${S.standings.map(s => `<button type="button" data-rid="${s.rid}" aria-pressed="${defaultHL.indexOf(s.rid) >= 0}">
      <i style="background:${defaultHL.indexOf(s.rid) >= 0 ? defPal[defaultHL.indexOf(s.rid)] : '#3B5258'}"></i>${nm(s.rid)}</button>`).join('')}</div>
    <span class="note">Hover or tap a point to see that week's rank, total PF and score. Tap names to highlight up to five teams.</span>`));

  const ranked = S.rids.slice().sort((a, b) => S.scores[b].total - S.scores[a].total);
  const best = ranked[0]; const worst = ranked[ranked.length - 1];
  out.push(section(`<div class="head"><h2>${S.season} Manager Scores</h2><a class="note" href="${ml(best)}">How it works</a></div>
    <div class="cards"><a class="card" href="${ml(best)}"><span class="k gold-t">Best manager</span><span class="v">${Math.round(S.scores[best].total)}</span><span class="name">${nm(best)}</span>
      <span class="note">Start/sit ${(S.efficiency[best].pct * 100).toFixed(1)}% of best lineup</span></a>
      <a class="card" href="${ml(worst)}"><span class="k down">Worst manager</span><span class="v">${Math.round(S.scores[worst].total)}</span><span class="name">${nm(worst)}</span>
      <span class="note">Left ${Math.round(S.efficiency[worst].benchLeft)} pts on the bench</span></a></div>
    <div class="rows">${ranked.map((r, i) => `<details class="sdd"><summary class="row r-score"><span class="num" style="font-size:13px;color:#8A9C9F">${i + 1}</span>
      <span class="stack" style="gap:7px"><a class="name" style="font-size:14px" href="${ml(r)}@${S.season}">${nm(r)}</a><span class="bar"><i style="width:${S.scores[r].total}%;background:${i === 0 ? GOLD : '#7E9093'}"></i></span></span>
      <span class="val" style="font-size:17px">${Math.round(S.scores[r].total)}</span></summary>${scoreParts(seasonPartRows(S, r), ml(r) + '@' + S.season, S.season)}</details>`).join('')}</div>
    <span class="note">Tap a row for the score's parts. Tap a name for the manager's profile.</span>`));

  // Awards
  const aw = seasonAwards(S).filter(x => SEASON_TILE_AWARDS.indexOf(x.key) >= 0).map(x => ({ ...x, who: nm(x.rid) }));
  out.push(section(`<h2>Season awards</h2><div class="tiles">${aw.map(a => `<div class="tile"><span class="k ${a.cls}">${a.k}</span>
    <span style="font-size:15px;font-weight:600">${a.who}</span><span class="num" style="font-size:15px">${a.v}</span><span class="d">${a.d}</span></div>`).join('')}</div>`));

  if (S.picks.length && LG.format !== 'dynasty') {
    const grades = teamGradesSection(S, draftTeamGrades(S), '').replace(/^\s*<div class="head">[\s\S]*?<\/div>/, '');
    out.push(ddSection(S.season + ' draft grades', 'Positional value vs. draft slot', grades + `<a class="btn" href="${PX}drafts@${S.season}">Full ${S.season} draft →</a>`));
  }

  if (LG.format === 'dynasty' && M.dynDrafts) {
    M.dynDrafts.filter(x => x.season === S.season && x.teams_).forEach(C => {
      out.push(ddSection(S.season + ' ' + KIND_LABEL[C.kind].toLowerCase() + ' grades', confidence(C), dynTeamRows(C) + `<a class="btn" href="${PX}drafts@${dynKey(C)}">Full ${S.season} ${KIND_LABEL[C.kind].toLowerCase()} →</a>`));
    });
  }

  if (S.regWeeks.length) {
    const byLuck = S.standings.slice().sort((a, b) => b.luck - a.luck);
    out.push(ddSection('Luck index', S.isCurrent ? 'So far this season' : 'Wins vs. expected wins', `<div class="rows">
      <div class="row luck-row head-row"><span>Team</span><span>W–L</span><span>Expected</span><span>Luck</span></div>
      ${byLuck.map(s => `<a class="row luck-row" href="${ml(s.rid)}@${S.season}"><span class="name" style="font-size:14px">${nm(s.rid)}</span>
        <span class="num">${wl(s.wins, s.losses, s.ties)}</span><span class="num" style="color:#8A9C9F">${f1(s.expectedWins)}</span>${luckCell(s.luck)}</a>`).join('')}</div>
      <span class="note">Expected wins come from all-play: each week, the share of teams your score would have beaten. Positive = luckier than your scores deserved.</span>`));
  }

  if (S.trades.length) {
    out.push(section(`<details class="calc trades-dd"><summary><h2>Trades</h2><span class="note">${S.trades.length} trade${S.trades.length > 1 ? 's' : ''}</span></summary><div class="calc-body">
      <span class="note">${LG.format === 'dynasty' ? 'Value got minus given over four seasons (picks at their slot\u2019s fixed value)' : 'Value over replacement got minus given, rest of the season (picks at their slot\u2019s expected value)'} · tap a trade for both sides</span>
      <div style="display:flex;flex-direction:column;gap:10px">${S.trades.slice().reverse().map(t => `<button type="button" class="box tradebtn"${tradeAttr(t)}><div class="top-line"><span>${tradeWhen(t)}</span><span>Tap for details</span></div>
      ${t.sides.map(s => `<div class="line2"><span style="font-size:14px;min-width:0"><span style="font-weight:500">${nm(s.rid)}</span>
        <span style="color:#8A9C9F"> got ${s.got.map(g => player(g.pid)).join(', ') || 'draft picks'}</span></span>
        <span style="display:flex;align-items:center;white-space:nowrap">${s.grade ? `<span class="grade sm" style="background:${GRADE_COLORS[s.grade]};margin-right:8px">${s.grade}</span>` : ''}<span class="num ${sign(s.net)}" style="font-size:14px">${signed(s.net)}</span></span></div>`).join('')}</button>`).join('')}</div></div></details>`));
  }

  out.push(ddSection('Team MVPs', 'Most starter points for each team', `<div class="rows">
    ${S.standings.map(s => { const m = S.mvp[s.rid]; return m ? `<div class="row" style="grid-template-columns:minmax(0,1fr) auto;padding:11px 0">
      <span class="stack"><span style="font-size:14px;font-weight:500">${player(m.pid)}${m.pos ? ' · ' + esc(m.pos) : ''}</span><span class="sub">${nm(s.rid)}</span></span>
      <span class="num" style="font-size:14px">${f1(m.pts)}</span></div>` : ''; }).join('')}</div>`));

  out.push(ddSection('Weekly highs', 'Top ' + S.weeklyHighs.length + ' scores · tap one for the game', `<div class="rows">${S.weeklyHighs.map((h, i) => { const key = gameKey(S, h.week, h.rid);
    const inner = `<span class="num" style="font-size:12px;color:#8A9C9F">${i + 1}</span><span class="num" style="font-size:12px;color:#8A9C9F">WK ${h.week}</span><span style="font-size:14px;text-align:left">${nm(h.rid)}</span><span class="num" style="font-size:15px">${f2(h.pts)}</span>`;
    return key ? `<button type="button" class="row rowbtn high-row" data-matchup="${key}">${inner}</button>` : `<div class="row high-row">${inner}</div>`; }).join('')}</div>`));

  return { html: out.join(''), liveWeek, defaultHL };
}

function bindPowerLegend(S, initial) {
  bindPowerHover(S);
  const legend = document.getElementById('power-legend');
  if (!legend) return;
  let hl = initial.slice();
  legend.addEventListener('click', e => {
    const btn = e.target.closest('button[data-rid]');
    if (!btn) return;
    const rid = Number(btn.dataset.rid);
    const i = hl.indexOf(rid);
    if (i >= 0) hl.splice(i, 1); else { if (hl.length >= HL.length) hl.shift(); hl.push(rid); }
    document.getElementById('power').innerHTML = powerChart(S, hl);
    bindPowerHover(S);
    legend.querySelectorAll('button').forEach(b => {
      const r = Number(b.dataset.rid); const k = hl.indexOf(r);
      b.setAttribute('aria-pressed', String(k >= 0));
      b.querySelector('i').style.background = k >= 0 ? HL[k] : '#3B5258';
    });
  });
}

function startLive(S, week) {
  stopLive();
  liveTimer = setInterval(async () => {
    try {
      const list = await loadLiveWeek(S.leagueId, week);
      S.byWeek[week] = S.byWeek[week] || {};
      list.forEach(m => { S.byWeek[week][m.roster_id] = { roster_id: m.roster_id, matchup_id: m.matchup_id, points: m.points || 0, starters: m.starters || [], players: m.players || [], players_points: m.players_points || {} }; });
      const el = document.getElementById('live-games');
      if (!el) return stopLive();
      el.innerHTML = liveGames(S, week, list);
      const bk = document.getElementById('season-bracket');
      if (bk) bk.innerHTML = seasonBracket(S);
      runWinChances(S, week);
      const u = document.getElementById('updated');
      if (u) u.textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (e) { /* keep last scores */ }
  }, CONFIG.liveRefreshSeconds * 1000);
}
function stopLive() { if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } }

// ---------- Manager ----------
const PART_LABELS = { results: 'Results', startSit: 'Start/sit', waivers: 'Waivers', trades: 'Trades', draft: 'Draft' };

// One manager's numbers for one season.
function seasonStats(S, r) {
  const st = S.st[r];
  const weeks = [];
  S.regWeeks.forEach(w => { const m = S.byWeek[w][r]; if (m) weeks.push({ season: S.season, w, pts: m.points }); });
  const po = S.games.filter(g => g.playoff && (g.a === r || g.b === r));
  po.forEach(g => weeks.push({ season: S.season, w: g.week, pts: g.a === r ? g.ap : g.bp, playoff: true }));
  const poW = po.filter(g => (g.a === r ? g.ap > g.bp : g.bp > g.ap)).length;
  const sorted = weeks.slice().sort((a, b) => b.pts - a.pts);
  const finish = S.champion === r ? 'Champion' : S.runnerUp === r ? 'Runner-up' : S.lastPlace === r ? 'Last place'
    : S.isCurrent ? 'In progress' : S.playoffRids.has(r) ? 'Made playoffs' : 'Missed playoffs';
  return {
    S, r, st, weeks, best: sorted[0], worst: sorted[sorted.length - 1], poW, poL: po.length - poW, finish,
    eff: S.efficiency[r], waiv: S.waivers[r], trades: S.tradeNet[r], mvp: S.mvp[r], draftVal: S.draftValue[r],
    picks: S.picks.filter(p => p.roster_id === r).length, score: S.scores[r]
  };
}

function managerSeasons(id) {
  return M.seasons.map(S => { const r = S.rids.find(x => S.ownerOf[x] === id); return r == null ? null : seasonStats(S, r); }).filter(Boolean);
}

function tiles(list) {
  return `<div class="tiles">${list.map(t => `<div class="tile"><span class="k">${t[0]}</span><span class="v" style="font-size:20px">${t[1]}</span>${t[2] ? `<span class="d">${t[2]}</span>` : ''}</div>`).join('')}</div>`;
}

const fmtRaw = (k, v) => k === 'results' ? pct3(v) : k === 'startSit' ? (v * 100).toFixed(1) + '%' : k === 'waivers' ? signed(v) + ' pts' : signed(v) + ' pts';

function seasonCalc(x) {
  const S = x.S; const sc = x.score; const W = scoreWeights();
  const keys = ['results', 'startSit', 'waivers', 'trades'].concat(S.hasDraft ? ['draft'] : []);
  const rows = keys.map(k => {
    const stat = S.scoreStats[k];
    const part = sc.parts[k];
    return `<tr><td class="t" style="font-weight:500">${PART_LABELS[k]}</td><td>${fmtRaw(k, sc.raw[k])}</td><td style="color:#8A9C9F">${fmtRaw(k, stat.mean)}</td>
      <td style="color:#8A9C9F">${k === 'results' ? stat.sd.toFixed(3) : k === 'startSit' ? (stat.sd * 100).toFixed(1) + '%' : f1(stat.sd)}</td>
      <td>${f1(sc.scaled[k])}${k === 'results' && sc.bonus ? ' <span class="gold-t">+' + sc.bonus + '</span>' : ''}</td>
      <td style="color:#8A9C9F">${Math.round(W[k] * 100)}%</td><td>${f1(W[k] * part / S.weightSum)}</td></tr>`;
  }).join('');
  return `<details class="calc"><summary>Show the calculation</summary><div class="calc-body">
    <div class="scroll"><table class="table"><thead><tr><th>Part</th><th>Raw stat</th><th>League avg</th><th>Spread</th><th>Scaled</th><th>Weight</th><th>Adds</th></tr></thead>
    <tbody>${rows}<tr><td class="t" style="font-weight:600">Total</td><td></td><td></td><td></td><td></td><td></td><td style="font-weight:600;color:#F1F4F3">${f1(sc.total)}</td></tr></tbody></table></div>
    <ol class="steps">
      <li><b>Raw stats.</b> Results = ½ × win % (${pct3(x.st.winPct)}) + ½ × all-play (${pct3(x.st.allPlayPct)}) = ${pct3(sc.raw.results)}. Start/sit = points started ÷ best possible lineup (${comma(x.eff.actual)} ÷ ${comma(x.eff.optimal)}). Waivers = points above a replacement-level starter at each pickup's position, for every start. ${S.tradeScored && S.format === 'dynasty' ? 'Trades = value got minus given over four seasons: each traded player\u2019s value in the trade season and the next three (points above replacement with elite seasons multiplied, later seasons counting less), and each traded rookie pick at its slot\u2019s fixed value.' : S.tradeScored ? 'Trades = value over replacement got minus given: each traded player\u2019s rest-of-season points above a replacement-level starter at his position (never below 0), and each traded pick at its slot\u2019s expected value.' : 'Trades = starter points gained minus given up.'}${S.draftIsScout ? ' Draft = the manager\u2019s scout grade (their rookie drafts, career-long: value vs. slot, hit rate and elite hits; 50 before they have a graded pick), already on the 0\u2013100 scale.' : S.hasDraft ? ' Draft = each pick’s points above a replacement-level starter at his position, minus what the slot was expected to give (70% what picks near it were worth across this league’s drafts, 30% the value of the player who finished that many spots down the board).' : ''}</li>
      <li><b>Scaled.</b> 50 + 20 × (raw − league avg) ÷ spread, kept between 0 and 100. Spread is the standard deviation across all ${S.rids.length} teams that season.</li>
      <li><b>Bonus.</b> ${sc.bonusParts.length ? 'Results got ' + sc.bonusParts.join(', ') + ' (capped at 100).' : 'No playoff, final or title bonus this season.'}${S.isCurrent ? ' Bonuses are added once the season ends.' : ''}</li>
      <li><b>Score.</b> Each scaled part × its weight, divided by the total weight (${Math.round(S.weightSum * 100)}%) = <b>${f1(sc.total)}</b>.</li>
    </ol></div></details>`;
}

function careerCalc(id, list) {
  const c = M.career[id];
  const rows = list.slice().sort((a, b) => Number(b.S.season) - Number(a.S.season));
  const games = rows.reduce((s, x) => s + Math.max(1, x.score.games), 0);
  return `<details class="calc"><summary>Show the calculation</summary><div class="calc-body">
    <div class="scroll"><table class="table"><thead><tr><th>Season</th><th>Score</th><th>Games</th><th>Share</th><th>Adds</th></tr></thead><tbody>
    ${rows.map(x => { const g = Math.max(1, x.score.games); return `<tr><td class="t" style="font-weight:500"><a href="${mlink(id)}@${x.S.season}" style="text-decoration:none">${x.S.season}</a>${x.S.isCurrent ? ' <span class="note">so far</span>' : ''}</td>
      <td>${f1(x.score.total)}</td><td style="color:#8A9C9F">${g}</td><td style="color:#8A9C9F">${(g / games * 100).toFixed(0)}%</td><td>${f1(x.score.total * g / games)}</td></tr>`; }).join('')}
    <tr><td class="t" style="font-weight:600">Career</td><td></td><td style="color:#8A9C9F">${games}</td><td></td><td style="font-weight:600;color:#F1F4F3">${f1(c.score)}</td></tr></tbody></table></div>
    <ol class="steps"><li><b>Each season</b> gets its own score against that season's league (pick a year above to see its math).</li>
    <li><b>Career</b> = each season's score × its games played, added up, ÷ total games. Seasons with more games count more, and the current season counts the games played so far.</li></ol></div></details>`;
}

// Manager Score dropdowns: each part's 0–100 score, its weight and the stat behind it.
function seasonPartRows(S, r) {
  const sc = S.scores[r]; const W = scoreWeights();
  const keys = ['results', 'startSit', 'waivers', 'trades'].concat(S.hasDraft ? ['draft'] : []);
  const st = S.st[r]; const eff = S.efficiency[r];
  const detail = {
    results: wl(st.wins, st.losses, st.ties) + ' · ' + pct3(st.allPlayPct) + ' all-play' + (sc.bonusParts.length ? ' · ' + sc.bonusParts.join(', ') : ''),
    startSit: (eff.pct * 100).toFixed(1) + '% of best lineup · ' + Math.round(eff.benchLeft) + ' pts left on bench',
    waivers: signed(S.waivers[r].pts) + ' pts above replacement from ' + S.waivers[r].adds + ' pickup' + (S.waivers[r].adds === 1 ? '' : 's'),
    trades: tradeLine(S.tradeNet[r].net) + ' across ' + S.tradeNet[r].count + ' trade' + (S.tradeNet[r].count === 1 ? '' : 's'),
    draft: 'Pick value vs. draft slot'
  };
  return keys.map(k => ({ k, w: W[k] / S.weightSum, v: sc.parts[k], d: detail[k] }));
}
function careerPartRows(c) {
  const W = scoreWeights();
  const keys = ['results', 'startSit', 'waivers', 'trades'].concat(c.parts.draft != null ? ['draft'] : []);
  const wsum = keys.reduce((t, k) => t + W[k], 0);
  const detail = {
    results: wl(c.wins, c.losses, c.ties) + ' · ' + pct3(c.allPlayPct) + ' all-play · ' + c.titles + ' title' + (c.titles === 1 ? '' : 's'),
    startSit: (c.effPct * 100).toFixed(1) + '% of best lineup · ' + Math.round(c.benchLeft) + ' pts left on bench',
    waivers: signed(c.waiverPts) + ' pts above replacement from pickups',
    trades: tradeLine(c.tradeNet) + ' across ' + c.trades + ' trade' + (c.trades === 1 ? '' : 's'),
    draft: LG.format === 'dynasty' ? 'Scout grade: their rookie drafts, career-long' : 'Average draft part across seasons with a draft'
  };
  return keys.map(k => ({ k, w: W[k] / wsum, v: c.parts[k], d: detail[k] }));
}
function scoreParts(rows, href, label) {
  return `<div class="sdd-body">${rows.map(p => `<div class="sdd-part"><div class="line2"><span style="font-size:13px;font-weight:500">${PART_LABELS[p.k]} <span class="note">${Math.round(p.w * 100)}%</span></span>
    <span class="num" style="font-size:14px">${Math.round(p.v)}</span></div><span class="bar"><i style="width:${Math.max(0, Math.min(100, p.v))}%;background:${p.v >= 65 ? GOLD : p.v < 35 ? '#F0907A' : '#7E9093'}"></i></span>
    <span class="note">${p.d}</span></div>`).join('')}
    <a class="note" href="${href}">Full ${label} calculation on the profile →</a></div>`;
}

function breakdown(title, parts) {
  return `<h2>${title}</h2><div class="rows">${parts.map(p => `
    <div class="row" style="grid-template-columns:1fr;gap:8px;padding:14px 0"><div class="line2"><span style="font-size:15px;font-weight:500">${p[0]} <span class="note">${Math.round(p[1] * 100)}%</span></span>
    <span class="num" style="font-size:17px">${Math.round(p[2])}</span></div><span class="bar thick"><i style="width:${p[2]}%;background:${p[2] >= 65 ? GOLD : '#7E9093'}"></i></span>
    <span class="note" style="color:#A3B2B4">${p[3]}</span></div>`).join('')}</div>`;
}

// Awards a manager won in one season, and across a career.
// Major awards (champion, regular-season champ, best manager) are gold; other good awards green; bad ones red; the Sacko brown (it still counts as bad).
const awardColor = a => (a.key === 'sacko' ? '#7A4E2D' : a.major ? GOLD : a.good ? '#5FC79B' : '#F0907A');
const awardTier = a => (a.major ? 2 : a.good ? 1 : 0);
function awardRow(a, sub) {
  return `<div class="row" style="grid-template-columns:22px minmax(0,1fr) auto;padding:12px 0">
    <span class="dot" style="background:${awardColor(a)};width:8px;height:8px"></span>
    <span class="stack"><span style="font-size:14px;font-weight:500">${esc(a.k)}</span><span class="sub">${sub}</span></span>
    <span class="num" style="font-size:14px">${a.v}</span></div>`;
}
function managerSeasonAwards(x) {
  const mine = seasonAwards(x.S).filter(a => a.rid === x.r).sort((a, b) => (a.key === 'sacko') - (b.key === 'sacko') || awardTier(b) - awardTier(a));
  const head = `<div class="head"><h2>${x.S.season} awards</h2><span class="note">${x.S.isCurrent ? 'So far this season' : (mine.some(a => a.major) ? mine.filter(a => a.major).length + ' major · ' : '') + mine.filter(a => a.good && !a.major).length + ' good · ' + mine.filter(a => !a.good).length + ' bad'}</span></div>`;
  if (!mine.length) return head + '<p class="lead">No awards this season.</p>';
  return head + `<div class="rows">${mine.map(a => awardRow(a, a.d)).join('')}</div>`;
}
function managerCareerAwards(id, list) {
  const won = {};
  list.filter(x => !x.S.isCurrent || x.S.champion != null).forEach(x => seasonAwards(x.S).filter(a => a.rid === x.r).forEach(a => {
    const k = a.key === 'sacko' ? 'Sacko' : a.k;
    const w = won[k] = won[k] || { k, key: a.key, good: a.good, major: a.major, years: [] };
    w.years.push(x.S.season);
  }));
  const rows = Object.values(won).sort((a, b) => (a.key === 'sacko') - (b.key === 'sacko') || awardTier(b) - awardTier(a) || b.years.length - a.years.length);
  const major = rows.filter(r => r.major).reduce((t, r) => t + r.years.length, 0);
  const good = rows.filter(r => r.good && !r.major).reduce((t, r) => t + r.years.length, 0);
  const bad = rows.filter(r => !r.good).reduce((t, r) => t + r.years.length, 0);
  const cur = list.find(x => x.S.isCurrent);
  const curAw = cur ? seasonAwards(cur.S).filter(a => a.rid === cur.r) : [];
  let html = `<div class="head"><h2>Career awards</h2><span class="note">Finished seasons</span></div>
    <div class="cards"><div class="card"><span class="k gold-t">Major awards</span><span class="v">${major}</span></div><div class="card"><span class="k up">Good awards</span><span class="v">${good}</span></div><div class="card"><span class="k bad-t">Bad awards</span><span class="v">${bad}</span></div></div>`;
  html += rows.length ? `<div class="rows">${rows.map(r => awardRow({ ...r, v: r.years.length > 1 ? '×' + r.years.length : '' }, r.years.sort().reverse().join(', '))).join('')}</div>` : '<p class="lead">No awards yet.</p>';
  if (curAw.length) html += `<p class="note" style="margin:0">On track in ${cur.S.season}: ${curAw.map(a => esc(a.k)).join(', ')}. These count once the season ends.</p>`;
  return html;
}

// ---------- Current dynasty roster (manager profiles) ----------
const POS_RANK = { QB: 0, RB: 1, WR: 2, TE: 3, K: 4, DEF: 5 };
// Career numbers for one manager's players, counting only starts on that manager's teams (every season):
// starter points, and value over replacement (each start's points minus a replacement-level starter's week at his position).
function careerOnRoster(id) {
  const t = {};
  M.seasons.forEach(S => { const rid = S.rids.find(r => S.ownerOf[r] === id); if (rid == null || !S.replPpg) return;
    for (let w = 1; w <= Math.min(S.scoredThrough, S.lastWeek); w++) { const m = S.byWeek[w] && S.byWeek[w][rid]; if (!m) continue;
      (m.starters || []).forEach(p => { if (!p || p === '0') return; const pts = (m.players_points || {})[p] || 0;
        const x = t[p] = t[p] || { pts: 0, vor: 0, starts: 0 }; x.pts += pts; x.vor += pts - S.replPpg(S.posOf(p)); x.starts++; }); } });
  return t;
}
function currentRosterSection(id) {
  if (LG.format !== 'dynasty') return '';
  const S = M.seasons[0]; if (!S || !S.rosterPlayers) return '';
  const rid = S.rids.find(r => S.ownerOf[r] === id); if (rid == null) return '';
  const players = (S.rosterPlayers[rid] || []).filter(p => p && p !== '0'); if (!players.length) return '';
  const car = careerOnRoster(id);
  const taxi = (S.taxi && S.taxi[rid]) || new Set(); const ir = (S.reserve && S.reserve[rid]) || new Set();
  const groups = {};
  players.forEach(p => { const pos = M.playerPos(p) || '—'; (groups[pos] = groups[pos] || []).push(p); });
  const order = Object.keys(groups).sort((a, b) => (POS_RANK[a] ?? 9) - (POS_RANK[b] ?? 9) || a.localeCompare(b));
  const v = p => (car[p] ? car[p].vor : -Infinity);
  return section(`<div class="head"><h2>Current roster</h2><span class="note">${players.length} players · career on this team</span></div>
    <div class="rgroups">${order.map(pos => `<div class="rgroup"><div class="rline rhead"><span>${esc(pos)}</span><span class="rnums"><span>VOR</span><span>Pts</span></span></div>${groups[pos].sort((a, b) => v(b) - v(a)).map(p => { const c = car[p];
      return `<div class="rline"><span class="rname">${player(p)}${taxi.has(p) ? ' <span class="tag">Taxi</span>' : ''}${ir.has(p) ? ' <span class="tag down">IR</span>' : ''}</span><span class="rnums">${c ? `<span class="num ${c.vor >= 0 ? 'up' : 'down'}">${signed(c.vor)}</span><span class="num note">${f1(c.pts)}</span>` : '<span class="num note">—</span><span class="num note">—</span>'}</span></div>`; }).join('')}</div>`).join('')}</div>
    <span class="note">Live from Sleeper. Both numbers count only his starts for this manager, across every season. VOR = value over replacement: each start's points minus what a replacement-level starter at his position scores in a week. Pts = career starter points. — = hasn't started for this team yet.</span>`);
}

function viewManager(id, seasonSel) {
  const c = M.career[id];
  if (!c) return section(`<h1>Manager not found.</h1><a class="btn" href="${PX}all">Back to All-Time</a>`, 'hero');
  const lb = M.leaderboard;
  const rank = lb.findIndex(x => x.id === id) + 1;
  const list = managerSeasons(id);
  const sel = seasonSel ? list.find(x => x.S.season === seasonSel) : null;
  const completedPlayed = list.filter(x => !x.S.isCurrent || x.S.champion != null).length;
  const tag = rank === 1 ? '<span class="tag gold">Best manager</span>' : rank === lb.length && lb.length > 1 ? '<span class="tag down">Worst manager</span>' : '';
  const W = scoreWeights();
  const out = [];
  out.push(section(`<div class="eyebrow">${tag}<span>#${rank} of ${lb.length} · ${list.length} season${list.length > 1 ? 's' : ''}</span></div>
    <div class="line2" style="align-items:flex-end;gap:16px"><h1 style="min-width:0;overflow-wrap:anywhere">${name(id)}</h1>
    <span style="display:flex;flex-direction:column;align-items:flex-end"><span class="num" style="font-size:52px;line-height:1;color:${rank === 1 ? GOLD : '#F1F4F3'}">${Math.round(sel ? sel.score.total : c.score)}</span><span class="note">${sel ? sel.S.season + ' score' : 'Career score'}</span></span></div>
    ${M.managers[id].teamNames.length ? `<span class="note">Team names: ${M.managers[id].teamNames.map(esc).join(' · ')}</span>` : ''}
    <nav class="chips" aria-label="Choose a season" style="padding-top:6px"><a class="pill${sel ? '' : ' on'}" href="${mlink(id)}">Career</a>
    ${list.map(x => `<a class="pill${sel === x ? ' on' : ''}" href="${mlink(id)}@${x.S.season}">${x.S.isCurrent ? '<span class="dot"></span>' : ''}${x.S.season}</a>`).join('')}</nav>`, 'hero'));
  if (!sel) { const cr = currentRosterSection(id); if (cr) out.push(cr); }
  const who = ownerBox(id);
  if (who) out.push(section(who));

  if (sel) {
    const x = sel; const S = x.S; const st = x.st;
    out.push(section(`<div class="head"><h2>${S.season} stats</h2><span class="note">${x.finish}${S.isCurrent ? ' · through Week ' + S.scoredThrough : ''}</span></div>` + tiles([
      ['Record', wl(st.wins, st.losses, st.ties), ordinal(st.rank) + ' of ' + S.rids.length + ' in the standings'],
      ['Points for', comma(st.pf), f1(st.games ? st.pf / st.games : 0) + ' per game'],
      ['Points against', comma(st.pa), f1(st.games ? st.pa / st.games : 0) + ' per game'],
      ['All-play', pct3(st.allPlayPct), f1(st.allPlay) + ' expected wins'],
      ['Luck', `<span class="${sign(st.luck)}">${signed(st.luck)}</span>`, 'Wins above expected'],
      ['Playoffs', x.poW + x.poL ? wl(x.poW, x.poL) : '—', x.finish],
      ['Best week', x.best ? f2(x.best.pts) : '—', x.best ? 'Week ' + x.best.w + (x.best.playoff ? ' · playoffs' : '') : ''],
      ['Worst week', x.worst ? f2(x.worst.pts) : '—', x.worst ? 'Week ' + x.worst.w : ''],
      ['Start/sit', (x.eff.pct * 100).toFixed(1) + '%', Math.round(x.eff.benchLeft) + ' pts left on the bench'],
      ['Waivers', x.waiv.adds + ' adds', signed(x.waiv.pts) + ' over repl.' + (S.usesFaab ? ' · $' + x.waiv.faab + ' FAAB' : '')],
      ['Trades', String(x.trades.count), tradeLine(x.trades.net)],
      ['Team MVP', x.mvp ? esc(M.playerName(x.mvp.pid)) : '—', x.mvp ? f1(x.mvp.pts) + ' starter pts' : '']
    ])));
    out.push(section(managerSeasonAwards(x)));
    const sc = x.score;
    const parts = [
      ['Results', W.results, sc.parts.results, `Win % ${pct3(st.winPct)} · all-play ${pct3(st.allPlayPct)}${sc.bonusParts.length ? ' · bonus: ' + sc.bonusParts.join(', ') : ''}`],
      ['Start/sit', W.startSit, sc.parts.startSit, `Started ${(x.eff.pct * 100).toFixed(1)}% of best possible points · ${Math.round(x.eff.benchLeft)} pts left on the bench`],
      ['Waivers', W.waivers, sc.parts.waivers, `${signed(x.waiv.pts)} pts above replacement from ${x.waiv.adds} pickups${x.waiv.best && x.waiv.best.pts > 0 ? ' · best: ' + player(x.waiv.best.pid) + ' (' + signed(x.waiv.best.pts) + ')' : ''}`],
      ['Trades', W.trades, sc.parts.trades, `${x.trades.count} trade${x.trades.count === 1 ? '' : 's'} · ${tradeLine(x.trades.net)}`],
      ['Draft', W.draft, sc.parts.draft, S.draftIsScout ? `Scout grade ${Math.round(sc.parts.draft)} · their rookie drafts, career-long` : `${x.picks} picks · ${signed(x.draftVal, 0)} positional pts vs. what picks near those slots were worth`]
    ].filter(p => p[2] != null);
    out.push(section(breakdown(`How the ${S.season} ${Math.round(sc.total)} breaks down`, parts) + seasonCalc(x)));
  } else {
    let apSum = 0; let apG = 0; let draft = 0; let picks = 0; let adds = 0; let faab = 0; let faabSeasons = 0; let poW = 0; let poL = 0;
    const weeks = [];
    list.forEach(x => { apSum += x.st.allPlay; apG += x.st.allPlayGames; draft += x.draftVal; picks += x.picks; adds += x.waiv.adds; poW += x.poW; poL += x.poL;
      if (x.S.usesFaab) { faab += x.waiv.faab; faabSeasons++; } weeks.push.apply(weeks, x.weeks); });
    const sorted = weeks.slice().sort((a, b) => b.pts - a.pts);
    const best = sorted[0]; const worst = sorted[sorted.length - 1];
    out.push(section(`<div class="head"><h2>Career stats</h2><span class="note">${list.map(x => x.S.season).sort().join(', ')}</span></div>` + tiles([
      ['Record', wl(c.wins, c.losses, c.ties), pct3(c.winPct) + ' win %'],
      ['Titles', String(c.titles), c.finals + ' final' + (c.finals === 1 ? '' : 's') + ' · ' + c.playoffs + '/' + completedPlayed + ' playoffs'],
      ['Points for', comma(c.pf), f1(c.ppg) + ' per game'],
      ['Points against', comma(c.pa), f1(c.games ? c.pa / c.games : 0) + ' per game'],
      ['All-play', pct3(apG ? apSum / apG : 0), f1(apSum) + ' expected wins'],
      ['Luck', `<span class="${sign(c.luck)}">${signed(c.luck)}</span>`, 'Wins above expected'],
      ['Playoff record', poW + poL ? wl(poW, poL) : '—', c.clutch != null ? 'Clutch ' + signed(c.clutch * 100) + '%' : ''],
      ['Last places', String(c.lastPlaces), c.lastPlaces ? 'Toilet bowl losses' : 'Never lost the toilet bowl'],
      ['Best week', best ? f2(best.pts) : '—', best ? best.season + ' · Week ' + best.w : ''],
      ['Worst week', worst ? f2(worst.pts) : '—', worst ? worst.season + ' · Week ' + worst.w : ''],
      ['Start/sit', (c.effPct * 100).toFixed(1) + '%', Math.round(c.benchLeft) + ' pts left on the bench'],
      ['Waivers', adds + ' adds', signed(c.waiverPts) + ' over repl.' + (faabSeasons ? ' · $' + faab + ' FAAB' : '')],
      ['Trades', String(c.trades), tradeLine(c.tradeNet)],
      ['Draft', picks + ' picks', signed(draft, 0) + ' positional pts vs. their slots']
    ])));
    const parts = [
      ['Results', W.results, c.parts.results, `Win % ${pct3(c.winPct)} · all-play ${pct3(apG ? apSum / apG : 0)}${c.titles ? ' · title bonus ×' + c.titles : ''}`],
      ['Start/sit', W.startSit, c.parts.startSit, `Started ${(c.effPct * 100).toFixed(1)}% of best possible points · ${Math.round(c.benchLeft)} pts left on the bench`],
      ['Waivers', W.waivers, c.parts.waivers, `${signed(c.waiverPts)} pts above replacement from ${adds} pickups`],
      ['Trades', W.trades, c.parts.trades, `${c.trades} trade${c.trades === 1 ? '' : 's'} · ${tradeLine(c.tradeNet)}`],
      ['Draft', W.draft, c.parts.draft, LG.format === 'dynasty' ? `Scout grade ${Math.round(c.parts.draft)} · their rookie drafts, career-long` : `${picks} picks · ${signed(draft, 0)} positional pts vs. what their draft slots usually produce`]
    ].filter(p => p[2] != null);
    out.push(section(managerCareerAwards(id, list)));
    if (LG.format === 'dynasty' && M.dynDrafts && M.dynDrafts.length) { const h = managerRookieDrafts(id); if (h) out.push(section(h)); }
    out.push(section(breakdown(`How the ${Math.round(c.score)} breaks down`, parts) +
      '<span class="note">50 = league average that season. Each part here is the games-weighted average of that part across seasons.</span>' + careerCalc(id, list)));
  }

  // By season: chart + cards (always shown).
  const seasons = c.bySeason.slice().sort((a, b) => Number(a.season) - Number(b.season));
  let chart = '';
  if (seasons.length >= 2) {
    const x = i => 30 + i * (290 / (seasons.length - 1));
    const y = v => 120 - v * 1.1;
    const pts = seasons.map((s, i) => x(i).toFixed(1) + ',' + y(s.score).toFixed(1)).join(' ');
    chart = `<svg viewBox="0 0 350 150" width="100%" style="max-width:560px;display:block" role="img" aria-label="Manager Score by season">
      <line x1="30" y1="${y(50)}" x2="320" y2="${y(50)}" stroke="#4A6168" stroke-dasharray="4 4"/><text x="320" y="${y(50) - 6}" fill="#8A9C9F" font-size="10" text-anchor="end">League avg 50</text>
      <polygon points="${pts} ${x(seasons.length - 1)},120 30,120" fill="${GOLD}" fill-opacity="0.10"/>
      <polyline points="${pts}" fill="none" stroke="${GOLD}" stroke-width="2.4" stroke-linejoin="round"/>
      ${seasons.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.score)}" r="${sel && sel.S.season === s.season ? 5 : 3.5}" fill="${GOLD}"/><text x="${x(i)}" y="140" fill="#8A9C9F" font-size="10" text-anchor="${i === 0 ? 'start' : i === seasons.length - 1 ? 'end' : 'middle'}">${s.season}</text>`).join('')}</svg>`;
  }
  out.push(section(`<h2>By season</h2>${chart}<div class="cards" style="grid-template-columns:repeat(auto-fill,minmax(100px,1fr))">${seasons.slice().reverse().map(s => `
    <a class="card${sel && sel.S.season === s.season ? ' sel' : ''}" href="${mlink(id)}@${s.season}"><span class="num note">${s.season}</span><span class="num" style="font-size:24px">${Math.round(s.score)}</span>
    <span class="note" style="${s.champion ? 'color:' + GOLD : ''}">${s.champion ? 'Champion' : s.runnerUp ? 'Runner-up' : s.last ? 'Last place' : s.current ? 'In progress · ' + ordinal(s.rank) : ordinal(s.rank) + ' · ' + wl(s.wins, s.losses, s.ties)}</span></a>`).join('')}</div>
    <a class="btn" href="${PX}vs-${encodeURIComponent(id)}~${encodeURIComponent((lb.find(x => x.id !== id) || {}).id || id)}">Compare with another manager →</a>`));
  out.push(managerMoves(id));
  return out.join('');
}
// Profile, bottom: waivers, trades and the draft side by side, career totals on top and each season below.
function managerMoves(id) {
  const list = managerSeasons(id).slice().sort((a, b) => Number(b.S.season) - Number(a.S.season));
  if (!list.length) return '';
  const dyn = LG.format === 'dynasty';
  const so = x => (x.S.isCurrent ? ' <span class="note">so far</span>' : '');
  const panel = (title, top, rows, foot) => `<div class="box move-panel"><span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">${title}</span>
    <div class="move-career">${top}</div><div class="rows">${rows}</div>${foot ? `<span class="note">${foot}</span>` : ''}</div>`;
  const big = (v, cls, sub) => `<span class="note" style="font-size:12px">Career</span><span class="num ${cls}" style="font-size:24px">${v}</span><span class="note">${sub}</span>`;
  const row = (x, v, cls, sub) => `<a class="row" href="${mlink(id)}@${x.S.season}" style="grid-template-columns:44px minmax(0,1fr) auto;text-decoration:none">
    <span class="year">${x.S.season}</span><span class="sub" style="min-width:0">${sub}${so(x)}</span><span class="num ${cls}" style="font-size:14px">${v}</span></a>`;
  // Waivers.
  const wPts = list.reduce((t, x) => t + x.waiv.pts, 0); const wAdds = list.reduce((t, x) => t + x.waiv.adds, 0);
  // Best pickups and picks leave out kickers and defenses.
  const skill = pid => { const pos = M.playerPos(pid); return pos !== 'K' && pos !== 'DEF' && !/^[A-Z]{2,3}$/.test(pid); };
  const topAdd = x => (x.waiv.list || []).filter(a => skill(a.pid)).sort((a, b) => b.pts - a.pts)[0] || null;
  const wBest = list.map(x => topAdd(x) && { x, b: topAdd(x) }).filter(Boolean).sort((a, b) => b.b.pts - a.b.pts)[0];
  const waivers = panel('Waivers', big(signed(wPts), sign(wPts), `${wAdds} pickup${wAdds === 1 ? '' : 's'}${wBest && wBest.b.pts > 0 ? ' · best: ' + player(wBest.b.pid) + ' (' + wBest.x.S.season + ', ' + signed(wBest.b.pts) + ')' : ''}`),
    list.map(x => row(x, signed(x.waiv.pts), sign(x.waiv.pts), `${x.waiv.adds} add${x.waiv.adds === 1 ? '' : 's'}${topAdd(x) && topAdd(x).pts > 0 ? ' · ' + player(topAdd(x).pid) : ''}`)).join(''),
    'Points above a replacement-level starter, for every start.');
  // Trades.
  const sides = x => x.S.trades.map(t => t.sides.find(sd => sd.rid === x.r)).filter(Boolean);
  const tNet = list.reduce((t, x) => t + x.trades.net, 0); const tCount = list.reduce((t, x) => t + x.trades.count, 0);
  const allSides = [].concat.apply([], list.map(sides));
  const gc = {}; allSides.forEach(sd => { if (sd.grade) gc[sd.grade] = (gc[sd.grade] || 0) + 1; });
  const gradeLine = ['A', 'B', 'C', 'D', 'F'].filter(g => gc[g]).map(g => `<span class="grade sm" style="background:${GRADE_COLORS[g]}">${g}</span>${gc[g] > 1 ? '<span class="note">×' + gc[g] + '</span>' : ''}`).join(' ');
  // Tapping the career total lists every trade; tapping a season lists that season's.
  const tradeRow = (x, v, cls, sub) => `<button type="button" class="row rowbtn" data-trade-list="${esc(id)}@${x.S.season}" style="grid-template-columns:44px minmax(0,1fr) auto;text-align:left;width:100%">
    <span class="year">${x.S.season}</span><span class="sub" style="min-width:0">${sub}${so(x)}</span><span class="num ${cls}" style="font-size:14px">${v}</span></button>`;
  const trades = panel('Trades', (tCount ? `<button type="button" class="career-btn" data-trade-list="${esc(id)}">` : '<div>') + big(signed(tNet), sign(tNet), `${tCount} trade${tCount === 1 ? '' : 's'}${gradeLine ? '<span style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;align-items:center">' + gradeLine + '</span>' : ''}${tCount ? '<span class="note" style="margin-top:6px;color:var(--fg-2)">Tap to see every trade →</span>' : ''}`) + (tCount ? '</button>' : '</div>'),
    list.map(x => { const ss = sides(x); return (ss.length ? tradeRow : row)(x, signed(x.trades.net), sign(x.trades.net), ss.length ? `${ss.length} trade${ss.length === 1 ? '' : 's'} · <span class="num" style="letter-spacing:1px;font-weight:600">${ss.map(sd => sd.grade ? `<span style="color:${GRADE_COLORS[sd.grade]}">${sd.grade}</span>` : '').join('')}</span>` : 'No trades'); }).join(''),
    dyn ? 'Value got minus value given over four seasons.' : 'Value got minus value given, rest of the season.');
  // Draft (redraft only).
  let draft = '';
  if (!dyn) {
    const dl = list.filter(x => x.picks > 0);
    const dVal = dl.reduce((t, x) => t + (x.draftVal || 0), 0); const dPicks = dl.reduce((t, x) => t + x.picks, 0);
    const bestOf = x => x.S.picks.filter(p => p.roster_id === x.r && p.pos !== 'K' && p.pos !== 'DEF').sort((a, b) => b.value - a.value)[0];
    const dBest = dl.map(x => ({ x, p: bestOf(x) })).filter(y => y.p).sort((a, b) => b.p.value - a.p.value)[0];
    draft = panel('Draft', dl.length ? big(signed(dVal, 0), sign(dVal), `${dPicks} picks in ${dl.length} draft${dl.length === 1 ? '' : 's'}${dBest ? ' · best: ' + player(dBest.p.player_id) + ' (' + dBest.x.S.season + ', ' + signed(dBest.p.value, 0) + ')' : ''}`) : '<span class="note">No drafts yet</span>',
      dl.map(x => { const b = bestOf(x); return `<button type="button" class="row rowbtn" data-draft-team="${x.S.season}:${x.r}" style="grid-template-columns:44px minmax(0,1fr) auto;text-align:left;width:100%">
        <span class="year">${x.S.season}</span><span class="sub" style="min-width:0">${x.picks} picks${b ? ' · ' + player(b.player_id) : ''}${so(x)}</span><span class="num ${sign(x.draftVal)}" style="font-size:14px">${signed(x.draftVal, 0)}</span></button>`; }).join(''),
      'Positional value vs. draft slot. Tap a season for that draft.');
  } else {
    // Dynasty: every graded draft (rookie drafts and the startup) the manager picked in, with that team's grade.
    const classes = (M.dynDrafts || []).map(C => ({ C, t: (C.teams_ || []).find(t => t.owner === id) })).filter(x => x.t)
      .map(x => Object.assign(x, { best: x.t.picks.filter(p => p.pos !== 'K' && p.pos !== 'DEF').sort((a, b) => b.value - a.value)[0] }))
      .sort((a, b) => Number(b.C.season) - Number(a.C.season) || (a.C.kind === 'startup' ? 1 : -1));
    const dPicks = classes.reduce((t, x) => t + x.t.picks.length, 0);
    const dBest = classes.filter(x => x.best).sort((a, b) => b.best.value - a.best.value)[0];
    const dc = {}; classes.forEach(x => { const g = gradeOf(x.t.z); dc[g] = (dc[g] || 0) + 1; });
    const dLine = ['A', 'B', 'C', 'D', 'F'].filter(g => dc[g]).map(g => `<span class="grade sm" style="background:${GRADE_COLORS[g]}">${g}</span>${dc[g] > 1 ? '<span class="note">×' + dc[g] + '</span>' : ''}`).join(' ');
    const sg = M.scout && M.scout[id];
    const early = C => (C.years <= 1 ? 'early' : C.years === 2 ? 'settling' : '');
    draft = panel('Draft', classes.length ? `<span class="note" style="font-size:12px">Scout grade</span><span class="num" style="font-size:24px">${sg ? Math.round(sg.score) : '—'}</span><span class="note">${sg ? '' : 'No rookie picks graded yet (counts as 50) · '}${dPicks} picks in ${classes.length} draft${classes.length === 1 ? '' : 's'}${dBest ? ' · best: ' + player(dBest.best.player_id) + ' (' + dBest.C.season + ', ' + signed(dBest.best.value, 0) + ')' : ''}${dLine ? '<span style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;align-items:center">' + dLine + '</span>' : ''}</span>` : '<span class="note">No graded drafts yet</span>',
      classes.map(x => { const g = gradeOf(x.t.z); return `<button type="button" class="row rowbtn" data-dyn-team="${dynKey(x.C)}:${x.t.r}" style="grid-template-columns:44px minmax(0,1fr) auto;text-align:left;width:100%">
        <span class="year">${x.C.season}</span><span class="sub" style="min-width:0"><span style="color:${GRADE_COLORS[g]};font-weight:600">${g}</span>${x.C.kind === 'startup' ? ' · Startup' : ''}${x.best ? ' · ' + player(x.best.player_id) : ''}${early(x.C) ? ' <span class="note">' + early(x.C) + '</span>' : ''}</span><span class="num ${sign(x.t.value)}" style="font-size:14px">${signed(x.t.value, 0)}</span></button>`; }).join(''),
      'Each draft is graded against the rest of that draft class (value vs. slot). The scout grade, from rookie drafts, is the draft part of the Manager Score. Tap a draft to open it.');
  }
  return section(`<h2>Waivers, trades &amp; the draft</h2><div class="move-trio">${waivers}${trades}${draft}</div>`);
}

const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

// ---------- Compare ----------
function viewCompare(a, b) {
  const lb = M.leaderboard;
  // The Head to head tab opens on the league's fiercest rivalry.
  if (!a && !b && M.rivalry) { a = M.rivalry.a; b = M.rivalry.b; }
  if (!M.career[a]) a = lb[0].id;
  if (!M.career[b] || b === a) b = (lb.find(x => x.id !== a) || lb[0]).id;
  const A = M.career[a]; const B = M.career[b];
  const r = M.h2hRecord(a, b);
  const opts = sel => lb.map(c => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${name(c.id)}</option>`).join('');
  const poW = r.list.filter(g => g.playoff && g.mine > g.theirs).length;
  const poL = r.list.filter(g => g.playoff && g.mine < g.theirs).length;
  const last = r.list.slice().sort((p, q) => Number(q.season) - Number(p.season) || q.week - p.week)[0];
  const out = [];
  out.push(section(`<h1>Head to head. <span class="soft">Pick any two.</span></h1>
    <div class="pickers"><label for="pickA">Manager 1<select id="pickA" class="a">${opts(a)}</select></label><span class="vs">vs</span>
    <label for="pickB">Manager 2<select id="pickB">${opts(b)}</select></label></div>`, 'hero'));
  out.push(`<section class="paper"><div class="wrap"><span class="label">All-time series</span>
    <div class="line2" style="align-items:center"><span class="stack"><span class="num" style="font-size:44px;line-height:1">${r.w}</span><span style="font-size:13px;font-weight:600">${name(a)}</span></span>
    <span style="color:#6B7B7E">${r.t ? r.t + ' tie' + (r.t > 1 ? 's' : '') : '–'}</span>
    <span class="stack" style="align-items:flex-end"><span class="num" style="font-size:44px;line-height:1;color:#6B7B7E">${r.l}</span><span style="font-size:13px;font-weight:600;color:#4A5A5D">${name(b)}</span></span></div>
    <div class="stats"><div><span>Avg margin</span><span>${r.games ? f1(r.margin) : '—'}</span></div><div><span>Playoffs</span><span>${r.playoff ? poW + '–' + poL : '—'}</span></div>
    <div><span>Last meeting</span><span style="font-size:13px">${last ? last.season + ' W' + last.week + ' · ' + (last.mine > last.theirs ? 'W' : last.mine < last.theirs ? 'L' : 'T') : '—'}</span></div></div></div></section>`);

  // Every game between them, newest first; each opens that game in Matchup history.
  const meetings = r.list.slice().sort((p, q) => Number(q.season) - Number(p.season) || q.week - p.week).map(m => {
    const S = seasonOf(m.season);
    const g = S ? weekGames(S, m.week).find(x => (S.ownerOf[x.a] === a && S.ownerOf[x.b] === b) || (S.ownerOf[x.a] === b && S.ownerOf[x.b] === a)) : null;
    const aw = m.mine > m.theirs; const bw = m.theirs > m.mine;
    const champ = g && g.label === 'Championship'; const po = m.playoff || (g && g.label && g.label !== 'Consolation' && g.label !== 'Toilet bowl');
    const tier = champ ? ' champ' : po ? ' po' : '';
    const cells = `<span class="year">${m.season}</span><span class="note">Week ${m.week}${champ ? ' · Title' : po ? ' · Playoffs' : ''}</span>
      <span class="num${aw ? ' win' : ''}">${f2(m.mine)}</span><span class="num${bw ? ' win' : ''}">${f2(m.theirs)}</span>`;
    return g ? `<button type="button" class="row meet rowbtn${tier}" data-matchup="${m.season}:${m.week}:${g.mid}">${cells}</button>`
      : `<a class="row meet${tier}" href="${PX}matchups@${m.season}@${m.week}">${cells}</a>`;
  });
  out.push(section(`<div class="head"><h2>All meetings</h2><span class="note">${r.games} game${r.games === 1 ? '' : 's'} · tap one for lineups and stats</span></div>
    ${meetings.length ? `<div class="rows"><div class="row meet head-row"><span>Year</span><span>Week</span><span>${name(a)}</span><span>${name(b)}</span></div>${meetings.join('')}</div>` : '<p class="lead">These two have never played each other.</p>'}`));

  const keys = [['Overall', A.score, B.score], ['Results', A.parts.results, B.parts.results], ['Start/sit', A.parts.startSit, B.parts.startSit],
    ['Waivers', A.parts.waivers, B.parts.waivers], ['Trades', A.parts.trades, B.parts.trades], ['Draft', A.parts.draft, B.parts.draft]].filter(k => k[1] != null && k[2] != null);
  out.push(section(`<div class="head"><h2>Manager Score</h2><span class="legend"><span><i style="background:${GOLD}"></i> ${name(a)}</span><span><i style="background:#C9D3D2"></i> ${name(b)}</span></span></div>
    <div class="rows">${keys.map((k, i) => `<div class="row" style="grid-template-columns:82px minmax(0,1fr) 64px;padding:11px 0">
      <span style="font-size:13px;${i === 0 ? 'font-weight:600' : 'color:#C9D3D2'}">${k[0]}</span>
      <span class="stack" style="gap:4px"><span class="bar"><i style="width:${k[1]}%;background:${GOLD}"></i></span><span class="bar"><i style="width:${k[2]}%;background:#C9D3D2"></i></span></span>
      <span class="num" style="font-size:13px;text-align:right">${Math.round(k[1])} / ${Math.round(k[2])}</span></div>`).join('')}</div>`));

  const rows = [['Titles', A.titles, B.titles, A.titles - B.titles], ['Record', wl(A.wins, A.losses, A.ties), wl(B.wins, B.losses, B.ties), A.winPct - B.winPct],
    ['Points per game', f1(A.ppg), f1(B.ppg), A.ppg - B.ppg], ['Start/sit', (A.effPct * 100).toFixed(1) + '%', (B.effPct * 100).toFixed(1) + '%', A.effPct - B.effPct],
    ['Clutch rating', A.clutch != null ? signed(A.clutch * 100) + '%' : '—', B.clutch != null ? signed(B.clutch * 100) + '%' : '—', (A.clutch || 0) - (B.clutch || 0)],
    ['Luck Index', signed(A.luck), signed(B.luck), 0]];
  out.push(section(`<h2>Career side by side</h2><div class="scroll"><table class="table"><thead><tr><th></th><th>${name(a)}</th><th>${name(b)}</th></tr></thead><tbody>
    ${rows.map(x => `<tr><td class="t" style="font-weight:400;color:#A3B2B4;font-size:13px">${x[0]}</td><td style="${x[3] > 0 ? 'color:#F1F4F3;font-weight:500' : 'color:#8A9C9F'}">${x[1]}</td>
      <td style="${x[3] < 0 ? 'color:#F1F4F3;font-weight:500' : 'color:#8A9C9F'}">${x[2]}</td></tr>`).join('')}</tbody></table></div>`));

  const between = M.allTrades.filter(t => t.sides.some(s => s.owner === a) && t.sides.some(s => s.owner === b));
  out.push(section(`<h2>Trades between them</h2>${between.length ? between.map(t => {
    const sa = t.sides.find(s => s.owner === a); const win = sa.net >= 0 ? a : b;
    return `<button type="button" class="box tradebtn"${tradeAttr(t)}><div class="top-line"><span>${t.season} · ${tradeWhen(t)}</span><span>Winner · tap for details</span></div>
      <div class="line2"><span style="font-size:14px;min-width:0">${name(a)} got ${sa.got.map(g => player(g.pid)).join(', ') || 'picks'} for ${sa.sent.map(g => player(g.pid)).join(', ') || 'picks'}</span>
      <span class="num up" style="font-size:14px;white-space:nowrap">${name(win)} ${signed(Math.abs(sa.net))}</span></div></button>`;
  }).join('') : '<p class="lead">These two have never traded with each other.</p>'}`));
  return out.join('');
}

function bindCompare() {
  const pa = document.getElementById('pickA'); const pb = document.getElementById('pickB');
  if (!pa) return;
  const go = () => { location.hash = PX.slice(1) + 'vs-' + encodeURIComponent(pa.value) + '~' + encodeURIComponent(pb.value); };
  pa.addEventListener('change', go); pb.addEventListener('change', go);
}

// ---------- Playoffs ----------
function byeCountFor(S) { let n = 1; while (n < S.playoffTeams) n *= 2; return n - S.playoffTeams; }
const ROUND_NAMES = (total, r) => (r === total ? 'Final' : r === total - 1 ? 'Semifinals' : r === total - 2 ? 'Quarterfinals' : 'Round ' + r);

// ---------- Season bracket ----------
// Sleeper's championship bracket for a season, round by round. Shown once the playoffs begin. Slots Sleeper
// hasn't filled yet read as "winner of …"; the week being played shows live scores.
const roundSpan = (S, r) => (S.roundSpans && S.roundSpans[r - 1]) || [S.playoffWeekStart + r - 1, S.playoffWeekStart + r - 1];
const spanLabel = sp => (sp[1] > sp[0] ? 'Weeks ' + sp[0] + '–' + sp[1] : 'Week ' + sp[0]);
function bracketStarted(S) {
  return (S.winners || []).some(m => typeof m.t1 === 'number' || typeof m.t2 === 'number') && (!S.isCurrent || S.scoredThrough >= S.playoffWeekStart - 1);
}
function seasonBracket(S) {
  const matches = (S.winners || []).filter(m => !m.p || m.p === 1).slice().sort((a, b) => a.r - b.r || a.m - b.m);
  if (!matches.length) return '<p class="lead">No bracket yet.</p>';
  const total = matches.reduce((x, m) => Math.max(x, m.r), 0);
  const seed = r => (S.st[r] ? S.st[r].rank : 99);
  const claimed = new Set();
  (S.winners || []).forEach(m => [m.t1_from, m.t2_from].forEach(f => { if (f && f.w != null) claimed.add(f.w); }));
  const res = {};
  const roundIndex = {};
  const vs = (a, b) => (a != null && b != null ? '#' + seed(a) + ' vs #' + seed(b) : null);
  const winnerOf = k => { const x = res[k]; if (!x) return 'TBD'; if (x.w != null) return null;
    return 'Winner of ' + (vs(x.a, x.b) || ROUND_NAMES(total, x.r).replace(/s$/, '') + ' ' + roundIndex[k]); };
  const rows = [];
  for (let rd = 1; rd <= total; rd++) {
    const inRound = matches.filter(m => m.r === rd);
    inRound.forEach((m, i) => { roundIndex[m.m] = i + 1; });
    const open = [];
    const games = inRound.map(m => {
      const g = { m, r: rd, a: null, b: null, la: null, lb: null };
      [['t1', 'a', 'la'], ['t2', 'b', 'lb']].forEach(([t, k, l]) => {
        const from = m[t + '_from'];
        if (typeof m[t] === 'number') g[k] = m[t];
        else if (from && from.w != null) { const x = res[from.w]; if (x && x.w != null) g[k] = x.w; else g[l] = winnerOf(from.w); }
        else if (from && from.l != null) { const x = res[from.l]; if (x && x.l != null) g[k] = x.l; else g[l] = 'TBD'; }
      });
      if (rd > 1) {
        if (g.a == null && !g.la && g.b != null) open.push({ g, k: 'a', l: 'la', known: g.b });
        if (g.b == null && !g.lb && g.a != null) open.push({ g, k: 'b', l: 'lb', known: g.a });
      }
      return g;
    });
    // A bye team's next opponent: Sleeper leaves it blank until the round before is over.
    if (open.length) {
      open.sort((p, q) => seed(p.known) - seed(q.known));
      const prev = matches.filter(m => m.r === rd - 1 && !m.p && !claimed.has(m.m));
      const winners = prev.map(m => res[m.m] && res[m.m].w).filter(x => x != null);
      if (S.playoffSeedType === 1) {
        if (winners.length === prev.length) { winners.sort((p, q) => seed(q) - seed(p)); open.forEach((o, i) => { if (winners[i] != null) o.g[o.k] = winners[i]; }); }
        else open.forEach((o, i) => { o.g[o.l] = open.length > 1 && i === open.length - 1 ? 'Highest seed left' : i === 0 ? 'Lowest seed left' : 'Round 1 winner'; });
      } else {
        const top = m => Math.min(seed(m.t1), seed(m.t2));
        prev.sort((p, q) => top(q) - top(p));
        open.forEach((o, i) => { const pm = prev[i]; if (!pm) return; const x = res[pm.m];
          if (x && x.w != null) o.g[o.k] = x.w; else o.g[o.l] = 'Winner of ' + (vs(x && x.a, x && x.b) || 'round 1'); });
      }
    }
    games.forEach(g => {
      const m = g.m; const span = roundSpan(S, rd); const week = span[1];
      // Two-week rounds add up both weeks (the second while it's being played).
      const pts = r => { if (r == null) return null; let t = 0; let any = false;
        for (let w = span[0]; w <= span[1]; w++) { const e = S.byWeek[w] && S.byWeek[w][r]; if (e) { t += e.points || 0; any = true; } }
        return any ? t : null; };
      g.week = span[0]; g.ap = pts(g.a); g.bp = pts(g.b);
      g.done = m.w != null && week <= S.scoredThrough;
      g.live = !g.done && S.isCurrent && S.currentWeek >= span[0] && S.currentWeek <= span[1] && g.a != null && g.b != null && (g.ap || 0) + (g.bp || 0) > 0;
      g.w = g.done ? m.w : null;
      res[m.m] = { r: rd, a: g.a, b: g.b, w: g.w, l: g.w != null ? (g.w === g.a ? g.b : g.a) : null };
    });
    rows.push(games);
  }
  const r1 = new Set(); (rows[0] || []).forEach(g => { r1.add(g.a); r1.add(g.b); });
  const byeTeams = [].concat.apply([], (rows[1] || []).map(g => [g.a, g.b])).filter(r => r != null && !r1.has(r)).sort((a, b) => seed(a) - seed(b));
  const side = (g, r, label, p, other) => {
    if (r == null) return `<div class="line2"><span class="trail-t">${label || 'TBD'}</span><span></span></div>`;
    const lead = g.done ? g.w === r : g.live ? p >= other : null;
    const cls = lead == null ? '' : lead ? 'lead-t' : 'trail-t';
    const show = (g.done || g.live) && p != null;
    return `<div class="line2"><span class="${cls}"><span class="num note">${seed(r)}</span> ${name(S.ownerOf[r])}</span><span class="num ${cls}">${show ? f2(p) : ''}</span></div>`;
  };
  const gameBox = g => {
    const inner = side(g, g.a, g.la, g.ap, g.bp) + side(g, g.b, g.lb, g.bp, g.ap);
    const key = (g.done || g.live) && g.a != null && g.b != null ? gameKey(S, g.week, g.a) : null;
    return key ? `<button type="button" class="pgame mbtn" data-matchup="${key}">${inner}</button>` : `<div class="pgame">${inner}</div>`;
  };
  const fin = rows[total - 1] && rows[total - 1].find(g => g.m.p === 1);
  const champ = fin && fin.w != null ? fin.w : null;
  return `${byeTeams.length ? `<p class="note" style="margin:0 0 10px">Byes: ${byeTeams.map(r => '<span class="num">' + seed(r) + '</span> ' + name(S.ownerOf[r])).join(', ')}</p>` : ''}
    <div class="bracket">${rows.map((games, i) => { const live = games.some(g => g.live);
      return `<div class="round"><span class="note rlabel">${ROUND_NAMES(total, i + 1)} · ${spanLabel(roundSpan(S, i + 1))}${live ? ' · <span class="up">Live</span>' : ''}</span><div class="rgames">${games.map(gameBox).join('')}</div></div>`; }).join('')}</div>
    ${champ != null ? `<p style="margin:12px 0 0;display:flex;align-items:center;gap:8px">${TROPHY(GOLD, 16)} <b>${name(S.ownerOf[champ])}</b> <span class="note">won the ${S.season} title</span></p>` : ''}`;
}
function bracketSection(S) {
  return section(`<div class="head"><h2>Playoff bracket</h2><span class="note">Numbers are seeds${S.isCurrent && !S.champion ? ' · scores update live' : ''}</span></div>
    <div id="season-bracket">${seasonBracket(S)}</div><span class="note">Tap a game for lineups.</span>`);
}

function viewPlayoffs() {
  const done = completed();
  // The season being played joins the playoff tables as soon as its bracket is set, week by week.
  const live = M.seasons.find(S => S.isCurrent && !S.champion && bracketStarted(S));
  const pl = live ? [live].concat(done) : done;
  const out = [];
  out.push(section(`<div class="eyebrow">${TROPHY(GOLD, 13)} Playoff history</div>
    <h1>Every bracket, every year. <span class="soft">Who shows up when it counts.</span></h1>`, 'hero'));

  // Career playoff table.
  const P = {};
  const row = id => (P[id] = P[id] || { id, apps: 0, byes: 0, w: 0, l: 0, pts: 0, games: 0, finals: 0, titles: 0, regPts: 0, regGames: 0 });
  pl.forEach(S => {
    const byes = byeCountFor(S);
    S.playoffRids.forEach(r => { const x = row(S.ownerOf[r]); x.apps++; if (S.st[r].rank <= byes) x.byes++; });
    S.finalists.forEach(r => { row(S.ownerOf[r]).finals++; });
    if (S.champion) row(S.ownerOf[S.champion]).titles++;
    S.games.filter(g => g.playoff).forEach(g => [[g.a, g.ap, g.bp], [g.b, g.bp, g.ap]].forEach(([r, mine, theirs]) => {
      const x = row(S.ownerOf[r]); x.games++; x.pts += mine; if (mine > theirs) x.w++; else if (mine < theirs) x.l++;
    }));
  });
  Object.values(P).forEach(x => { const c = M.career[x.id]; x.regPpg = c ? c.ppg : 0; });
  const rows = Object.values(P).map(x => ({ name: nowDot(x.id) + name(x.id), href: mlink(x.id), wl: wl(x.w, x.l),
    tag: x.titles ? ` <span class="note gold-t">${'★'.repeat(Math.min(x.titles, 5))}</span>` : '',
    v: { apps: x.apps, byes: x.byes, wins: x.games ? x.w / x.games + x.w / 1000 : 0, titles: x.titles, finals: x.finals,
      ppg: x.games ? x.pts / x.games : 0, clutch: x.games && x.regPpg ? (x.pts / x.games / x.regPpg - 1) * 100 : 0, tie: x.apps } }));
  const cols = [
    { key: 'pos', label: '#', cell: (r, i) => `<td class="rk">${i + 1}</td>` },
    { key: 'name', label: 'Team', left: true, cell: r => `<td class="t"><a href="${r.href}" style="text-decoration:none">${r.name}</a>${r.tag}</td>` },
    { key: 'apps', label: 'Apps', sortable: true, cell: r => cellNum(String(r.v.apps)) },
    { key: 'byes', label: 'Byes', sortable: true, cell: r => cellNum(String(r.v.byes), '#C9D3D2') },
    { key: 'wins', label: 'W–L', sortable: true, cell: r => cellNum(r.wl) },
    { key: 'finals', label: 'Finals', sortable: true, cell: r => cellNum(String(r.v.finals), '#C9D3D2') },
    { key: 'titles', label: 'Titles', sortable: true, cell: r => cellNum(String(r.v.titles)) },
    { key: 'ppg', label: 'PPG', sortable: true, cell: r => cellNum(r.v.ppg ? f1(r.v.ppg) : '—', '#C9D3D2') },
    { key: 'clutch', label: 'Clutch', sortable: true, cell: r => `<td class="${sign(r.v.clutch)}">${r.v.ppg ? signed(r.v.clutch) + '%' : '—'}</td>` }
  ];
  out.push(section(`<div class="head"><h2>Playoff standings</h2><span class="note">${live ? 'Includes ' + live.season + ' so far' : 'Every season'} · tap a column to sort</span></div>
    ${rows.length ? sortTable(cols, rows, { key: 'titles' }) : '<p class="lead">No finished playoffs yet.</p>'}
    <span class="note">${NOW_NOTE}Apps = playoff appearances. Byes = first-round byes. W–L and PPG count championship-bracket games only (no 3rd-place or consolation games). Clutch = playoff PPG vs. regular-season PPG.</span>`));

  // Playoff records.
  const all = [];
  pl.forEach(S => S.games.filter(g => g.playoff).forEach(g => all.push({ S, g })));
  if (all.length) {
    const flat = [].concat.apply([], all.map(({ S, g }) => [{ S, g, r: g.a, me: g.ap, them: g.bp, opp: g.b }, { S, g, r: g.b, me: g.bp, them: g.ap, opp: g.a }]));
    const hi = flat.slice().sort((a, b) => b.me - a.me)[0];
    const lo = flat.filter(x => x.me > 0).sort((a, b) => a.me - b.me)[0];
    const blow = all.slice().sort((a, b) => Math.abs(b.g.ap - b.g.bp) - Math.abs(a.g.ap - a.g.bp))[0];
    const close = all.filter(x => x.g.ap !== x.g.bp).sort((a, b) => Math.abs(a.g.ap - a.g.bp) - Math.abs(b.g.ap - b.g.bp))[0];
    const finals = flat.filter(x => x.g.placement === 1 && x.me > x.them).sort((a, b) => b.me - a.me)[0];
    const win = x => (x.g.ap > x.g.bp ? x.g.a : x.g.b); const lose = x => (x.g.ap > x.g.bp ? x.g.b : x.g.a);
    const tiles = [
      ['Highest playoff score', f2(hi.me), name(hi.S.ownerOf[hi.r]), hi.S.season + ' · Week ' + hi.g.week, gameKey(hi.S, hi.g.week, hi.r)],
      lo ? ['Lowest playoff score', f2(lo.me), name(lo.S.ownerOf[lo.r]), lo.S.season + ' · Week ' + lo.g.week, gameKey(lo.S, lo.g.week, lo.r)] : null,
      ['Biggest playoff blowout', '+' + f2(Math.abs(blow.g.ap - blow.g.bp)), name(blow.S.ownerOf[win(blow)]) + ' over ' + name(blow.S.ownerOf[lose(blow)]), blow.S.season + ' · Week ' + blow.g.week, gameKey(blow.S, blow.g.week, blow.g.a)],
      close ? ['Closest playoff game', f2(Math.abs(close.g.ap - close.g.bp)), name(close.S.ownerOf[win(close)]) + ' over ' + name(close.S.ownerOf[lose(close)]), close.S.season + ' · Week ' + close.g.week, gameKey(close.S, close.g.week, close.g.a)] : null,
      finals ? ['Best title-game score', f2(finals.me), name(finals.S.ownerOf[finals.r]), finals.S.season + ' final', gameKey(finals.S, finals.g.week, finals.r)] : null
    ].filter(Boolean);
    out.push(section(`<h2>Playoff records</h2><div class="tiles">${tiles.map(t => { const inner = `<span class="k">${t[0]}</span><span class="v">${t[1]}</span><span class="w">${t[2]}</span><span class="d">${t[3]}</span>`;
      return t[4] ? `<button type="button" class="tile tbtn" data-matchup="${t[4]}">${inner}</button>` : `<div class="tile">${inner}</div>`; }).join('')}</div>
    <span class="note">Tap a record to see that game's lineups.</span>`));
  }

  // Brackets, newest first. The current season shows the seeding as it stands.
  const cur = M.seasons.find(S => S.isCurrent && !S.champion);
  let brackets = '';
  if (cur && bracketStarted(cur)) {
    brackets += `<details class="calc" open><summary>${cur.season} · playoffs underway</summary><div class="calc-body">${seasonBracket(cur)}
      <a class="btn" href="${PX}s${cur.season}">Title odds →</a></div></details>`;
  } else if (cur && cur.regWeeks.length) {
    const byes = byeCountFor(cur);
    brackets += `<details class="calc" open><summary>${cur.season} · if the season ended today</summary><div class="calc-body"><div class="rows">
      ${cur.standings.slice(0, cur.playoffTeams).map((x, i) => `<a class="row" href="${mlink(cur.ownerOf[x.rid])}" style="grid-template-columns:32px minmax(0,1fr) auto;padding:10px 0">
        <span class="num note">${i + 1}</span><span class="stack"><span style="font-size:14px;font-weight:500">${name(cur.ownerOf[x.rid])}</span><span class="sub">${wl(x.wins, x.losses, x.ties)} · ${comma(x.pf)} PF</span></span>
        ${i < byes ? '<span class="tag up">Bye</span>' : '<span></span>'}</a>`).join('')}</div>
      <a class="btn" href="${PX}s${cur.season}">Playoff and title odds →</a></div></details>`;
  }
  done.forEach((S, k) => {
    brackets += `<details class="calc"${k === 0 && !brackets ? ' open' : ''}><summary><span>${S.season}${S.champion ? ` · <span class="gold-t">${name(S.ownerOf[S.champion])}</span>` : ''}</span></summary><div class="calc-body">
      ${seasonBracket(S)}
    </div></details>`;
  });
  out.push(section(`<h2>Brackets</h2><div style="display:flex;flex-direction:column;gap:8px">${brackets || '<p class="lead">No playoffs yet.</p>'}</div>
    <span class="note">Numbers are seeds. Winners in white.</span>`));
  return out.join('');
}

// ---------- Matchup history ----------
const SLOT_LABEL = { SUPER_FLEX: 'SF', FLEX: 'FLX', WRRB_FLEX: 'W/R', REC_FLEX: 'W/T', IDP_FLEX: 'IDP' };
const slotLabel = s => SLOT_LABEL[s] || s;

// What a playoff-week game was: a bracket round, a placement game or a consolation game.
function gameLabel(S, w, a, b) {
  if (w < S.playoffWeekStart) return '';
  const r = w - S.playoffWeekStart + 1;
  const same = m => m.r === r && ((m.t1 === a && m.t2 === b) || (m.t1 === b && m.t2 === a));
  const total = (S.winners || []).filter(m => !m.p || m.p === 1).reduce((x, m) => Math.max(x, m.r), 0);
  const win = (S.winners || []).find(same);
  if (win) return win.p === 1 ? 'Championship' : win.p ? ordinal(win.p) + ' place game' : ROUND_NAMES(total, r);
  const lose = (S.losers || []).find(same);
  if (lose && lose.p === 1) return 'Toilet bowl';
  return 'Consolation';
}

// Every two-team matchup in a week, bracket games first.
function weekGames(S, w) {
  const groups = {};
  Object.values(S.byWeek[w] || {}).forEach(m => { if (m.matchup_id != null) (groups[m.matchup_id] = groups[m.matchup_id] || []).push(m); });
  const list = Object.keys(groups).map(Number).sort((x, y) => x - y).filter(k => groups[k].length === 2).map(k => {
    const [A, B] = groups[k];
    return { mid: k, a: A.roster_id, b: B.roster_id, ap: A.points, bp: B.points, label: gameLabel(S, w, A.roster_id, B.roster_id) };
  });
  const rank = g => (!g.label ? 0 : g.label === 'Championship' ? 0 : /final|Round/i.test(g.label) ? 1 : /place/.test(g.label) ? 2 : g.label === 'Toilet bowl' ? 4 : 3);
  return list.sort((x, y) => rank(x) - rank(y) || x.mid - y.mid);
}

function historyWeeks(S) {
  const last = Math.min(S.lastWeek, Math.max(S.scoredThrough, S.isCurrent ? S.currentWeek || 0 : 0));
  const weeks = [];
  for (let w = 1; w <= last; w++) {
    const games = weekGames(S, w);
    if (!games.length) continue;
    const live = w > S.scoredThrough;
    if (live && !games.some(g => g.ap || g.bp)) continue;
    weeks.push({ w, games, live });
  }
  return weeks;
}

function viewMatchups(seasonSel, openWeek) {
  const S = M.seasons.find(x => x.season === seasonSel) || M.seasons[0];
  const nm = r => name(S.ownerOf[r]);
  const weeks = historyWeeks(S);
  const out = [];
  out.push(section(`<div class="eyebrow">Matchup history</div>
    <h1>${S.season} matchups. <span class="soft">Every week, every score.</span></h1>
    <nav class="chips" aria-label="Choose a season">${M.seasons.map(x => `<a class="pill${x === S ? ' on' : ''}" href="${PX}matchups@${x.season}">${x.isCurrent ? '<span class="dot"></span>' : ''}${x.season}</a>`).join('')}</nav>`, 'hero'));
  if (!weeks.length) { out.push(section('<p class="lead">No games played yet this season.</p>')); return out.join(''); }
  const gameRow = (w, g) => { const aw = g.ap > g.bp; const bw = g.bp > g.ap;
    return `<button type="button" class="pgame mbtn" data-matchup="${S.season}:${w}:${g.mid}">
      ${g.label ? `<span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">${g.label}</span>` : ''}
      <span class="line2"><span class="${aw ? 'lead-t' : 'trail-t'}">${nm(g.a)}</span><span class="num ${aw ? '' : 'trail-t'}">${f2(g.ap)}</span></span>
      <span class="line2"><span class="${bw ? 'lead-t' : 'trail-t'}">${nm(g.b)}</span><span class="num ${bw ? '' : 'trail-t'}">${f2(g.bp)}</span></span></button>`; };
  const blocks = weeks.slice().reverse().map(({ w, games, live }) => {
    const flat = [].concat.apply([], games.map(g => [[g.a, g.ap], [g.b, g.bp]]));
    const hi = flat.sort((x, y) => y[1] - x[1])[0];
    const tag = live ? 'In progress' : w >= S.playoffWeekStart ? 'Playoffs' : '';
    return `<details class="calc" data-week="${w}"${w === openWeek ? ' open' : ''}><summary><span>Week ${w}${tag ? ` · <span class="note">${tag}</span>` : ''}</span><span class="note" style="margin-left:auto;padding-left:10px">High: ${nm(hi[0])} ${f1(hi[1])}</span></summary>
      <div class="calc-body"><div class="mgrid">${games.map(g => gameRow(w, g)).join('')}</div></div></details>`;
  });
  out.push(section(`<div class="head"><h2>Weeks</h2><span class="note">Newest first · tap a week, then a game for both lineups</span></div>
    <div style="display:flex;flex-direction:column;gap:8px">${blocks.join('')}</div>`));
  return out.join('');
}

// The matchup key (season:week:matchup) for the game a roster played that week, for the pop-up.
function gameKey(S, week, rid) {
  if (!S || !week || rid == null) return null;
  const g = weekGames(S, week).find(x => x.a === rid || x.b === rid);
  return g ? S.season + ':' + week + ':' + g.mid : null;
}
const ridOf = (S, owner) => (S ? S.rids.find(x => S.ownerOf[x] === owner) : null);

// One-line box score from Sleeper's weekly stats.
function statLine(pos, s) {
  if (!s) return '';
  const n = k => Math.round((s[k] || 0) * 10) / 10;
  const td = k => (n(k) ? ', ' + n(k) + ' TD' : '');
  const parts = [];
  if (n('pass_att')) parts.push(n('pass_cmp') + '/' + n('pass_att') + ', ' + n('pass_yd') + ' pass yd' + td('pass_td') + (n('pass_int') ? ', ' + n('pass_int') + ' INT' : ''));
  if (n('rush_att')) parts.push(n('rush_att') + ' car, ' + n('rush_yd') + ' yd' + td('rush_td'));
  if (n('rec') || n('rec_tgt')) parts.push(n('rec') + '/' + (n('rec_tgt') || n('rec')) + ' rec, ' + n('rec_yd') + ' yd' + td('rec_td'));
  if (n('fga') || n('xpa')) parts.push('FG ' + n('fgm') + '/' + n('fga') + (n('fgm_lng') ? ' (long ' + n('fgm_lng') + ')' : '') + ', XP ' + n('xpm') + '/' + n('xpa'));
  if (pos === 'DEF' && (s.pts_allow != null || n('sack'))) {
    const d = [];
    if (n('sack')) d.push(n('sack') + ' sack' + (n('sack') === 1 ? '' : 's'));
    if (n('int')) d.push(n('int') + ' INT');
    if (n('fum_rec')) d.push(n('fum_rec') + ' FR');
    if (n('def_td')) d.push(n('def_td') + ' TD');
    if (n('safe')) d.push(n('safe') + ' safety');
    if (s.pts_allow != null) d.push(n('pts_allow') + ' pts allowed');
    parts.push(d.join(', '));
  }
  if (n('fum_lost')) parts.push(n('fum_lost') + ' fum lost');
  return parts.join(' · ');
}

function openMatchup(key) {
  const [season, wk, mid] = key.split(':');
  const S = seasonOf(season); const w = Number(wk);
  if (!S) return;
  const g = weekGames(S, w).find(x => x.mid === Number(mid));
  if (!g) return;
  const A = S.byWeek[w][g.a]; const B = S.byWeek[w][g.b];
  const pts = (m, p) => (m.players_points[p] || 0);
  const taxiOf = r => (S.taxi && S.taxi[r]) || new Set();
  // Non-starters split into bench (IR included) and taxi squad, each sorted by points.
  const group = (m, r, kind) => m.players.filter(p => m.starters.indexOf(p) < 0)
    .filter(p => (kind === 'TX') === taxiOf(r).has(p)).sort((x, y) => pts(m, y) - pts(m, x));
  const best = (m, r) => { const pool = m.players.filter(p => !taxiOf(r).has(p) || m.starters.indexOf(p) >= 0);
    return Math.max(optimalPoints(S.startSlots || S.slots, pool, m.players_points, S.posOf), sum(m.starters.map(p => pts(m, p)))); };
  const slots = S.startSlots || S.slots;
  const cellL = (m, p) => !p || p === '0' ? '<span class="pl note">Empty</span>' : `<span class="pl"><span class="pn">${player(p)}</span><span class="note">${esc(M.playerPos(p) || '')}</span><span class="sl" data-sl="${esc(p)}"></span></span>`;
  const cellR = (m, p) => !p || p === '0' ? '<span class="pl r note">Empty</span>' : `<span class="pl r"><span class="pn">${player(p)}</span><span class="note">${esc(M.playerPos(p) || '')}</span><span class="sl" data-sl="${esc(p)}"></span></span>`;
  const ptsCell = (m, p, r) => `<span class="num${r ? ' r' : ''}">${p && p !== '0' ? f2(pts(m, p)) : '—'}</span>`;
  const n = Math.max(A.starters.length, B.starters.length, slots.length);
  let rowsHtml = '';
  for (let i = 0; i < n; i++) {
    const pa = A.starters[i]; const pb = B.starters[i];
    const ha = pa && pb && pts(A, pa) > pts(B, pb); const hb = pa && pb && pts(B, pb) > pts(A, pa);
    rowsHtml += `<div class="mrow${ha ? ' la' : ''}${hb ? ' lb' : ''}">${cellL(A, pa)}${ptsCell(A, pa)}<span class="slot">${esc(slotLabel(slots[i] || ''))}</span>${ptsCell(B, pb, 1)}${cellR(B, pb)}</div>`;
  }
  const GROUPS = [['BN', 'Bench'], ['TX', 'Taxi squad']];
  const benchHtml = GROUPS.map(([kind, label]) => {
    const xa = group(A, g.a, kind); const xb = group(B, g.b, kind);
    if (!xa.length && !xb.length) return '';
    let h = `<span class="note mlabel">${label}</span>`;
    for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
      const x = xa[i]; const y = xb[i];
      h += `<div class="mrow bn">${x ? cellL(A, x) + ptsCell(A, x) : '<span></span><span></span>'}<span class="slot">${kind}</span>${y ? ptsCell(B, y, 1) + cellR(B, y) : '<span></span><span></span>'}</div>`;
    }
    return h;
  }).join('');
  const head = (m, r, right) => { const won = m.points > (r === g.a ? g.bp : g.ap); const edited = Math.abs(sum(m.starters.map(p => pts(m, p))) - m.points) > 0.01;
    return `<div class="stack"${right ? ' style="text-align:right;align-items:flex-end"' : ''}><a class="name" href="${mlink(S.ownerOf[r])}" data-close style="text-decoration:none">${name(S.ownerOf[r])}</a>
      <span class="num${won ? '' : ' trail-t'}" style="font-size:26px;font-weight:600">${f2(m.points)}</span>
      <span class="note">Best possible ${f1(best(m, r))}${edited ? ' · score set by commissioner' : ''}</span></div>`; };
  let dlg = document.getElementById('matchup-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'matchup-modal';
    dlg.className = 'modal wide';
    dlg.setAttribute('aria-labelledby', 'matchup-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="matchup-title" style="font-size:18px">${S.season} · Week ${w}${g.label ? ' · ' + g.label : ''}</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="mhead">${head(A, g.a)}${head(B, g.b, 1)}</div>
    <div class="mtable"><span class="note mlabel">Starters</span>${rowsHtml}
      ${benchHtml}</div>
    ${location.hash.indexOf(PX + 'matchups') === 0 ? '' : `<a class="btn" href="${PX}matchups@${S.season}@${w}@${g.mid}" data-close style="align-self:flex-start">Open in Matchup history →</a>`}
    <p class="note" style="margin:0">Highlighted points won that lineup slot. Best possible = the highest score that week's roster could have started${S.taxi ? ' (taxi players left out)' : ''}.${S.taxi ? ' Sleeper only saves the latest taxi squads, so older weeks use ' + (S.isCurrent ? 'the current ones' : 'the end-of-season ones') + '.' : ''}</p>
  </div>`;
  dlg.dataset.key = key;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
  // Player stat lines load after the pop-up opens (one request per week; the live week is always re-pulled).
  const ptsOf = pid => (A.players_points[pid] != null ? A.players_points[pid] : B.players_points[pid]) || 0;
  dlg.querySelectorAll('[data-sl]').forEach(el => { el.textContent = '…'; });
  loadWeekStats(S.season, w, S.isCurrent && w > S.scoredThrough).then(stats => {
    if (!dlg.open || dlg.dataset.key !== key) return;
    dlg.querySelectorAll('[data-sl]').forEach(el => {
      const pid = el.dataset.sl;
      el.textContent = statLine(M.playerPos(pid), stats[pid]) || (ptsOf(pid) ? '' : S.isCurrent && w > S.scoredThrough ? 'Yet to play' : 'Did not play');
    });
  }).catch(() => { dlg.querySelectorAll('[data-sl]').forEach(el => { el.textContent = ''; }); });
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-matchup]');
  if (!b) return;
  // Links inside a live matchup card (manager names, head-to-head) still go where they point.
  const link = e.target.closest('a');
  if (link && b.contains(link)) return;
  e.preventDefault(); openMatchup(b.dataset.matchup);
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('div[role="button"]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const b = e.target.closest && e.target.closest('.mclick[data-matchup]');
  if (b && e.target === b) { e.preventDefault(); openMatchup(b.dataset.matchup); }
});


// ---------- Dynasty drafts (rookie, startup, supplemental), judged over the long run ----------
const KIND_LABEL = { rookie: 'Rookie draft', startup: 'Startup draft', supplemental: 'Supplemental draft' };
const dynKey = C => C.season + '-' + C.kind;
const MULTI = 3; // a multi-hit = starter-level finishes in this many seasons or more
const isMulti = p => p.hitYears.length >= MULTI;
// "Traded" tag: who he went to and when; tapping it opens the trade.
const tradedTag = p => (p.traded ? ` <button type="button" class="tag-trade"${tradeAttr(p.traded.trade)} title="Traded ${p.traded.season} Week ${p.traded.week}${p.traded.toOwner ? ' to ' + esc(M.nameOf(p.traded.toOwner)) : ''}">Traded${p.traded.toOwner ? ' → ' + name(p.traded.toOwner) : ''}</button>` : '');
const hitMark = p => (!p.hit ? '' : `<span class="up" title="Starter-level in ${p.hitYears.join(', ')}">✓${p.hitYears.length > 1 ? '<span class="note" style="color:inherit"> ×' + p.hitYears.length + '</span>' : ''}</span>`) + (p.elite ? ` <span class="gold-t" title="Elite (top-tier finish) in ${p.eliteYears.join(', ')}">★${p.eliteYears.length > 1 ? '×' + p.eliteYears.length : ''}</span>` : '');
const confidence = C => (C.years <= 1 ? 'Early · year 1' : C.years === 2 ? 'Settling · year 2' : 'Final · year ' + C.years);
const pickLabel = (C, p) => p.round + '.' + String(p.slot).padStart(2, '0');
const yearCells = (C, p) => p.byYear.map((v, i) => { const el = p.eliteYears && p.eliteYears.indexOf(String(Number(C.season) + i)) >= 0;
  return `<td style="color:${el ? '#E8B04B' : v > 0 ? '#F1F4F3' : '#6B7B7E'}">${v > 0 ? '+' + Math.round(v) : '0'}${el ? '★' : ''}</td>`; }).join('');
const yearHeads = C => Array.from({ length: C.years }, (_, i) => `<th title="${Number(C.season) + i}">Y${i + 1}</th>`).join('');

function dynTeamRows(C) {
  return `<div class="rows">${C.teams_.map(t => { const g = gradeOf(t.z); const best = t.picks.slice().sort((x, y) => y.value - x.value)[0];
    return `<button type="button" class="row rowbtn" data-dyn-team="${dynKey(C)}:${t.r}" style="grid-template-columns:40px minmax(0,1fr) auto">
      <span class="grade" style="background:${GRADE_COLORS[g]}">${g}</span>
      <span class="stack"><span class="name" style="font-size:15px">${name(t.owner)}</span><span class="sub">${t.hits} of ${t.picks.length} hit${t.picks.filter(isMulti).length ? ' · ' + t.picks.filter(isMulti).length + ' multi-hit' : ''}${t.picks.filter(p => p.elite).length ? ' · ' + t.picks.filter(p => p.elite).length + ' elite' : ''}${best ? ' · best: ' + player(best.player_id) + ' (' + pickLabel(C, best) + ')' : ''}</span></span>
      <span class="num ${sign(t.value)}" style="font-size:15px">${signed(t.value, 0)}</span></button>`; }).join('')}</div>`;
}

function dynExplainer(C) {
  return `<span class="note">Value = each player's points above a replacement-level starter at his position in every season since the draft (never below 0), with elite seasons multiplied (up to ×2) and later seasons counting a little less. It's compared with ${C.basis === 'history' ? 'what picks near the same slot produced after the same number of seasons in this league\'s earlier ' + KIND_LABEL[C.kind].toLowerCase() + 's' : 'the picks around it in this draft (not enough earlier ' + KIND_LABEL[C.kind].toLowerCase() + 's yet to compare against)'}. Misses count more early (1.5× in round 1) and less late. A <b>hit</b> = a starter-level finish at his position in any season. Grades firm up each year: early, settling, then final from year 3.</span>`;
}

function viewDynDrafts(sel) {
  const C0 = M.dynDrafts;
  const order = C0.slice().sort((x, y) => Number(y.season) - Number(x.season) || ['rookie', 'startup', 'supplemental'].indexOf(x.kind) - ['rookie', 'startup', 'supplemental'].indexOf(y.kind));
  const C = order.find(x => dynKey(x) === sel) || order.find(x => x.season === sel && x.kind === 'rookie') || order.find(x => x.kind === 'rookie') || order[0];
  const out = [];
  const lead = C.graded && C.teams_ && C.teams_.length ? `${name(C.teams_[0].owner)} leads${C.years < 3 ? ' so far' : ''}.` : C.graded ? '' : 'Roster fill-ins, not graded.';
  out.push(section(`<div class="eyebrow">${KIND_LABEL[C.kind]}${C.graded ? ' · ' + confidence(C) : ''}</div>
    <h1>${C.season} ${KIND_LABEL[C.kind].toLowerCase()}. <span class="soft">${lead}</span></h1>
    <button type="button" class="info-btn" data-dyn-info aria-label="How dynasty draft grades work">ⓘ How this works</button>
    <nav class="chips" aria-label="Choose a draft">${order.map(x => `<a class="pill${x === C ? ' on' : ''}" href="${PX}drafts@${dynKey(x)}">${x.season} ${x.kind === 'rookie' ? 'Rookie' : x.kind === 'startup' ? 'Startup' : 'Supplemental'}</a>`).join('')}</nav>`, 'hero'));

  if (C.graded && C.teams_) {
    out.push(section(`<div class="head"><h2>Team grades</h2><span class="note">${C.years} season${C.years === 1 ? '' : 's'} of results · tap a team for every pick</span></div>${dynTeamRows(C)}${dynExplainer(C)}`));
    // Hit rate by round
    const rounds = [...new Set(C.picks.map(p => p.round))].sort((x, y) => x - y);
    out.push(section(`<div class="head"><h2>Hit rate by round</h2><span class="note">Starter-level finish in any season</span></div>
      <div class="scroll"><table class="table"><thead><tr><th style="text-align:left">Round</th><th>Picks</th><th>Hits</th><th>Hit rate</th><th>Multi-hits</th><th>Elite</th><th>Avg value</th></tr></thead><tbody>
      ${rounds.map(rd => { const ps = C.picks.filter(p => p.round === rd); const h = ps.filter(p => p.hit).length;
        return `<tr><td class="t">Round ${rd}</td><td>${ps.length}</td><td>${h}</td><td>${Math.round(h / ps.length * 100)}%</td><td>${ps.filter(isMulti).length} <span class="note">(${Math.round(ps.filter(isMulti).length / ps.length * 100)}%)</span></td><td>${ps.filter(p => p.elite).length} <span class="note">(${Math.round(ps.filter(p => p.elite).length / ps.length * 100)}%)</span></td><td style="color:#C9D3D2">${f1(ps.reduce((t, p) => t + p.total, 0) / ps.length)}</td></tr>`; }).join('')}</tbody></table></div>
      <span class="note">Hit = a starter-level season at his position. Multi-hit = ${MULTI} or more starter-level seasons. Elite ★ = a top-tier finish (about top 6 at his position) in a season${C.years < MULTI ? ' (this draft has only ' + C.years + ' season' + (C.years === 1 ? '' : 's') + ' so far, so none are possible yet)' : ''}.</span>`));
    // Multi-hit players
    const multis = C.picks.filter(isMulti).sort((x, y) => y.hitYears.length - x.hitYears.length || y.total - x.total);
    if (C.years >= MULTI) out.push(ddSection('Multi-hits', multis.length + ' player' + (multis.length === 1 ? '' : 's') + ' with ' + MULTI + '+ starter seasons', multis.length ? `<div class="rows">${multis.map(p => `<div class="row" style="grid-template-columns:52px minmax(0,1fr) auto;padding:11px 0"><span class="num note">${pickLabel(C, p)}</span>
        <span class="stack"><span style="font-size:14px;font-weight:500">${player(p.player_id)} <span class="note">${esc(p.pos || '')}</span></span><span class="sub">${name(p.owner)} · starter in ${p.hitYears.join(', ')}${p.bestFinish ? ' · best ' + esc(p.pos || '') + p.bestFinish : ''}</span></span>
        <span class="num up" style="font-size:14px">${p.hitYears.length}×</span></div>`).join('')}</div>` : '<p class="lead">No multi-hits from this draft.</p>'));
  } else {
    out.push(section(`<p class="lead">A supplemental draft fills out rosters with veterans and leftover players, so it isn't graded or counted in anyone's draft record. Each player's value since is shown for reference.</p>`));
  }

  {
    const dr = (C.S.drafts || []).find(d => d.draftId === C.draftId);
    out.push(draftBoard({ title: C.season + ' ' + C.kind + ' draft board', picks: C.picks, n: C.teams, dr, team: r => name(C.S.ownerOf[r]),
      grade: p => (C.graded && p.z != null ? gradeOf(p.z) : null),
      attrs: p => (C.teams_ ? ` data-dyn-team="${dynKey(C)}:${p.roster_id}"` : ''),
      under: p => (p.bestFinish ? 'Best finish ' + esc(p.pos || '') + p.bestFinish : 'No ranked finish yet'),
      note: C.graded ? 'Tinted by grade · tap a pick for that team’s draft' : 'Supplemental drafts aren’t graded',
      legend: C.graded ? 'Grades firm up as seasons are played. ' : '' }));
  }
  const rounds = [...new Set(C.picks.map(p => p.round))].sort((x, y) => x - y);
  out.push(section(`<h2>Round by round</h2>${rounds.map(rd => { const ps = C.picks.filter(p => p.round === rd).sort((x, y) => x.pick_no - y.pick_no);
    return `<details class="calc round"${rd === 1 ? ' open' : ''}><summary>Round ${rd}</summary><div class="calc-body" style="padding-top:4px"><div class="scroll"><table class="table"><thead><tr><th>Pick</th><th style="text-align:left">Player</th><th style="text-align:left">Team</th>${yearHeads(C)}<th>Total</th>${C.graded ? '<th>Expected</th><th>vs. slot</th><th>Grade</th>' : ''}<th>Hit</th></tr></thead><tbody>
      ${ps.map(p => { const g = C.graded ? gradeOf(p.z) : null;
        return `<tr><td class="rk" style="width:auto">${pickLabel(C, p)}</td><td class="t">${player(p.player_id)} <span class="note">${esc(p.pos || '')}</span>${tradedTag(p)}</td><td class="t" style="font-weight:400"><a href="${mlink(p.owner)}" style="text-decoration:none">${name(p.owner)}</a></td>
          ${yearCells(C, p)}<td>${f1(p.total)}</td>${C.graded ? `<td style="color:#C9D3D2">${f1(p.expected)}</td><td class="${sign(p.value)}">${signed(p.value, 0)}</td><td><span class="grade sm" style="background:${GRADE_COLORS[g]}">${g}</span></td>` : ''}<td>${hitMark(p)}</td></tr>`; }).join('')}</tbody></table></div></div></details>`; }).join('')}
    <span class="note">${C.graded ? 'Expected = the Total that pick slot usually reaches after the same number of seasons. ' : ''}Y1, Y2… = points above replacement in each season since ${C.season}${C.S.isCurrent || Number(C.season) + C.years - 1 === Number(M.seasons[0].season) && M.seasons[0].isCurrent ? ' (the latest season is still in progress)' : ''}.</span>`));

  // Career rookie drafting across every rookie draft.
  const rookie = C0.filter(x => x.kind === 'rookie' && x.teams_);
  if (rookie.length) {
    const agg = {};
    rookie.forEach(x => x.picks.forEach(p => { const a2 = agg[p.owner] = agg[p.owner] || { id: p.owner, picks: 0, hits: 0, multi: 0, elite: 0, value: 0, best: null };
      a2.picks++; if (p.hit) a2.hits++; if (isMulti(p)) a2.multi++; if (p.elite) a2.elite++; a2.value += p.value; if (!a2.best || p.value > a2.best.p.value) a2.best = { p, x }; }));
    const rows = Object.values(agg).map(x => ({ name: name(x.id), href: mlink(x.id), x, v: { scout: M.scout && M.scout[x.id] ? M.scout[x.id].score : null, picks: x.picks, hits: x.hits, multi: x.multi, elite: x.elite, rate: x.picks ? x.hits / x.picks : 0, value: x.value, tie: x.value } }));
    const cols = [
      { key: 'name', label: 'Manager', left: true, cell: r => `<td class="t"><a href="${r.href}" style="text-decoration:none">${r.name}</a></td>` },
      { key: 'picks', label: 'Picks', sortable: true, cell: r => cellNum(String(r.v.picks), '#C9D3D2') },
      { key: 'hits', label: 'Hits', sortable: true, cell: r => cellNum(String(r.v.hits)) },
      { key: 'rate', label: 'Hit %', sortable: true, cell: r => cellNum(Math.round(r.v.rate * 100) + '%') },
      { key: 'multi', label: 'Multi', sortable: true, cell: r => cellNum(String(r.v.multi)) },
      { key: 'elite', label: 'Elite', sortable: true, cell: r => cellNum(String(r.v.elite), '#E8B04B') },
      { key: 'value', label: 'Value', sortable: true, cell: r => `<td class="${sign(r.v.value)}">${signed(r.v.value, 0)}</td>` },
      { key: 'scout', label: 'Scout', sortable: true, cell: r => cellNum(r.v.scout != null ? String(Math.round(r.v.scout)) : '—', '#E8B04B') },
      { key: 'best', label: 'Best pick', left: true, cell: r => `<td class="t" style="font-weight:400;white-space:nowrap">${r.x.best ? player(r.x.best.p.player_id) + ' <span class="note">' + r.x.best.x.season + ' ' + pickLabel(r.x.best.x, r.x.best.p) + '</span>' : '—'}</td>` }
    ];
    out.push(section(`<div class="head"><h2>Career rookie drafting</h2><span class="note">All ${rookie.length} rookie draft${rookie.length === 1 ? '' : 's'} · tap a column to sort</span></div>${sortTable(cols, rows, { key: 'value' })}
      <span class="note">Value adds up each pick's value vs. slot across rookie drafts. Startup and supplemental drafts aren't included.</span>`));
  }
  return out.join('');
}

function openDynTeam(key) {
  const i = key.lastIndexOf(':'); const ck = key.slice(0, i); const rid = Number(key.slice(i + 1));
  const C = (M.dynDrafts || []).find(x => dynKey(x) === ck);
  if (!C || !C.teams_) return;
  const t = C.teams_.find(x => x.r === rid); if (!t) return;
  const g = gradeOf(t.z); const rank = C.teams_.indexOf(t) + 1;
  let dlg = document.getElementById('dyn-modal');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'dyn-modal'; dlg.className = 'modal wide'; dlg.setAttribute('aria-labelledby', 'dyn-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="dyn-title" style="font-size:18px">${name(t.owner)} · ${C.season} ${KIND_LABEL[C.kind].toLowerCase()}</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="line2" style="align-items:center;justify-content:flex-start;gap:12px"><span class="grade" style="background:${GRADE_COLORS[g]}">${g}</span>
      <span class="stack"><span style="font-size:14px">${ordinal(rank)} of ${C.teams_.length} · <span class="num ${sign(t.value)}">${signed(t.value, 0)}</span> vs. slot · ${t.hits} of ${t.picks.length} hit</span>
      <span class="sub">${confidence(C)} · kept value ${f1(t.picks.reduce((s2, p) => s2 + p.keptValue, 0))} (${ordinal(C.teams_.slice().sort((x, y) => y.picks.reduce((s2, p) => s2 + p.keptValue, 0) - x.picks.reduce((s2, p) => s2 + p.keptValue, 0)).indexOf(t) + 1)} of ${C.teams_.length})</span></span></div>
    <div class="scroll"><table class="table"><thead><tr><th>Pick</th><th style="text-align:left">Player</th>${yearHeads(C)}<th>Total</th><th>Best finish</th><th>For ${name(t.owner)}</th><th>Kept value</th><th>Expected</th><th>vs. slot</th><th>Grade</th><th>Hit</th></tr></thead><tbody>
    ${t.picks.slice().sort((x, y) => x.pick_no - y.pick_no).map(p => { const pg = gradeOf(p.z);
      return `<tr><td class="rk" style="width:auto">${pickLabel(C, p)}</td><td class="t">${player(p.player_id)} <span class="note">${esc(p.pos || '')}</span>${tradedTag(p)}</td>${yearCells(C, p)}
        <td>${f1(p.total)}</td><td style="color:#C9D3D2">${p.bestFinish ? esc(p.pos || '') + p.bestFinish : '—'}</td><td style="color:#C9D3D2">${f1(p.mgrPts)}</td>
        <td title="${p.traded ? f1(p.traded.beforeValue) + ' before the trade + ' + f1(p.traded.returnValue) + ' from the trade' : 'Never traded away: his Total'}">${f1(p.keptValue)}${p.traded ? '<span class="note"> incl. trade</span>' : ''}</td>
        <td style="color:#C9D3D2">${f1(p.expected)}</td><td class="${sign(p.value)}">${signed(p.value, 0)}</td><td><span class="grade sm" style="background:${GRADE_COLORS[pg]}">${pg}</span></td><td>${hitMark(p)}</td></tr>`; }).join('')}</tbody></table></div>
    <p class="note" style="margin:0">Y1, Y2… = points above replacement each season since the draft. For ${name(t.owner)} = starter points he scored for this team. Kept value = what this team got out of the pick, on the same scale as Total: his Total if they kept him; if they traded him, his value before the trade plus this team's share of what came back, valued the way that trade is graded (four seasons; his share follows his part of what they sent). Expected = the Total that pick slot usually reaches after the same number of seasons; vs. slot = Total minus expected (misses count more early). The grade judges the pick itself; kept value shows what the team actually got out of it. Best finish = his best positional rank in any season.</p>
    <a class="btn" href="${mlink(t.owner)}" data-close>Open ${name(t.owner)}'s profile →</a>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-dyn-team]');
  if (b) { e.preventDefault(); openDynTeam(b.dataset.dynTeam); }
});

function openDynInfo() {
  let dlg = document.getElementById('dyninfo-modal');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'dyninfo-modal'; dlg.className = 'modal'; dlg.setAttribute('aria-labelledby', 'dyninfo-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  const R = (M.seasons[0] && M.seasons[0].replacement) || {};
  const lines = Object.entries(R).map(([p, x]) => p + x.rank).join(', ');
  dlg.innerHTML = `<div class="modal-card info-card">
    <div class="line2" style="align-items:center"><h2 id="dyninfo-title" style="font-size:18px">How dynasty draft grades work</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <h3>Three kinds of draft</h3>
    <p><b>Rookie draft</b>: at least 80% of the picks were NFL rookies. Graded, and counts toward each manager's rookie record.<br>
    <b>Startup draft</b>: the big all-player draft that starts the league (12+ rounds). Graded on its own.<br>
    <b>Supplemental draft</b>: a short draft of veterans and leftovers to fill out rosters. Shown for reference, not graded.</p>
    <h3>1. Value each season</h3>
    <p>For every season since the draft, a player earns his fantasy points minus what a <b>replacement-level starter</b> at his position scored that season: the first player past the league's starting spots (now ${esc(lines || 'QB, RB, WR and TE cutoffs')}). A season never counts below 0, since a stashed or injured player doesn't cost you points.</p>
    <p><b>Elite seasons count extra.</b> That season's value is multiplied by where he finished at his position: <b>×2</b> for a top-3 finish, <b>×1.6</b> for top 6, <b>×1.3</b> for top 12, ×1 below that (12-team league; the cutoffs scale with league size). Positions where only about one player per team starts, like TE or QB in a 1-QB league, use top 2 / 4 / 8 instead. These are the Y1, Y2, Y3… columns; ★ marks an elite season.</p>
    <p><b>Longevity counts, with diminishing returns.</b> Total ranks his seasons best to worst and counts them at 100%, 90%, 80%, 70%, then 60% for every season after. Two WR3 seasons beat six WR20 seasons, but a player with elite seasons <i>and</i> a long career beats both.</p>
    <h3>2. What the slot usually gives</h3>
    <p>Each pick is compared with what picks near the same spot produced <b>after the same number of seasons</b> in this league's earlier drafts of the same kind and size (year 2 vs. year 2, and so on). Nearby picks count more, fading out a few slots away. Until there are at least two older drafts to compare with, a pick is compared with the picks around it in its own draft. If the latest season is still being played, older drafts only get that share of the season.</p>
    <p><b>Guard rails for small samples.</b> The league's own history is blended with a standard curve where value falls off smoothly by pick (for a startup, a historical curve instead: what each startup pick was worth after the same number of seasons, from real NFL players in a 12-team superflex PPR league, scaled to the league's size), and the history counts more as it builds up (2 older drafts = 40%, 4 = 57%, 8 = 73%; within a single draft, half and half). Then the bar is smoothed so an earlier pick never has a lower bar than a later one, so a run of busts at 1.01 can't make 1.01 easier to beat than 1.02.</p>
    <h3>3. vs. slot and grades</h3>
    <p><b>vs. slot</b> = Total minus what the slot usually gives. Misses count more early (1.5× in round 1, sliding down to 0.4× in the last round); hits count in full. Each pick's grade compares it with every pick in that draft, and each team's grade compares its total with the other teams: A is a standout, C about average, F far below.</p>
    <h3>4. Hits and multi-hits</h3>
    <p>A <b>hit</b> is a season where the player finished inside the starting line at his position (a starter-level season). The current season counts once 6 weeks are played. A <b>multi-hit</b> is ${MULTI} or more starter-level seasons: a player who stuck, not a one-year wonder. <b>Elite</b> ★ = at least one top-tier season (top 6 at his position in a 12-team league, top 4 at TE or 1-QB).</p>
    <h3>5. How sure is the grade?</h3>
    <p><b>Early</b> (year 1), <b>Settling</b> (year 2), <b>Final</b> (year 3 on). Grades keep moving as players develop, so a slow-starting rookie can climb from a D to an A.</p>
    <h3>Scout grade and Scout of the Year</h3>
    <p>The <b>Scout grade</b> (0–100) rates each manager's rookie drafting: value per pick vs. slot 60%, hit rate 25%, elite rate 15%, each scaled so 50 is the league average. Picks count 40% in year 1, 70% in year 2 and fully after that, and managers with few picks are pulled toward 50. It keeps updating as classes develop. It's separate from the Manager Score, where it’s the draft part (20%) in dynasty.</p>
    <p><b>Scout of the Year</b> (replaces Steal of the Draft in dynasty) goes to the manager whose rookie picks in their first three seasons produced the most that season: points above replacement, elite seasons multiplied. It only uses that season's results, so once a season ends its winner never changes.</p>
    <h3>Traded players</h3>
    <p>A pick's grade follows the <b>player</b>, wherever he ends up: if you trade a rookie and he breaks out elsewhere, your pick still grades well, because you picked the right player. Selling him early shows up in that <b>trade's</b> grade instead, so it isn't counted twice. A <b>Traded</b> tag marks those players (tap it for the trade), and <b>Kept value</b> in a team's pop-up shows what the drafter actually got, on the same scale: his value while they had him plus their share of what came back, valued the way the trade is graded.</p>
    <h3>Other numbers</h3>
    <p><b>For [manager]</b> in a team's pop-up = starter points that player scored for the team that drafted him. <b>Best finish</b> = his best positional rank in any season. <b>Career rookie drafting</b> adds up every rookie draft (not startup or supplemental drafts).</p>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => { if (e.target.closest('[data-dyn-info]')) { e.preventDefault(); openDynInfo(); } });

function scoutCalc(id) {
  const x = M.scout && M.scout[id]; if (!x) return '';
  const row = (label, w, mine, avg, scaled, fmt) => `<tr><td class="t" style="font-weight:500">${label}</td><td>${fmt(mine)}</td><td style="color:#8A9C9F">${fmt(avg)}</td><td>${f1(scaled)}</td><td style="color:#8A9C9F">${w}%</td><td>${f1(scaled * w / 100)}</td></tr>`;
  const pc = v => Math.round(v * 100) + '%';
  return `<details class="calc"><summary>Show the Scout grade calculation</summary><div class="calc-body">
    <div class="scroll"><table class="table"><thead><tr><th>Part</th><th>${name(id)}</th><th>League avg</th><th>Scaled</th><th>Weight</th><th>Adds</th></tr></thead><tbody>
    ${row('Value per pick', 60, x.valPer, x.avg_valPer, x.s_valPer, v => signed(v, 0))}${row('Hit rate', 25, x.hitRate, x.avg_hitRate, x.s_hitRate, pc)}${row('Elite rate', 15, x.eliteRate, x.avg_eliteRate, x.s_eliteRate, pc)}
    <tr><td class="t" style="font-weight:600">Before sample-size pull</td><td></td><td></td><td></td><td></td><td style="font-weight:600">${f1(x.raw)}</td></tr></tbody></table></div>
    <ol class="steps"><li><b>Parts.</b> Value per pick = average vs. slot across his rookie picks; hit rate = share of picks with a starter-level season; elite rate = share with an elite season. Each is scaled so the league average is 50 and one standard deviation is 20 (0–100).</li>
    <li><b>Young picks count less.</b> A pick counts 40% in its first season, 70% in its second and fully from year 3, so his ${x.picks} picks weigh ${f1(x.W)}.</li>
    <li><b>Sample size.</b> With few picks the grade is pulled toward 50: 50 + (${f1(x.raw)} − 50) × ${f1(x.W)} ÷ (${f1(x.W)} + 4) = <b>${f1(x.score)}</b>.</li></ol></div></details>`;
}

function managerRookieDrafts(id) {
  const rookie = (M.dynDrafts || []).filter(x => x.kind === 'rookie' && x.teams_);
  const mine = [].concat.apply([], rookie.map(x => x.picks.filter(p => p.owner === id).map(p => ({ x, p }))));
  if (!mine.length) return '';
  const hits = mine.filter(m => m.p.hit).length;
  const value = mine.reduce((t, m) => t + m.p.value, 0);
  const best = mine.slice().sort((a2, b2) => b2.p.value - a2.p.value)[0];
  return `<div class="head"><h2>Rookie drafts</h2><span class="note">${rookie.length} rookie draft${rookie.length === 1 ? '' : 's'}</span></div>
    <div class="cards">${(M.scout && M.scout[id]) ? `<div class="card"><span class="k gold-t">Scout grade</span><span class="v">${Math.round(M.scout[id].score)}</span><span class="note">${ordinal(Object.values(M.scout).sort((x, y) => y.score - x.score).findIndex(x => x.id === id) + 1)} of ${Object.keys(M.scout).length} · 0–100, 50 is average</span></div>` : ''}<div class="card"><span class="k">Hit rate</span><span class="v">${Math.round(hits / mine.length * 100)}%</span><span class="note">${hits} of ${mine.length} picks · ${mine.filter(m => isMulti(m.p)).length} multi-hit · ${mine.filter(m => m.p.elite).length} elite</span></div>
      <div class="card"><span class="k">Value vs. slot</span><span class="v ${sign(value)}">${signed(value, 0)}</span><span class="note">Best: ${player(best.p.player_id)} (${best.x.season} ${pickLabel(best.x, best.p)})</span></div></div>
    <details class="calc"><summary>Drafts <span class="note" style="font-weight:400;margin-left:8px;margin-right:auto">${[...new Set(mine.map(m => m.x.season))].length} rookie draft${[...new Set(mine.map(m => m.x.season))].length === 1 ? '' : 's'} · ${mine.length} picks</span></summary><div class="calc-body" style="gap:8px">
    ${[...new Set(mine.map(m => m.x.season))].sort((y1, y2) => Number(y2) - Number(y1)).map(yr => { const ys = mine.filter(m => m.x.season === yr).sort((a2, b2) => a2.p.pick_no - b2.p.pick_no);
      const yv = ys.reduce((t, m) => t + m.p.value, 0); const yh = ys.filter(m => m.p.hit).length;
      return `<details class="calc"><summary><span>${yr} rookie draft <span class="note" style="font-weight:400">· ${ys.length} pick${ys.length === 1 ? '' : 's'} · ${yh} hit</span></span><span class="num ${sign(yv)}" style="font-size:13px;margin-left:auto;margin-right:12px">${signed(yv, 0)}</span></summary>
        <div class="calc-body" style="padding-top:4px"><div class="rows">${ys.map(({ x, p }) => `<button type="button" class="row rowbtn" data-dyn-team="${dynKey(x)}:${p.roster_id}" style="grid-template-columns:52px minmax(0,1fr) auto;padding:11px 0">
      <span class="year">${x.season}</span><span class="stack"><span style="font-size:14px;font-weight:500">${player(p.player_id)} <span class="note">${esc(p.pos || '')}</span>${p.hit ? ' ' + hitMark(p) : ''}${p.traded ? ' <span class="tag-trade static">Traded</span>' : ''}</span><span class="sub">Pick ${pickLabel(x, p)} · ${f1(p.total)} pts above replacement since</span></span>
      <span class="num ${sign(p.value)}" style="font-size:14px">${signed(p.value, 0)}</span></button>`).join('')}</div></div></details>`; }).join('')}
    </div></details>
    ${scoutCalc(id)}
    <span class="note">✓ = starter-level finish in a season (×3 = three of them; 3+ is a multi-hit). ★ = an elite, top-tier season. Value compares each pick with what that slot usually produces after the same number of seasons.</span>`;
}

// ---------- Draft history ----------
const GRADE_COLORS = { A: '#5FC79B', B: '#9FD8B8', C: '#C9D3D2', D: '#F2B59E', F: '#F0907A' };
function gradeOf(z) { return z >= 1 ? 'A' : z >= 0.33 ? 'B' : z >= -0.33 ? 'C' : z >= -1 ? 'D' : 'F'; }

// "Best pick" labels skip kickers and defenses (they still count toward every grade).
const notKDef = p => p.pos !== 'K' && p.pos !== 'DEF';

// Team draft grades: total value of each team's picks, scored against the other teams (A–F).
function draftTeamGrades(S) {
  const teams = S.rids.map(r => {
    const picks = S.picks.filter(p => p.roster_id === r);
    const total = picks.reduce((t, p) => t + p.value, 0);
    const best = picks.filter(notKDef).sort((a, b) => b.value - a.value)[0];
    return { r, picks, total, best };
  });
  const xs = teams.map(t => t.total); const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sdv = Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / Math.max(1, xs.length - 1)) || 1;
  teams.forEach(t => { t.grade = gradeOf((t.total - m) / sdv); });
  return teams.sort((a, b) => b.total - a.total);
}
function teamGradesSection(S, teams, title) {
  const nm = r => name(S.ownerOf[r]);
  return `<div class="head"><h2>${title || 'Team grades'}</h2><span class="note">Positional value vs. what each pick number usually produces${S.isCurrent ? ', so far' : ''}</span></div>
    <div class="rows">${teams.map(t => `<button type="button" class="row rowbtn" data-draft-team="${S.season}:${t.r}" style="grid-template-columns:40px minmax(0,1fr) auto">
      <span class="grade" style="background:${GRADE_COLORS[t.grade]}">${t.grade}</span>
      <span class="stack"><span class="name" style="font-size:15px">${nm(t.r)}</span><span class="sub">${t.best ? 'Best pick: ' + player(t.best.player_id) + ' (R' + t.best.round + ')' : 'No picks'}</span></span>
      <span class="num ${sign(t.total)}" style="font-size:15px">${signed(t.total, 0)}</span></button>`).join('')}</div>
    <span class="note">Tap a team to see its whole draft with a grade for every pick.</span>
    <span class="note">Each pick is worth its points above a replacement-level starter at its position (${Object.entries(S.replacement).map(([p, x]) => p + x.rank).join(', ')}), compared with what that pick number usually produces across this league's drafts. A late QB who scores a lot but barely beats the replacement QB isn't rated above a late RB who became a starter. Misses count more in early rounds (1.5× in round 1) and less in late ones (0.4× in the last); hits count in full. Grades compare each team's total with the rest of the league: A is a standout draft, C is about average, F is far below.</span>`;
}

function viewDrafts(seasonSel) {
  const withPicks = M.seasons.filter(S => S.picks.length);
  if (!withPicks.length) return section('<h1>No drafts on record.</h1>', 'hero');
  const S = withPicks.find(x => x.season === seasonSel) || withPicks[0];
  const nm = r => name(S.ownerOf[r]);
  const n = S.rids.length;
  const later = M.seasons.filter(x => Number(x.season) > Number(S.season));
  const dynasty = LG.format === 'dynasty' && later.length;
  const sincePts = pid => later.reduce((t, x) => t + (x.playerPts[pid] || 0), 0);
  const showGrades = LG.format !== 'dynasty';

  const teams = draftTeamGrades(S);

  const out = [];
  out.push(section(`<div class="eyebrow">Draft history${S.isCurrent ? ' · season in progress' : ''}</div>
    <h1>${S.season} draft. <span class="soft">${showGrades ? nm(teams[0].r) + ' drafted best, ' + nm(teams[teams.length - 1].r) + ' worst.' : 'Every pick, round by round.'}</span></h1>
    <nav class="chips" aria-label="Choose a draft">${withPicks.map(x => `<a class="pill${x === S ? ' on' : ''}" href="${PX}drafts@${x.season}">${x.season}</a>`).join('')}</nav>`, 'hero'));

  if (showGrades) out.push(section(teamGradesSection(S, teams)));

  if (!showGrades) out.push(section(`<h2>Team drafts</h2><div class="chips">${teams.slice().sort((a, b) => M.nameOf(S.ownerOf[a.r]).localeCompare(M.nameOf(S.ownerOf[b.r]))).map(t =>
    `<button type="button" class="chip ex" data-draft-team="${S.season}:${t.r}">${nm(t.r)}</button>`).join('')}</div><span class="note">Tap a team to see its whole draft.</span>`));

  {
    const all = S.picks.map(p => p.value); const mu = mean0(all);
    const sdv = Math.sqrt(all.reduce((a, b) => a + (b - mu) * (b - mu), 0) / Math.max(1, all.length - 1)) || 1;
    const dr = (S.drafts || []).find(d => (d.picks || []).some(q => S.picks[0] && q.player_id === S.picks[0].player_id && q.pick_no === S.picks[0].pick_no));
    out.push(draftBoard({ title: S.season + ' draft board', picks: S.picks, n, dr, team: r => nm(r),
      grade: p => (showGrades ? gradeOf((p.value - mu) / sdv) : null),
      attrs: p => ` data-draft-team="${S.season}:${p.roster_id}"`,
      under: p => (S.posRank[p.player_id] ? 'Finished ' + esc(p.pos) + S.posRank[p.player_id] + (S.isCurrent ? ' so far' : '') : 'Didn\u2019t finish ranked') }));
  }
  const rounds = [...new Set(S.picks.map(p => p.round))].sort((a, b) => a - b);
  out.push(section(`<h2>Round by round</h2>${rounds.map(rd => {
    const picks = S.picks.filter(p => p.round === rd).sort((a, b) => a.pick_no - b.pick_no);
    const best = picks.filter(notKDef).sort((a, b) => b.value - a.value)[0];
    const worst = rd < 10 ? picks.slice().sort((a, b) => a.value - b.value)[0] : null;
    return `<details class="calc round"${rd <= 2 ? ' open' : ''}><summary>Round ${rd}<span class="note" style="font-weight:400;margin-left:auto;margin-right:12px">Best: ${best ? player(best.player_id) : "—"}</span></summary><div class="calc-body" style="padding-top:4px">
      <div class="scroll"><table class="table"><thead><tr><th>Pick</th><th style="text-align:left">Player</th><th>Pts</th><th>Drafted</th><th>Finish</th><th>Above repl.</th>${dynasty ? '<th>Since</th>' : ''}<th>Expected</th><th>vs. slot</th></tr></thead><tbody>
      ${picks.map(p => `<tr><td class="rk" style="width:auto">${p.round}.${String(((p.pick_no - 1) % n) + 1).padStart(2, '0')}</td>
        <td class="t"><span style="display:flex;flex-direction:column;gap:2px"><span>${player(p.player_id)} <span class="note">${esc(p.pos)}</span>${p === best ? ' <span class="tag up">Best</span>' : p === worst ? ' <span class="tag down">Worst</span>' : ''}</span>
        <button type="button" class="linkbtn note" data-draft-team="${S.season}:${p.roster_id}">${nm(p.roster_id)}</button></span></td>
        <td>${f1(p.pts)}</td><td style="color:#C9D3D2">${esc(p.pos)}${p.posDrafted}</td><td style="color:#C9D3D2">${S.posRank[p.player_id] ? esc(p.pos) + S.posRank[p.player_id] : '—'}${finishMove(p, S)}</td><td>${signed(p.vor, 0)}</td>${dynasty ? `<td style="color:#C9D3D2">${f1(sincePts(p.player_id))}</td>` : ''}
        <td style="color:#C9D3D2">${signed(p.expected, 0)}</td><td class="${sign(p.value)}">${signed(p.value, 0)}</td></tr>`).join('')}</tbody></table></div></div></details>`;
  }).join('')}
    <span class="note">Pts = regular-season points that year. Drafted = when his position came off the board (WR1 = first WR taken). Finish = rank at his position among rostered players, with ▲/▼ vs. where he was drafted. Above repl. = points above the replacement-level starter at his position. Expected = the above-repl. that pick was expected to give: ${slotExp()}. vs. slot = above repl. minus expected; misses count 1.5× in round 1 sliding to 0.4× in the last round. Worst tags only go to rounds 1–9.${dynasty ? ' Since = regular-season points in every season after this draft, for any team.' : ''}</span>`));
  return out.join('');
}

// How a draft pick's expected value is set, for the notes under draft tables (hindsight blend is redraft only).
function slotExp() {
  const hw = LG.format === 'dynasty' ? 0 : (CONFIG.draftHindsight || 0);
  const hist = "what that pick number usually produces across this league's drafts";
  if (!hw) return hist;
  return 'what that pick was expected to produce: ' + Math.round((1 - hw) * 100) + '% ' + hist.replace('what that pick number usually produces', 'what the pick number usually gives') +
    ', ' + Math.round(hw * 100) + '% the value of the Nth-best player that season for pick N (so a 1st overall pick that finishes 10th falls short)';
}

// Finish vs. draft position: ▲ beat it, ▼ fell short (e.g. drafted WR1, finished WR3 = ▼2).
function finishMove(p, S) {
  const f = S.posRank[p.player_id];
  if (!f || !p.posDrafted || f === p.posDrafted) return '';
  return f < p.posDrafted ? ` <span class="up">▲${p.posDrafted - f}</span>` : ` <span class="down">▼${f - p.posDrafted}</span>`;
}

// ---------- team draft pop-up ----------
// Each pick's grade compares its value vs. slot with every other pick in that draft (A = top, C = about average).
function openDraftTeam(season, rid) {
  const S = seasonOf(season);
  if (!S) return;
  const n = S.rids.length;
  const showGrades = LG.format !== 'dynasty';
  const later = M.seasons.filter(x => Number(x.season) > Number(S.season));
  const sincePts = pid => later.reduce((t, x) => t + (x.playerPts[pid] || 0), 0);
  const all = S.picks.map(p => p.value);
  const m = all.reduce((a, b) => a + b, 0) / all.length;
  const sdv = Math.sqrt(all.reduce((a, b) => a + (b - m) * (b - m), 0) / Math.max(1, all.length - 1)) || 1;
  const picks = S.picks.filter(p => p.roster_id === rid).sort((a, b) => a.pick_no - b.pick_no);
  const total = picks.reduce((t, p) => t + p.value, 0);
  const teamTotals = S.rids.map(r => S.picks.filter(p => p.roster_id === r).reduce((t, p) => t + p.value, 0));
  const tm = teamTotals.reduce((a, b) => a + b, 0) / teamTotals.length;
  const tsd = Math.sqrt(teamTotals.reduce((a, b) => a + (b - tm) * (b - tm), 0) / Math.max(1, teamTotals.length - 1)) || 1;
  const teamGrade = gradeOf((total - tm) / tsd);
  const rank = teamTotals.slice().sort((a, b) => b - a).indexOf(total) + 1;
  const best = picks.filter(notKDef).sort((a, b) => b.value - a.value)[0];
  const worst = picks.filter(p => p.round < 10).sort((a, b) => a.value - b.value)[0];
  const id = S.ownerOf[rid];
  let dlg = document.getElementById('draft-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'draft-modal';
    dlg.className = 'modal wide';
    dlg.setAttribute('aria-labelledby', 'draft-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  const showSince = LG.format === 'dynasty' && later.length;
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="draft-title" style="font-size:18px">${name(id)} · ${S.season} draft</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="line2" style="align-items:center;justify-content:flex-start;gap:12px">
      ${showGrades ? `<span class="grade" style="background:${GRADE_COLORS[teamGrade]}">${teamGrade}</span>` : ''}
      <span class="stack"><span style="font-size:14px">${showGrades ? ordinal(rank) + ' of ' + n + ' teams · ' : ''}<span class="${sign(total)} num">${signed(total, 0)}</span> vs. slot${S.isCurrent ? ' so far' : ''}</span>
      <span class="sub">Best: ${best ? player(best.player_id) + ' (R' + best.round + ')' : '—'} · Worst (R1–9): ${worst ? player(worst.player_id) + ' (R' + worst.round + ')' : '—'}</span></span></div>
    <div class="scroll"><table class="table"><thead><tr><th>Pick</th><th style="text-align:left">Player</th><th>Pts</th><th>Drafted</th><th>Finish</th><th>Above repl.</th>${showSince ? '<th>Since</th>' : ''}<th>Expected</th><th>vs. slot</th>${showGrades ? '<th>Grade</th>' : ''}</tr></thead><tbody>
    ${picks.map(p => { const g = gradeOf((p.value - m) / sdv);
      return `<tr><td class="rk" style="width:auto">${p.round}.${String(((p.pick_no - 1) % n) + 1).padStart(2, '0')}</td>
        <td class="t">${player(p.player_id)} <span class="note">${esc(p.pos)}</span></td>
        <td>${f1(p.pts)}</td><td style="color:#C9D3D2">${esc(p.pos)}${p.posDrafted}</td><td style="color:#C9D3D2">${S.posRank[p.player_id] ? esc(p.pos) + S.posRank[p.player_id] : '—'}${finishMove(p, S)}</td><td>${signed(p.vor, 0)}</td>
        ${showSince ? `<td style="color:#C9D3D2">${f1(sincePts(p.player_id))}</td>` : ''}<td style="color:#C9D3D2">${signed(p.expected, 0)}</td><td class="${sign(p.value)}">${signed(p.value, 0)}</td>
        ${showGrades ? `<td><span class="grade sm" style="background:${GRADE_COLORS[g]}">${g}</span></td>` : ''}</tr>`; }).join('')}</tbody></table></div>
    <p class="note" style="margin:0">${showGrades ? 'Each pick is graded against every pick in the ' + S.season + ' draft: A is a standout pick for its slot, C is about what that slot usually gives, F is far below. ' : ''}Expected = the above-repl. that pick was expected to give: ${slotExp()}. vs. slot = points above a replacement-level starter at his position, minus expected. Misses count more early (1.5× in round 1) and less late (0.4× in the last round); hits count in full. Drafted = when his position came off the board; Finish = where he ended up.</p>
    <a class="btn" href="${mlink(id)}@${S.season}" data-close>Open ${name(id)}'s ${S.season} profile →</a>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-draft-team]');
  if (!b) return;
  const link = e.target.closest('a');
  if (link && b.contains(link)) return;
  e.preventDefault();
  const [season, rid] = b.dataset.draftTeam.split(':');
  openDraftTeam(season, Number(rid));
});

// ---------- Awards history ----------
// What each award means, shown at the top of its dropdown on the Awards page.
function awardDesc(key) {
  const dyn = LG.format === 'dynasty';
  return ({
    champion: 'Won the championship game.',
    runnerUp: 'Made the championship game and lost it.',
    regSeason: 'Best regular-season record (points for breaks ties), which also means the No. 1 playoff seed.',
    bestMgr: 'Highest Manager Score that season: results, start/sit, waivers and trades' + (dyn ? '' : ', plus the draft') + ', each compared with the rest of the league.',
    worstMgr: 'Lowest Manager Score that season.',
    waiver: 'Most points above replacement from waiver and free-agent pickups, counting every week they started for the team.',
    trade: dyn ? 'The trade made that season that won by the most: value got minus value given over four seasons (players by points above replacement with elite seasons multiplied and later seasons counting less; rookie picks at their slot\u2019s fixed value).'
      : 'The trade won by the most that season: value got minus value given for the rest of the season, where each player counts his points above a replacement-level starter at his position (never below 0) and each draft pick counts what a pick in its slot is expected to give.',
    fleeced: 'The trade lost by the most that season, the other end of a lopsided deal: value given up minus value got, measured the same way as Trade of the Year.',
    steal: 'The draft pick that beat his draft slot by the most (kickers and defenses don\'t count).',
    scout: 'Most points above replacement that season from the manager\'s own rookie-draft picks still in their first three seasons, with elite seasons counting extra. Once a season ends, its winner never changes.',
    bust: 'The round 1–3 pick that fell furthest short of his draft slot.',
    highScore: 'Highest single-week score of the season.',
    luckiest: 'Most wins above expected: won more games than his weekly scores deserved.',
    unluckiest: 'Most wins below expected: lost more games than his weekly scores deserved.',
    blunder: 'Most points left on the bench in a single week compared with the best possible lineup.',
    sacko: dyn ? 'Worst regular-season record (points for breaks ties).' : 'Lost the toilet bowl, the consolation bracket for the teams that missed the playoffs. Before toilet bowls, the worst record.'
  })[key] || '';
}

// Career totals behind the All-Time career cards: waiver points above replacement, trade +/- and draft value vs. slot,
// every season including the current one so far, so they match the totals on each manager's profile.
function allTimeTotals() {
  const t = {};
  M.seasons.forEach(S => S.rids.forEach(r => {
    const id = S.ownerOf[r];
    const x = t[id] = t[id] || { id, waiver: 0, adds: 0, trade: 0, trades: 0, draft: 0, drafts: 0, picks: 0 };
    x.waiver += S.waivers[r].pts; x.adds += S.waivers[r].adds;
    x.trade += S.tradeNet[r].net; x.trades += S.tradeNet[r].count;
    if (LG.format === 'dynasty') return; // dynasty draft value comes from the dynasty draft grades below
    const mine = S.picks.filter(p => p.roster_id === r);
    if (mine.length) { x.draft += S.draftValue[r] || 0; x.drafts++; x.picks += mine.length; }
  }));
  // Dynasty: value vs. slot from every graded draft (rookie drafts and the startup) held in a finished season.
  if (LG.format === 'dynasty' && M.dynDrafts) {
    M.dynDrafts.filter(C => C.graded).forEach(C => {
      const seen = new Set();
      C.picks.forEach(p => {
        const x = t[p.owner] = t[p.owner] || { id: p.owner, waiver: 0, adds: 0, trade: 0, trades: 0, draft: 0, drafts: 0, picks: 0 };
        x.draft += p.value; x.picks++;
        if (!seen.has(p.owner)) { seen.add(p.owner); x.drafts++; }
      });
    });
  }
  const list = Object.values(t);
  const pick = (k, dir, ok) => list.filter(ok || (() => true)).sort((a, b) => dir * (b[k] - a[k]))[0] || null;
  const hasTrades = x => x.trades > 0; const hasDrafts = x => x.drafts > 0;
  return {
    list,
    waiverBest: pick('waiver', 1), waiverWorst: pick('waiver', -1),
    tradeBest: pick('trade', 1, hasTrades), tradeWorst: pick('trade', -1, hasTrades),
    draftBest: pick('draft', 1, hasDrafts), draftWorst: pick('draft', -1, hasDrafts)
  };
}

const AWARD_ORDER = ['champion', 'runnerUp', 'regSeason', 'bestMgr', 'waiver', 'trade', 'steal', 'scout', 'highScore', 'luckiest', 'worstMgr', 'bust', 'fleeced', 'unluckiest', 'blunder', 'sacko'];
function viewAwards() {
  const bySeason = M.seasons.map(S => ({ S, list: seasonAwards(S) }));
  const out = [];
  out.push(section(`<div class="eyebrow">${TROPHY(GOLD, 13)} Awards history</div>
    <h1>Every award, every year. <span class="soft">Who keeps winning, and who keeps losing.</span></h1>`, 'hero'));

  // Award cabinet: count per manager (finished seasons only).
  const cab = {};
  bySeason.filter(x => !x.S.isCurrent || x.S.champion != null).forEach(({ S, list }) => list.forEach(a => {
    const id = S.ownerOf[a.rid];
    const c = cab[id] = cab[id] || { id, major: 0, good: 0, bad: 0, items: {} };
    if (a.major) c.major++; else if (a.good) c.good++; else c.bad++;
    const it = c.items[a.k] = c.items[a.k] || { n: 0, tier: awardTier(a), sacko: a.key === 'sacko' };
    it.n++;
  }));
  const rows = Object.values(cab).sort((a, b) => b.major - a.major || b.good - a.good || a.bad - b.bad);
  out.push(section(`<div class="head"><h2>Award cabinet</h2><span class="note">Finished seasons</span></div>
    <div class="rows">${rows.map((c, i) => `<a class="row" href="${mlink(c.id)}" style="grid-template-columns:minmax(0,1fr) auto">
      <span class="stack"><span class="name">${name(c.id)}</span><span class="sub">${Object.keys(c.items).sort((x, y) => (c.items[x].sacko - c.items[y].sacko) || c.items[y].tier - c.items[x].tier).map(k => `<span class="${c.items[k].sacko ? 'sacko-t' : ['bad-t', 'up', 'gold-t'][c.items[k].tier]}">${(c.items[k].n > 1 ? c.items[k].n + '× ' : '') + esc(k)}</span>`).join(' · ')}</span></span>
      <span style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end"><span class="tag major">${c.major} major</span><span class="tag up">${c.good} good</span><span class="tag bad">${c.bad} bad</span></span></a>`).join('')}</div>`));

  const seen = {};
  bySeason.forEach(({ list }) => list.forEach(a => { seen[a.key] = seen[a.key] || a.k.replace(' watch', ''); }));
  const awardBlock = key => {
    const entries = bySeason.map(({ S, list }) => ({ S, a: list.find(x => x.key === key) })).filter(x => x.a);
    const tier = key === 'sacko' ? 'sacko' : entries[0].a.major ? 'major' : entries[0].a.good ? 'good' : 'bad';
    return `<details class="calc aw-${tier}"${key === 'champion' || key === 'sacko' ? ' open' : ''}><summary><span style="display:flex;align-items:center;gap:8px"><span class="dot"></span>${esc(seen[key])}</span></summary>
      <div class="calc-body" style="padding-top:4px">${awardDesc(key) ? `<p class="award-desc">${awardDesc(key)}</p>` : ''}<div class="rows">${entries.map(({ S, a }) => {
        // Trades, drafts and games open their popup; the other awards go to the manager's season.
        // The name links to the manager's season; the rest of the row opens the popup.
        const who = a.open ? `<a class="name" href="${mlink(S.ownerOf[a.rid])}@${S.season}" style="font-size:14px">${name(S.ownerOf[a.rid])}</a>` : `<span class="name" style="font-size:14px">${name(S.ownerOf[a.rid])}</span>`;
        const inner = `<span class="year">${S.season}</span><span class="stack"><span>${who}${S.isCurrent ? ' <span class="note">so far</span>' : ''}</span><span class="sub">${a.d}</span></span>
        <span class="num" style="font-size:14px">${a.v}</span>`;
        return a.open ? `<div class="row rowbtn"${a.open} role="button" tabindex="0" style="grid-template-columns:52px minmax(0,1fr) auto;cursor:pointer">${inner}</div>`
          : `<a class="row" href="${mlink(S.ownerOf[a.rid])}@${S.season}" style="grid-template-columns:52px minmax(0,1fr) auto">${inner}</a>`;
      }).join('')}</div></div></details>`;
  };
  const isMajor = k => bySeason.some(({ list }) => list.some(x => x.key === k && x.major));
  const keys = AWARD_ORDER.filter(k => seen[k]);
  out.push(section(`<h2 class="gold-t">Major awards</h2>${keys.filter(isMajor).map(awardBlock).join('')}`));
  out.push(section(`<h2>Season awards</h2>${keys.filter(k => !isMajor(k)).map(awardBlock).join('')}`));
  return out.join('');
}

// ---------- managers Sleeper lost ----------
// A roster Sleeper lists with no owner shows as "Team 10". Its profile offers to name the manager: the site checks
// the Sleeper username against the league's history and saves the answer in this browser.
function ownerBox(id) {
  const claims = (M.managers[id] && M.managers[id].claims) || [];
  if (!claims.length) return '';
  return claims.map(c => {
    const label = `${c.season} · roster ${c.rid}`;
    const form = `<form class="search" data-owner-form data-league="${esc(c.leagueId)}" data-rid="${c.rid}" style="margin-top:8px">
      <label class="sr" for="own-${c.leagueId}-${c.rid}">Sleeper username</label>
      <input id="own-${c.leagueId}-${c.rid}" name="u" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Their Sleeper username">
      <button type="submit" class="go">Check</button></form><div class="owner-result" aria-live="polite"></div>`;
    if (c.source === 'saved') return `<div class="box"><span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">Manager set in this browser · ${label}</span>
      <p class="note" style="margin:6px 0">Sleeper doesn’t list who ran this team, so this browser saved ${esc(M.managers[id].name)} for it.</p>
      <button type="button" class="btn" data-owner-clear data-league="${esc(c.leagueId)}" data-rid="${c.rid}">Remove this</button>
      <details style="margin-top:8px"><summary class="note">Change it</summary>${form}</details></div>`;
    if (c.source === 'moves') return `<div class="box"><span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">Matched from the team’s moves · ${label}</span>
      <p class="note" style="margin:6px 0">Sleeper doesn’t list who ran this team, but ${esc(M.managers[id].name)} made ${c.moves.made} of its ${c.moves.total} waiver and free-agent moves that season.</p>
      <details><summary class="note">Not right? Name the manager</summary>${form}</details></div>`;
    return `<div class="box"><span class="note" style="text-transform:uppercase;letter-spacing:.05em;font-size:11px">Unknown manager · ${label}</span>
      <p class="note" style="margin:6px 0">Sleeper doesn’t list who ran this team that season. Know who it was? Enter their Sleeper username: the site checks it against the league’s history and saves it in this browser.</p>${form}</div>`;
  }).join('');
}
// Reload the league, then open the profile of whoever now holds that season's roster.
async function reloadLeague(leagueId, rid) {
  const fresh = await loadAll(LG, () => {});
  M = buildModel(fresh, LG.format); M.px = PX; M.league = LG;
  document.getElementById('meta').textContent = describe(M, LG);
  const S = M.seasons.find(x => x.leagueId === leagueId);
  const goTo = S && S.ownerOf[rid] != null ? mlink(S.ownerOf[rid]) : null;
  if (goTo && location.hash !== goTo) location.hash = goTo; else render();
}
document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-owner-form]');
  if (!f) return;
  e.preventDefault();
  const out = f.nextElementSibling; const u = f.u.value.trim();
  if (!u) return;
  out.innerHTML = '<p class="note">Checking Sleeper…</p>';
  const r = await checkOwner(f.dataset.league, f.dataset.rid, u).catch(() => null);
  if (!r) { out.innerHTML = '<p class="note down">Couldn’t reach Sleeper. Try again.</p>'; return; }
  if (!r.found) { out.innerHTML = `<p class="note down">No Sleeper account named “${esc(u)}”.</p>`; return; }
  const checks = [
    [r.total ? r.made > 0 : null, r.total ? `Made ${r.made} of this team’s ${r.total} waiver and free-agent moves in ${r.season}` : `This team made no waiver or free-agent moves in ${r.season}, so moves can’t confirm it`],
    [r.elsewhere.length > 0, r.elsewhere.length ? `Managed in this league in ${r.elsewhere.join(', ')}` : 'No other seasons in this league'],
    [r.listed, r.listed ? `Sleeper still lists this ${r.season} league as theirs` : `Sleeper doesn’t list this ${r.season} league as theirs (normal if they were removed)`]
  ];
  if (r.taken) checks.unshift([false, `Already runs a different team in ${r.season}`]);
  out.innerHTML = `<div class="box" style="margin-top:8px"><div class="line2"><span style="font-weight:600">${esc(r.user.display_name)}</span>
    <span class="tag ${r.confirmed ? 'up' : 'down'}">${r.confirmed ? 'Confirmed' : 'Not confirmed'}</span></div>
    <ul class="note" style="margin:6px 0 10px;padding-left:18px">${checks.map(([ok, t]) => `<li><span class="${ok === true ? 'up' : ok === false ? 'down' : ''}">${ok === true ? '✓' : ok === false ? '✗' : '–'}</span> ${t}</li>`).join('')}</ul>
    ${r.taken ? '' : `<button type="button" class="btn" data-owner-save data-league="${esc(f.dataset.league)}" data-rid="${f.dataset.rid}" data-user="${esc(r.user.user_id)}">${r.confirmed ? 'Save' : 'Save anyway'}</button>`}
    <p class="note" style="margin:8px 0 0">Saved in this browser only. Other visitors still see Sleeper’s data (or the match from the team’s moves).</p></div>`;
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-owner-save],[data-owner-clear]');
  if (!b) return;
  e.preventDefault();
  b.disabled = true; b.textContent = 'Saving…';
  const uid = b.dataset.user || null;
  saveOwner(b.dataset.league, b.dataset.rid, uid);
  try { await reloadLeague(b.dataset.league, Number(b.dataset.rid)); } catch (err) { b.textContent = 'Couldn’t reload'; }
});

// ---------- Player pages ----------
document.addEventListener('click', e => {
  const el = e.target.closest && e.target.closest('[data-player]');
  if (!el) return;
  e.preventDefault(); e.stopPropagation();
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  location.hash = PX + 'p-' + encodeURIComponent(el.dataset.player);
}, true);

// Every week a player was on a roster in a season: { week, rid, pts, started }.
function playerWeeks(S, pid) {
  const out = [];
  const last = Math.min(S.scoredThrough || 0, (S.playoffWeekStart || 15) + 2);
  for (let w = 1; w <= last; w++) {
    Object.values(S.byWeek[w] || {}).forEach(m => {
      if ((m.players || []).indexOf(pid) < 0) return;
      out.push({ week: w, rid: m.roster_id, pts: (m.players_points || {})[pid] || 0, started: (m.starters || []).indexOf(pid) >= 0, playoff: w >= S.playoffWeekStart });
    });
  }
  return out;
}
function viewPlayer(pid) {
  const nm = M.playerName(pid); const pos = M.playerPos(pid);
  const dyn = LG.format === 'dynasty';
  const rows = M.seasons.map(S => {
    const weeks = playerWeeks(S, pid);
    const draft = dyn ? [].concat.apply([], (M.dynDrafts || []).filter(C => C.season === S.season).map(C => C.picks.filter(p => p.player_id === pid).map(p => ({ C, p }))))
      : S.picks.filter(p => p.player_id === pid).map(p => ({ p }));
    const adds = [].concat.apply([], S.rids.map(r => (S.waivers[r].list || []).filter(x => x.pid === pid).map(x => ({ r, x }))));
    const trades = S.trades.filter(t => t.sides.some(sd => sd.got.some(g => g.pid === pid)));
    return { S, weeks, draft, adds, trades };
  }).filter(x => x.weeks.length || x.draft.length || x.adds.length || x.trades.length);
  const out = [];
  const totalPts = rows.reduce((t, x) => t + (x.S.playerPts[pid] || 0), 0);
  const fins = rows.filter(x => x.S.posRank[pid]).map(x => ({ S: x.S, k: x.S.posRank[pid] })).sort((a, b) => a.k - b.k);
  const owners = new Set([].concat.apply([], rows.map(x => x.weeks.map(w => x.S.ownerOf[w.rid]))));
  out.push(section(`<div class="eyebrow"><span>Player · ${esc(pos || '—')}</span></div><h1>${esc(nm)}</h1>` + (rows.length ? tiles([
    ['Seasons', String(rows.length), rows.map(x => x.S.season).reverse().join(', ')],
    ['Points', comma(totalPts), 'Regular season, while on a roster'],
    ['Best finish', fins[0] ? esc(pos) + fins[0].k : '—', fins[0] ? fins[0].S.season : ''],
    ['Teams', String(owners.size), [...owners].map(id => name(id)).join(', ')]
  ]) : '<p class="lead">He hasn’t been on a roster in this league.</p>'), 'hero'));
  if (dyn && rows.length && M.dynDrafts && M.dynDrafts.yearValue && M.dynDrafts.isHit) { try { out.push(dynCareer(pid, rows)); } catch (e) { console.error(e); } }
  rows.forEach(({ S, weeks, draft, adds, trades }) => {
    const byTeam = {};
    weeks.forEach(w => { const t = byTeam[w.rid] = byTeam[w.rid] || { rid: w.rid, weeks: 0, starts: 0, pts: 0, first: w.week, last: w.week };
      t.weeks++; t.last = w.week; if (w.started) { t.starts++; t.pts += w.pts; } });
    const teams = Object.values(byTeam).sort((a, b) => a.first - b.first);
    const head = [S.posRank[pid] ? esc(pos) + S.posRank[pid] : null, S.playerPts[pid] ? f1(S.playerPts[pid]) + ' pts' : null,
      S.aboveRepl ? signed(S.aboveRepl(pid)) + ' over repl.' : null].filter(Boolean).join(' · ');
    const lines = [];
    draft.forEach(({ C, p }) => {
      // Supplemental dynasty drafts aren't graded, so there's no team draft to open and no value vs. slot.
      const open = !C || C.teams_;
      const inner = `<span class="stack"><span style="font-size:14px">Drafted ${p.round}.${String(C ? p.slot : ((p.pick_no - 1) % S.rids.length) + 1).padStart(2, '0')}${C ? ' <span class="note">(' + C.kind + ')</span>' : ''} by ${name(C ? p.owner : S.ownerOf[p.roster_id])}</span><span class="sub">${open ? 'Tap for that draft' : 'Not graded'}</span></span>
      <span class="num ${open ? sign(p.value) : ''}" style="font-size:14px">${open ? signed(p.value, 0) + ' vs. slot' : ''}</span>`;
      lines.push(open ? `<button type="button" class="row rowbtn" data-${C ? 'dyn-team' : 'draft-team'}="${C ? dynKey(C) + ':' + p.roster_id : S.season + ':' + p.roster_id}" style="grid-template-columns:minmax(0,1fr) auto;text-align:left;width:100%">${inner}</button>`
        : `<div class="row" style="grid-template-columns:minmax(0,1fr) auto">${inner}</div>`);
    });
    adds.forEach(({ r, x }) => lines.push(`<a class="row" href="${mlink(S.ownerOf[r])}@${S.season}" style="grid-template-columns:minmax(0,1fr) auto;text-decoration:none">
      <span class="stack"><span style="font-size:14px">${x.type === 'waiver' ? 'Claimed' : 'Added'} Week ${x.week} by ${name(S.ownerOf[r])}${x.bid ? ' for $' + x.bid : ''}</span><span class="sub">${f1(x.raw)} pts in ${x.starts} start${x.starts === 1 ? '' : 's'} for them</span></span>
      <span class="num ${sign(x.pts)}" style="font-size:14px">${signed(x.pts)} over repl.</span></a>`));
    trades.forEach(t => { const to = t.sides.find(sd => sd.got.some(g => g.pid === pid)); const g = to.got.find(x => x.pid === pid);
      const from = t.sides.filter(sd => sd !== to).map(sd => name(S.ownerOf[sd.rid])).join(' & ');
      lines.push(`<button type="button" class="row rowbtn"${tradeAttr(t)} style="grid-template-columns:minmax(0,1fr) auto;text-align:left;width:100%">
      <span class="stack"><span style="font-size:14px">Traded ${tradeWhen(t)} from ${from} to ${name(S.ownerOf[to.rid])}</span><span class="sub">Tap for the trade</span></span>
      <span class="num" style="font-size:14px">${g && g.value != null ? f1(g.value) + ' value' : ''}</span></button>`); });
    out.push(section(`<div class="head"><h2>${S.season}</h2><span class="note">${head}${S.isCurrent ? ' · so far' : ''}</span></div>
      ${teams.length ? `<div class="rows">${teams.map(t => `<a class="row" href="${mlink(S.ownerOf[t.rid])}@${S.season}" style="grid-template-columns:minmax(0,1fr) auto;text-decoration:none">
        <span class="stack"><span class="name" style="font-size:14px">${name(S.ownerOf[t.rid])}</span><span class="sub">Weeks ${t.first}–${t.last} · ${t.weeks} week${t.weeks === 1 ? '' : 's'} on the roster · started ${t.starts}</span></span>
        <span class="num" style="font-size:14px">${f1(t.pts)} <span class="note">starter pts</span></span></a>`).join('')}</div>` : ''}
      ${lines.length ? `<div class="rows" style="margin-top:8px">${lines.join('')}</div>` : ''}`));
  });
  out.push(section(`<span class="note">Points and finish = regular season while on a roster in this league (players nobody rostered aren’t tracked). Starter pts = points scored while in that team’s starting lineup, playoffs included.</span>`));
  return out.join('');
}

// Dynasty career on a player page: his value each season on the same scale as the draft grades, and the draft pick if any.
function dynCareer(pid, rows) {
  const D = M.dynDrafts; const pos = M.playerPos(pid);
  const picks = [].concat.apply([], rows.map(x => x.draft)).filter(d => d.C && d.C.teams_);
  const pk = picks.slice().sort((a, b) => Number(a.C.season) - Number(b.C.season))[0];
  const first = pk ? Number(pk.C.season) : Math.min.apply(null, rows.map(x => Number(x.S.season)));
  const seasons = M.seasons.filter(S => Number(S.season) >= first).slice().reverse();
  const yrs = seasons.map(S => { const weeks = playerWeeks(S, pid); const lastW = weeks[weeks.length - 1];
    return { S, v: D.yearValue(S, pid), mult: D.tierMult(S, pid), k: S.posRank[pid], pts: S.playerPts[pid] || 0, over: S.aboveRepl(pid), elite: D.isElite(S, pid), hit: D.isHit(S, pid),
      owner: lastW ? S.ownerOf[lastW.rid] : null }; });
  // Leave off the seasons after he left the league for good (not rostered, no value).
  while (yrs.length > 1 && !yrs[yrs.length - 1].owner && !yrs[yrs.length - 1].v) yrs.pop();
  const total = D.careerValue(yrs.map(y => y.v));
  const best = yrs.slice().sort((a, b) => b.v - a.v)[0];
  const elites = yrs.filter(y => y.elite).length;
  let draftLine = '';
  if (pk) { const { C, p } = pk; const g = gradeOf(p.z);
    draftLine = `<div class="rows" style="margin-top:8px"><button type="button" class="row rowbtn" data-dyn-team="${dynKey(C)}:${p.roster_id}" style="grid-template-columns:40px minmax(0,1fr) auto;text-align:left;width:100%">
      <span class="grade" style="background:${GRADE_COLORS[g]}">${g}</span>
      <span class="stack"><span style="font-size:14px">Drafted ${pickLabel(C, p)} in the ${C.season} ${KIND_LABEL[C.kind].toLowerCase()} by ${name(p.owner)}</span><span class="sub">Expected ${f1(p.expected)} by now · Total ${f1(p.total)}${p.traded ? ' · kept value ' + f1(p.keptValue) + ' (traded)' : ''} · ${confidence(C)} · tap for that draft</span></span>
      <span class="num ${sign(p.value)}" style="font-size:15px">${signed(p.value, 0)} <span class="note">vs. slot</span></span></button></div>`; }
  return section(`<div class="head"><h2>Dynasty career</h2><span class="note">${yrs.length} season${yrs.length === 1 ? '' : 's'} in the league${pk ? ' since the draft' : ''}</span></div>
    ${tiles([
      ['Career value', f1(total), 'Same scale as the draft grades'],
      ['Best season', best && best.v > 0 ? '+' + Math.round(best.v) : '—', best && best.v > 0 ? best.S.season + (best.k ? ' · ' + esc(pos) + best.k : '') : ''],
      ['Elite seasons', String(elites), elites ? yrs.filter(y => y.elite).map(y => y.S.season).join(', ') : 'Top-tier finishes'],
      ['Hit seasons', String(yrs.filter(y => y.hit).length), 'Starter-level finishes']
    ])}
    <div class="scroll" style="margin-top:10px"><table class="table"><thead><tr><th>Year</th><th>Season</th><th style="text-align:left">Team</th><th>Finish</th><th>Points</th><th>Over repl.</th><th>Elite ×</th><th>Hit</th><th>Elite</th><th>Value</th></tr></thead><tbody>
    ${yrs.map((y, i) => `<tr><td class="rk" style="width:auto">Y${i + 1}</td><td>${y.S.season}${y.S.isCurrent ? '<span class="note"> so far</span>' : ''}</td><td class="t">${y.owner ? name(y.owner) : '<span class="note">Not rostered</span>'}</td>
      <td style="color:#C9D3D2">${y.k ? esc(pos) + y.k : '—'}</td><td style="color:#C9D3D2">${y.pts ? f1(y.pts) : '—'}</td><td class="${sign(y.over)}">${y.pts ? signed(y.over) : '—'}</td>
      <td style="color:${y.mult > 1 ? '#E8B04B' : '#6B7B7E'}">${y.mult > 1 ? '×' + y.mult : '—'}</td><td>${y.hit ? '<span class="up">✓</span>' : '<span class="note">—</span>'}</td><td>${y.elite ? '<span class="gold-t">★</span>' : '<span class="note">—</span>'}</td><td style="color:${y.elite ? '#E8B04B' : y.v > 0 ? '#F1F4F3' : '#6B7B7E'}">${y.v > 0 ? '+' + Math.round(y.v) : '0'}${y.elite ? '★' : ''}</td></tr>`).join('')}
    </tbody><tfoot><tr style="border-top:1px solid rgba(255,255,255,.18);font-weight:600"><td class="rk" style="width:auto">Total</td><td>${yrs.length} season${yrs.length === 1 ? '' : 's'}</td><td class="t"><span class="note">${new Set(yrs.map(y => y.owner).filter(Boolean)).size} team${new Set(yrs.map(y => y.owner).filter(Boolean)).size === 1 ? '' : 's'}</span></td>
      <td style="color:#C9D3D2">${yrs.some(y => y.k) ? 'Best ' + esc(pos) + Math.min.apply(null, yrs.filter(y => y.k).map(y => y.k)) : '—'}</td><td>${f1(yrs.reduce((t, y) => t + y.pts, 0))}</td><td class="${sign(yrs.reduce((t, y) => t + (y.pts ? y.over : 0), 0))}">${signed(yrs.reduce((t, y) => t + (y.pts ? y.over : 0), 0))}</td><td></td>
      <td class="up">${yrs.filter(y => y.hit).length}</td><td class="gold-t">${yrs.filter(y => y.elite).length}</td><td title="Sum of the seasons: ${f1(yrs.reduce((t, y) => t + y.v, 0))}">${f1(total)}</td></tr></tfoot></table></div>${draftLine}
    <span class="note">Value = points above a replacement-level starter at his position each season (never below 0), times the elite multiplier (×2 top 3, ×1.6 top 6, ×1.3 top 12; tighter for TE and 1-QB). Career value counts his best season fully, then 90%, 80%, 70% and 60% for the rest — the same Total the dynasty draft grades use, so the Total row's value is less than the seasons added up. Hit = a starter-level finish at his position; elite = a top-6 finish (top 4 for TE and 1-QB).</span>`);
}

// ---------- Weekly recap ----------
function recapWeeks(S) {
  const last = Math.min(S.scoredThrough || 0, (S.playoffWeekStart || 15) + 2);
  const ws = []; for (let w = 1; w <= last; w++) if (weekGames(S, w).length) ws.push(w);
  return ws;
}
function viewRecap(seasonSel, weekSel) {
  const withWeeks = M.seasons.filter(S => recapWeeks(S).length);
  if (!withWeeks.length) return section('<h1>No games yet.</h1>', 'hero');
  const S = (seasonSel && withWeeks.find(x => x.season === seasonSel)) || withWeeks[0];
  const weeks = recapWeeks(S);
  const w = weeks.indexOf(weekSel) >= 0 ? weekSel : weeks[weeks.length - 1];
  const games = weekGames(S, w);
  const nm = r => name(S.ownerOf[r]);
  const key = g => S.season + ':' + w + ':' + g.mid;
  const out = [];
  out.push(section(`<div class="eyebrow"><span>Weekly recap</span></div><h1>${S.season} · Week ${w}${w >= S.playoffWeekStart ? ' <span class="soft">Playoffs</span>' : ''}</h1>
    <nav class="chips" aria-label="Choose a season">${withWeeks.map(x => `<a class="pill${x === S ? ' on' : ''}" href="${PX}recap@${x.season}">${x.season}</a>`).join('')}</nav>
    <nav class="chips" aria-label="Choose a week" style="padding-top:6px">${weeks.map(x => `<a class="pill${x === w ? ' on' : ''}" href="${PX}recap@${S.season}@${x}">${x >= S.playoffWeekStart ? 'P' : 'Wk '}${x >= S.playoffWeekStart ? x - S.playoffWeekStart + 1 : x}</a>`).join('')}</nav>`, 'hero'));
  // Scores this week, every team in a game.
  const scores = [].concat.apply([], games.map(g => [{ r: g.a, pts: g.ap, g }, { r: g.b, pts: g.bp, g }]));
  const decided = games.filter(g => g.ap !== g.bp);
  const margin = g => Math.abs(g.ap - g.bp);
  const winner = g => (g.ap > g.bp ? g.a : g.b); const loser = g => (g.ap > g.bp ? g.b : g.a);
  const hi = scores.slice().sort((a, b) => b.pts - a.pts)[0]; const lo = scores.slice().sort((a, b) => a.pts - b.pts)[0];
  const blow = decided.slice().sort((a, b) => margin(b) - margin(a))[0];
  const close = games.slice().sort((a, b) => margin(a) - margin(b))[0];
  // Upset: the winner averaged the fewest points before this week compared with the team it beat (regular season, Week 2 on).
  const prior = r => { const ps = S.regWeeks.filter(x => x < w).map(x => S.byWeek[x] && S.byWeek[x][r]).filter(Boolean).map(m => m.points); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : null; };
  const upset = decided.map(g => ({ g, gap: (prior(loser(g)) || 0) - (prior(winner(g)) || 0), ok: prior(winner(g)) != null && prior(loser(g)) != null })).filter(x => x.ok && x.gap > 0).sort((a, b) => b.gap - a.gap)[0];
  // Player of the week: most points by a starter.
  let pow = null;
  scores.forEach(sc => { const m = S.byWeek[w][sc.r]; (m.starters || []).forEach(pid => { const x = (m.players_points || {})[pid] || 0; if (pid && pid !== '0' && (!pow || x > pow.pts)) pow = { pid, pts: x, r: sc.r, g: sc.g }; }); });
  const blunder = (S.blunders || []).filter(b => b.week === w).sort((a, b) => b.gap - a.gap)[0];
  const card = (k, cls, v, who, d, attrs) => `<div class="card"${attrs || ''} role="button" tabindex="0" style="cursor:pointer"><span class="k ${cls}">${k}</span><span class="v" style="font-size:22px">${v}</span><span style="font-weight:600">${who}</span><span class="note">${d}</span></div>`;
  const mk = g => ` data-matchup="${key(g)}"`;
  const cards = [];
  if (hi) cards.push(card('Top score', 'gold-t', f2(hi.pts), nm(hi.r), 'vs. ' + nm(hi.g.a === hi.r ? hi.g.b : hi.g.a), mk(hi.g)));
  if (lo) cards.push(card('Lowest score', 'down', f2(lo.pts), nm(lo.r), 'vs. ' + nm(lo.g.a === lo.r ? lo.g.b : lo.g.a), mk(lo.g)));
  if (blow) cards.push(card('Biggest blowout', '', '+' + f2(margin(blow)), nm(winner(blow)), 'over ' + nm(loser(blow)), mk(blow)));
  if (close) cards.push(card('Closest game', '', f2(margin(close)), nm(close.ap >= close.bp ? close.a : close.b), (close.ap === close.bp ? 'tied ' : 'over ') + nm(close.ap >= close.bp ? close.b : close.a), mk(close)));
  if (upset) cards.push(card('Biggest upset', 'up', f1(prior(winner(upset.g))) + ' vs ' + f1(prior(loser(upset.g))), nm(winner(upset.g)), `beat ${nm(loser(upset.g))} · points per game before this week`, mk(upset.g)));
  if (pow) cards.push(card('Player of the week', 'gold-t', f2(pow.pts), `${player(pow.pid)} <span class="note">${esc(M.playerPos(pow.pid))}</span>`, 'started for ' + nm(pow.r), mk(pow.g)));
  if (blunder) { const g = games.find(x => x.a === blunder.rid || x.b === blunder.rid);
    cards.push(card('Bench blunder', 'down', f1(blunder.gap) + ' pts', nm(blunder.rid), 'left on the bench' + (blunder.wouldHaveWon ? ' · would have won' : blunder.lostBy != null ? ' · lost by ' + f1(blunder.lostBy) : ''), g ? mk(g) : '')); }
  out.push(section(`<h2>Highlights</h2><div class="cards recap-cards">${cards.join('')}</div><span class="note">Tap a card for the game. Upset = the winner averaged the fewest points before this week compared with the team it beat.</span>`));
  // Scoreboard.
  out.push(section(`<h2>Scoreboard</h2><div class="rows">${games.map(g => { const aw = g.ap > g.bp; const bw = g.bp > g.ap;
    return `<button type="button" class="row rowbtn" data-matchup="${key(g)}" style="grid-template-columns:minmax(0,1fr) auto auto minmax(0,1fr);text-align:left;width:100%">
      <span class="name" style="font-size:14px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${aw ? '' : 'color:#8A9C9F'}">${nm(g.a)}</span><span class="num" style="font-size:14px;${aw ? '' : 'color:#8A9C9F'}">${f2(g.ap)}</span>
      <span class="num" style="font-size:14px;${bw ? '' : 'color:#8A9C9F'}">${f2(g.bp)}</span><span class="name" style="font-size:14px;text-align:right;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${bw ? '' : 'color:#8A9C9F'}">${nm(g.b)}</span></button>${g.label ? `<span class="note" style="margin:-6px 0 4px">${esc(g.label)}</span>` : ''}`; }).join('')}</div>`));
  // Waiver adds made this week, by what they've given their team since.
  const adds = [].concat.apply([], S.rids.map(r => (S.waivers[r].list || []).filter(x => x.week === w).map(x => ({ r, x })))).sort((a, b) => b.x.pts - a.x.pts);
  if (adds.length) out.push(section(`<div class="head"><h2>Waiver adds</h2><span class="note">${adds.length} this week · best first</span></div><div class="rows">${adds.slice(0, 5).map(({ r, x }) => `<a class="row" href="${mlink(S.ownerOf[r])}@${S.season}" style="grid-template-columns:minmax(0,1fr) auto;text-decoration:none">
      <span class="stack"><span style="font-size:14px">${player(x.pid)} <span class="note">${esc(M.playerPos(x.pid))}</span></span><span class="sub">${nm(r)}${x.bid ? ' · $' + x.bid : ''} · ${f1(x.raw)} pts in ${x.starts} start${x.starts === 1 ? '' : 's'} since</span></span>
      <span class="num ${sign(x.pts)}" style="font-size:14px">${signed(x.pts)}</span></a>`).join('')}</div><span class="note">Points above a replacement-level starter for every start since the add.</span>`));
  // Trades made this week.
  const trades = S.trades.filter(t => t.week === w && !t.draftDay);
  if (trades.length) out.push(section(`<h2>Trades</h2><div style="display:flex;flex-direction:column;gap:10px">${trades.map(t => `<button type="button" class="box tradebtn"${tradeAttr(t)}><div class="top-line"><span>Week ${w}</span><span>Tap for details</span></div>
      ${t.sides.map(sd => `<div class="line2"><span style="font-size:14px;min-width:0"><span style="font-weight:500">${nm(sd.rid)}</span><span style="color:#8A9C9F"> got ${sd.got.map(g => player(g.pid)).join(', ') || 'draft picks'}</span></span>
        <span style="display:flex;align-items:center;white-space:nowrap">${sd.grade ? `<span class="grade sm" style="background:${GRADE_COLORS[sd.grade]};margin-right:8px">${sd.grade}</span>` : ''}<span class="num ${sign(sd.net)}" style="font-size:14px">${signed(sd.net)}</span></span></div>`).join('')}</button>`).join('')}</div>`));
  // Power ranking movers (regular season).
  const i = S.regWeeks.indexOf(w);
  if (i > 0 && S.power) {
    const mv = S.rids.map(r => ({ r, now: S.power[r][i], d: S.power[r][i - 1] - S.power[r][i] })).filter(x => x.now != null);
    const up = mv.slice().sort((a, b) => b.d - a.d)[0]; const dn = mv.slice().sort((a, b) => a.d - b.d)[0];
    if (up && up.d > 0) out.push(section(`<h2>Power ranking movers</h2><div class="cards">
      <a class="card" href="${mlink(S.ownerOf[up.r])}@${S.season}"><span class="k up">Biggest riser</span><span class="v" style="font-size:22px">▲${up.d}</span><span style="font-weight:600">${nm(up.r)}</span><span class="note">now ${ordinal(up.now)}</span></a>
      ${dn && dn.d < 0 ? `<a class="card" href="${mlink(S.ownerOf[dn.r])}@${S.season}"><span class="k down">Biggest faller</span><span class="v" style="font-size:22px">▼${-dn.d}</span><span style="font-weight:600">${nm(dn.r)}</span><span class="note">now ${ordinal(dn.now)}</span></a>` : ''}</div>
      <span class="note">Power rankings order teams by total points so far.</span>`));
  }
  return out.join('');
}

const mean0 = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
// ---------- Draft board ----------
// The whole draft as a grid: teams across in draft order, rounds down. Each pick is tinted by its grade; a traded pick
// names the team that made it. Tapping a player opens his page; tapping elsewhere opens that team's draft.
const BOARDS = [];
function openBoard(key) {
  const B = BOARDS[Number(key.slice(1))];
  if (!B) return;
  let dlg = document.getElementById('board-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'board-modal'; dlg.className = 'modal board-modal';
    dlg.setAttribute('aria-labelledby', 'board-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  dlg.innerHTML = `<div class="modal-card"><div class="line2" style="align-items:center"><h2 id="board-title" style="font-size:18px">${B.title} <span class="note" style="font-size:13px;font-weight:400">${B.note}</span></h2>
    <button type="button" class="close" data-close aria-label="Close">✕</button></div>${B.grid}${B.legend}</div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => { const b = e.target.closest('[data-board]'); if (b) { e.preventDefault(); openBoard(b.dataset.board); } });
function draftBoard(o) {
  const { picks, n, dr, grade, attrs, under } = o;
  if (!picks.length || !n) return '';
  const snake = !dr || dr.type !== 'linear';
  const slotOf = p => (p.draft_slot != null ? Number(p.draft_slot) : (() => { const i = (p.pick_no - 1) % n; return snake && p.round % 2 === 0 ? n - i : i + 1; })());
  const map = (dr && dr.slotToRoster) || {};
  const r1 = {}; picks.forEach(p => { if (p.round === 1) r1[slotOf(p)] = p.roster_id; });
  const colTeam = k => (map[k] != null ? Number(map[k]) : r1[k]);
  const rounds = [...new Set(picks.map(p => p.round))].sort((a, b) => a - b);
  const at = {}; picks.forEach(p => { at[p.round + ':' + slotOf(p)] = p; });
  // When each position came off the board (WR5 = the fifth receiver taken in this draft).
  const posDr = {}; const seen = {};
  picks.slice().sort((a, b) => a.pick_no - b.pick_no).forEach(p => { const ps = p.pos || M.playerPos(p.player_id) || ''; seen[ps] = (seen[ps] || 0) + 1; posDr[p.pick_no] = ps + seen[ps]; });
  const cols = Array.from({ length: n }, (_, i) => i + 1);
  const head = `<div class="dhead"></div>${cols.map(k => `<div class="dhead">${colTeam(k) != null ? o.team(colTeam(k)) : 'Slot ' + k}</div>`).join('')}`;
  const cells = rounds.map(rd => `<div class="dround">R${rd}</div>${cols.map(k => {
    const p = at[rd + ':' + k];
    if (!p) return '<div class="dcell empty"></div>';
    const g = grade(p);
    const traded = colTeam(k) != null && p.roster_id !== colTeam(k);
    const a = attrs(p);
    return `<div class="dcell${g ? ' g-' + g : ''}"${a ? a + ' role="button" tabindex="0"' : ''}>
      <span class="dtop"><span>${rd}.${String(((p.pick_no - 1) % n) + 1).padStart(2, '0')}</span>${g ? `<b>${g}</b>` : ''}</span>
      <span class="dname">${player(p.player_id)}</span>
      <span class="dsub">Drafted ${esc(posDr[p.pick_no] || '')}</span>${under(p) ? `<span class="dsub">${under(p)}</span>` : ''}
      ${traded ? `<span class="dsub dvia">→ ${o.team(p.roster_id)}</span>` : ''}</div>`; }).join('')}`).join('');
  const grid = `<div class="dboard" style="grid-template-columns:40px repeat(${n}, minmax(var(--dcol, 108px), 1fr))">${head}${cells}</div>`;
  const legend = `<span class="note">${o.legend || ''}A = a standout pick for its slot, C = about what the slot usually gives, F = far below. → = a traded pick, made by that team.</span>`;
  const note = o.note || 'Tinted by grade · tap a pick for that team’s draft';
  const key = 'b' + (BOARDS.push({ title: o.title || 'Draft board', note, grid, legend }) - 1);
  // Desktop: a button that opens the board in a large pop-up. Phones: the board inline, collapsible.
  return section(`<div class="board-open"><div class="head"><h2>Draft board</h2><span class="note">${note}</span></div>
      <button type="button" class="btn" data-board="${key}">Open the draft board</button></div>
    <details class="calc board-dd board-inline" open><summary><h2>Draft board</h2><span class="note">${note}</span></summary>
    <div class="calc-body">${grid}${legend}</div></details>`);
}

// A manager's trades (all, or one season) in a pop-up; each opens the full trade on top.
function openTradeList(key) {
  const [id, season] = key.split('@');
  const items = [];
  M.seasons.forEach(S => {
    if (season && S.season !== season) return;
    S.trades.forEach(t => { const sd = t.sides.find(x => S.ownerOf[x.rid] === id); if (sd) items.push({ S, t, sd }); });
  });
  items.sort((a, b) => (b.t.created || 0) - (a.t.created || 0));
  const tot = items.reduce((t, x) => t + x.sd.net, 0);
  let dlg = document.getElementById('tlist-modal');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'tlist-modal'; dlg.className = 'modal trade';
    dlg.setAttribute('aria-labelledby', 'tlist-title');
    document.body.appendChild(dlg);
    dlg.addEventListener('click', e => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });
  }
  const gr = g => (g ? `<span class="grade sm" style="background:${GRADE_COLORS[g]};margin-right:8px">${g}</span>` : '');
  dlg.innerHTML = `<div class="modal-card">
    <div class="line2" style="align-items:center"><h2 id="tlist-title" style="font-size:18px">${name(id)}’s trades${season ? ' · ' + season : ''}</h2>
      <button type="button" class="close" data-close aria-label="Close">✕</button></div>
    <div class="line2"><span class="note">${items.length} trade${items.length === 1 ? '' : 's'}</span><span class="num ${sign(tot)}" style="font-size:16px">${signed(tot)} net</span></div>
    <div style="display:flex;flex-direction:column;gap:8px">${items.map(({ S, t, sd }) => {
      const others = t.sides.filter(x => x !== sd).map(x => name(S.ownerOf[x.rid])).join(' & ');
      // A pick shows its exact slot once that draft has happened (1.07), otherwise its round.
      const pk = d => (d.slotLabel ? d.season + ' ' + d.slotLabel : d.pickNo ? d.season + ' ' + d.round + '.' + String(((d.pickNo - 1) % S.rids.length) + 1).padStart(2, '0') : d.season + ' R' + d.round);
      const gave = sd.sent.map(g => player(g.pid)).concat(t.picks.filter(d => d.from === sd.rid).map(pk));
      const got = sd.got.map(g => player(g.pid)).concat(t.picks.filter(d => d.to === sd.rid).map(pk));
      return `<button type="button" class="box tradebtn"${tradeAttr(t)}><div class="top-line"><span>${S.season} · ${tradeWhen(t)} · with ${others}</span><span>Tap for details</span></div>
        <div class="line2"><span style="font-size:14px;min-width:0"><span style="color:#8A9C9F">Got</span> ${got.join(', ') || '—'}<br><span style="color:#8A9C9F">Gave</span> ${gave.join(', ') || '—'}</span>
        <span style="display:flex;align-items:center;white-space:nowrap">${gr(sd.grade)}<span class="num ${sign(sd.net)}" style="font-size:14px">${signed(sd.net)}</span></span></div></button>`; }).join('') || '<p class="lead">No trades.</p>'}</div>
    <p class="note" style="margin:0">${LG.format === 'dynasty' ? 'Value got minus value given over four seasons.' : 'Value got minus value given, rest of the season.'} Tap a trade for both sides.</p>
  </div>`;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  const c = dlg.querySelector('.close'); if (c) c.focus();
}
document.addEventListener('click', e => { const b = e.target.closest('[data-trade-list]'); if (b) { e.preventDefault(); openTradeList(b.dataset.tradeList); } });

// Manager Score weights for this league (dynasty leagues have their own).
function scoreWeights() { return (LG && LG.format === 'dynasty' && CONFIG.dynastyWeights) || CONFIG.weights; }

// ---------- Stat search ----------
let lastQuery = '';
const qKey = () => 'hof-q-' + LG.leagueId;
function searchForm(id, value) {
  return `<form class="search" data-search role="search"><label class="sr" for="${id}">Ask a stat question</label>
    <input id="${id}" name="q" type="search" autocomplete="off" enterkeyhint="search" placeholder="Try: ${esc(examplesFor(M)[0])}" value="${esc(value)}">
    <button type="submit" class="go">Search</button></form>`;
}
function runQuery(q) {
  lastQuery = q;
  try { sessionStorage.setItem(qKey(), q); } catch (e) { /* private mode */ }
  if (!q.trim()) return '';
  const P = parseQuery(q, M);
  const html = answerQuery(M, P);
  if (html && html.indexOf('data-odds-pending') >= 0) {
    const S = M.seasons.find(s => s.isCurrent);
    const wk = S && S.currentWeek && S.currentWeek <= S.lastWeek && S.currentWeek > S.scoredThrough ? S.currentWeek : null;
    if (wk) runWinChances(S, wk).then(() => { const el = document.getElementById('results'); if (el && lastQuery === q && S.liveWP) el.innerHTML = runQuery(q); });
  }
  const seasonsPending = html && html.match(/data-season-pending="([\d,]+)"/);
  if (seasonsPending) runSeasonWeeks(seasonsPending[1].split(','), q);
  const past = html && html.match(/data-past-pending="(\d+):(\d+)"/);
  if (past) {
    const S = M.seasons.find(s => s.season === past[1]); const wk = Number(past[2]);
    if (S) winChances(S, M, wk, false, { asOf: true, scoring: (M.seasons.find(s => s.scoring) || {}).scoring })
      .catch(() => null)
      .then(r => { S.pastWP = S.pastWP || {}; S.pastWP[wk] = r && Object.keys(r.byRid).length ? r : { byRid: {}, pairs: {}, none: true };
        const el = document.getElementById('results'); if (el && lastQuery === q) el.innerHTML = runQuery(q); });
  }
  if (html) return html;
  return `<div class="answer"><h2 class="ans-title">I couldn't tell what to look up.</h2>${HELP}</div>`;
}
// Pregame odds for every played week of the given seasons (for "lowest probability win" and the like), with progress.
let seasonRun = null;
async function runSeasonWeeks(list, q) {
  if (seasonRun) return;
  seasonRun = true;
  const scoring = (M.seasons.find(s => s.scoring) || {}).scoring;
  try {
    const jobs = [];
    list.forEach(season => { const S = M.seasons.find(s => s.season === season); if (!S) return;
      const last = Math.min(S.scoredThrough + (S.isCurrent && S.champion == null ? 1 : 0), S.lastWeek || 17);
      for (let w = 1; w <= last; w++) if (!(S.pastWP && S.pastWP[w])) jobs.push([S, w]); });
    for (let i = 0; i < jobs.length; i++) {
      const [S, w] = jobs[i];
      const el = document.querySelector('[data-season-pending]');
      if (el) el.textContent = `Working through every week's pregame odds: ${S.season} Week ${w} (${i + 1} of ${jobs.length}).`;
      // A played week ignores today's injury report; the week being played keeps it (pregame odds).
      const r = await winChances(S, M, w, false, { asOf: w <= S.scoredThrough, scoring, sims: 5000 }).catch(() => null);
      S.pastWP = S.pastWP || {}; S.pastWP[w] = r && Object.keys(r.byRid).length ? r : { byRid: {}, pairs: {}, none: true };
    }
  } finally { seasonRun = null; }
  const res = document.getElementById('results'); if (res && lastQuery === q) res.innerHTML = runQuery(q);
}
function viewSearch() {
  try { lastQuery = sessionStorage.getItem(qKey()) || lastQuery; } catch (e) { /* ignore */ }
  return section(`<div class="eyebrow">${SEARCH_ICON} Stat search</div>
    <h1>Ask the archive. <span class="soft">Any manager, season, week or player.</span></h1>
    ${searchForm('search-q', lastQuery)}
    <div class="chips">${examplesFor(M).map(x => `<button type="button" class="chip ex" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    <button type="button" class="btn ghost sm" id="sh-open" style="margin-top:12px">Search helper: every search →</button>`, 'hero') +
    section(`<div id="results" aria-live="polite">${lastQuery ? runQuery(lastQuery) : HELP}</div>`);
}
// Search helper: the full list of questions, each with pickers for its blanks.
function openHelper() {
  const res = document.getElementById('results'); if (!res) return;
  const b0 = document.getElementById('sh-back'); if (b0) b0.remove();
  const cur = M.seasons.find(s => s.isCurrent && s.champion == null);
  res.innerHTML = helperHtml(M, { place: false, live: !!cur });
  bindHelper(res, M, q => {
    const input = document.getElementById('search-q'); if (input) input.value = q;
    res.innerHTML = runQuery(q);
    // Stays above the results (they redraw while odds are worked out) until the helper is opened again.
    let back = document.getElementById('sh-back');
    if (!back) { back = document.createElement('button'); back.type = 'button'; back.id = 'sh-back'; back.className = 'btn ghost sm'; back.style.marginBottom = '12px';
      back.textContent = '← Every search'; back.addEventListener('click', openHelper); res.parentNode.insertBefore(back, res); }
    res.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  res.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function bindSearch() {
  document.querySelectorAll('form[data-search]').forEach(f => f.addEventListener('submit', e => {
    e.preventDefault();
    const q = f.q.value;
    if (location.hash !== PX + 'search') { lastQuery = q; try { sessionStorage.setItem(qKey(), q); } catch (err) { /* ignore */ } location.hash = PX.slice(1) + 'search'; return; }
    document.getElementById('results').innerHTML = runQuery(q);
  }));
  const sh = document.getElementById('sh-open');
  if (sh) sh.addEventListener('click', openHelper);
  document.querySelectorAll('.chip.ex').forEach(b => b.addEventListener('click', () => {
    const input = document.getElementById('search-q');
    input.value = b.dataset.q;
    document.getElementById('results').innerHTML = runQuery(b.dataset.q);
  }));
}

// ---------- start screen ----------
const RECENT_KEY = 'hof-recent';
const readRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; } };
function remember(entry) {
  try {
    const list = readRecent().filter(x => x.id !== entry.id);
    list.unshift(entry);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  } catch (e) { /* storage blocked */ }
}
const leagueHref = (id, u) => '?league=' + encodeURIComponent(id) + (u ? '&u=' + encodeURIComponent(u) : '') + '#all';
const fmtLabel = l => l.teams + '-team ' + (l.superflex ? 'superflex ' : '') + l.format;

function viewStart() {
  let saved = '';
  try { saved = localStorage.getItem('hof-user') || ''; } catch (e) { /* ignore */ }
  const recent = readRecent();
  return section(`<div class="eyebrow">${MARK} ${esc(CONFIG.appName)}</div>
    <h1>Your league's hall of fame. <span class="soft">Every title, record and trade, live from Sleeper.</span></h1>
    <form class="search" id="user-form" autocomplete="off"><label class="sr" for="username">Sleeper username</label>
      <input id="username" name="username" type="text" autocapitalize="none" spellcheck="false" enterkeyhint="go" placeholder="Your Sleeper username" value="${esc(saved)}">
      <button type="submit" class="go">Find leagues</button></form>
    <p class="note" style="margin:0" id="user-status">Usernames are public on Sleeper, so no password or sign-in is needed.</p>
    ${recent.length ? `<div class="stack" style="gap:8px;padding-top:6px"><span class="note">Recently opened</span><div class="chips">${recent.map(r => `<a class="chip" style="text-decoration:none" href="${leagueHref(r.id, r.u)}">${esc(r.name)}</a>`).join('')}</div></div>` : ''}`, 'hero') +
    section(`<div id="league-list"><p class="lead">Enter a username to see that account's leagues from this season and last. Pick one to open its hall of fame. Every page has a link you can share with the league.</p></div>`);
}

async function showLeagues(username) {
  const $list = document.getElementById('league-list');
  const $status = document.getElementById('user-status');
  $status.textContent = 'Looking up ' + username + '…';
  try {
    const user = await lookupUser(username);
    if (!user || !user.user_id) { $status.textContent = `No Sleeper account named "${username}". Check the spelling and try again.`; $list.innerHTML = ''; return; }
    try { localStorage.setItem('hof-user', user.username || username); } catch (e) { /* ignore */ }
    const state = await nflState();
    const leagues = await userLeagues(user.user_id, state.season);
    $status.textContent = (user.display_name || username) + ' · ' + leagues.length + ' league' + (leagues.length === 1 ? '' : 's');
    if (!leagues.length) { $list.innerHTML = `<p class="lead">No football leagues for ${esc(user.display_name || username)} in ${state.season} or ${Number(state.season) - 1}.</p>`; return; }
    const u = user.username || username;
    $list.innerHTML = `<h2>Pick a league</h2><div class="rows">${leagues.map(l => `<a class="row" data-league="${esc(l.id)}" data-name="${esc(l.name)}" href="${leagueHref(l.id, u)}" style="grid-template-columns:minmax(0,1fr) auto">
      <span class="stack"><span class="name">${esc(l.name)}</span><span class="sub">${l.season} · ${esc(fmtLabel(l))}${l.status === 'in_season' ? ' · in season' : l.status === 'complete' ? ' · complete' : ''}</span></span>
      <span class="note">Open →</span></a>`).join('')}</div>`;
    $list.querySelectorAll('a[data-league]').forEach(a => a.addEventListener('click', () => remember({ id: a.dataset.league, name: a.dataset.name, u })));
  } catch (e) {
    $status.textContent = "Couldn't reach Sleeper. Check your connection and try again.";
  }
}

function bindStart() {
  const f = document.getElementById('user-form');
  f.addEventListener('submit', e => { e.preventDefault(); const v = f.username.value.trim(); if (v) showLeagues(v); });
  if (f.username.value.trim()) showLeagues(f.username.value.trim());
}

// ---------- routing ----------
function parse(h) {
  if (/^s\d{4}$/.test(h) && seasonOf(h.slice(1))) return { view: 'season', season: h.slice(1) };
  if (h.indexOf('m-') === 0) { const p = h.slice(2).split('@'); return { view: 'manager', id: p[0], season: p[1] || null }; }
  if (h.indexOf('p-') === 0) return { view: 'player', pid: h.slice(2) };
  if (h === 'recap' || h.indexOf('recap@') === 0) { const p = h.split('@'); return { view: 'recap', season: p[1] || null, week: p[2] ? Number(p[2]) : null }; }
  if (h === 'search') return { view: 'search' };
  if (h === 'awards') return { view: 'awards' };
  if (h === 'matchups' || h.indexOf('matchups@') === 0) { const p = h.split('@'); return { view: 'matchups', season: p[1] || null, week: p[2] ? Number(p[2]) : null, mid: p[3] ? Number(p[3]) : null }; }
  if (h === 'playoffs') return { view: 'playoffs' };
  if (h === 'records') return { view: 'records' };
  if (h === 'drafts' || h.indexOf('drafts@') === 0) return { view: 'drafts', season: h.split('@')[1] || null };
  if (h === 'vs') return { view: 'compare', a: null, b: null };
  if (h.indexOf('vs-') === 0) { const p = h.slice(3).split('~'); return { view: 'compare', a: p[0], b: p[1] }; }
  return { view: 'all' };
}

function describe(m, lg) {
  const cur = m.seasons[0];
  if (!cur) return lg.name;
  const sf = cur.slots && cur.slots.indexOf('SUPER_FLEX') >= 0 ? 'superflex ' : '';
  return cur.rids.length + '-team ' + sf + lg.format;
}

let lastRoute = '';
function render() {
  const rest = decodeURIComponent(location.hash.replace(/^#/, ''));
  const route = parse(rest);
  const suffix = ' · ' + LG.name + ' Hall of Fame';
  stopLive();
  renderTabs(route);
  if (route.view === 'season') {
    const S = seasonOf(route.season);
    const v = viewSeason(S);
    $app.innerHTML = v.html;
    bindPowerLegend(S, v.defaultHL);
    if (v.liveWeek && v.liveWeek > S.scoredThrough) { startLive(S, v.liveWeek); runWinChances(S, v.liveWeek); }
    document.title = S.season + suffix;
  } else if (route.view === 'player') {
    $app.innerHTML = viewPlayer(route.pid);
    document.title = M.playerName(route.pid) + suffix;
  } else if (route.view === 'recap') {
    $app.innerHTML = viewRecap(route.season, route.week);
    document.title = 'Weekly recap' + suffix;
  } else if (route.view === 'manager') {
    $app.innerHTML = viewManager(route.id, route.season);
    document.title = M.nameOf(route.id) + suffix;
  } else if (route.view === 'search') {
    $app.innerHTML = viewSearch();
    bindSearch();
    document.title = 'Stat search' + suffix;
  } else if (route.view === 'drafts') {
    $app.innerHTML = LG.format === 'dynasty' && M.dynDrafts && M.dynDrafts.length ? viewDynDrafts(route.season) : viewDrafts(route.season);
    document.title = 'Drafts' + suffix;
  } else if (route.view === 'playoffs') {
    $app.innerHTML = viewPlayoffs();
    document.title = 'Playoffs' + suffix;
  } else if (route.view === 'matchups') {
    $app.innerHTML = viewMatchups(route.season, route.week);
    if (route.week) setTimeout(() => {
      // Arrived from a matchup pop-up: open that week and point at the game.
      const sel = route.mid ? `[data-matchup="${route.season}:${route.week}:${route.mid}"]` : `details[data-week="${route.week}"]`;
      const el = document.querySelector(sel);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      if (route.mid) el.classList.add('flash');
    }, 0);
    document.title = 'Matchup history' + suffix;
  } else if (route.view === 'awards') {
    $app.innerHTML = viewAwards();
    document.title = 'Awards' + suffix;
  } else if (route.view === 'records') {
    $app.innerHTML = viewRecords();
    document.title = 'Records' + suffix;
  } else if (route.view === 'compare') {
    $app.innerHTML = viewCompare(route.a, route.b);
    bindCompare();
    document.title = 'Compare' + suffix;
  } else {
    $app.innerHTML = viewAll();
    bindSearch();
    document.title = LG.name + ' Hall of Fame';
  }
  const key = location.hash.split('@')[0];
  if (key !== lastRoute) { window.scrollTo(0, 0); lastRoute = key; }
}

// ---------- refresh button ----------
const $refresh = document.getElementById('refresh');
function setRefresh(state) {
  if (!$refresh) return;
  const label = $refresh.querySelector('.refresh-label');
  $refresh.hidden = false;
  $refresh.disabled = state === 'busy';
  $refresh.classList.toggle('spin', state === 'busy');
  label.textContent = state === 'busy' ? 'Refreshing…' : state === 'error' ? 'Try again' : 'Refresh';
  $refresh.title = state === 'done' ? 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' · pull everything from Sleeper again' : 'Pull everything from Sleeper again';
}

async function start() {
  const leagueId = params.get('league');
  const username = params.get('u') || '';
  if (!leagueId) {
    document.body.classList.add('start');
    $leagues.innerHTML = '';
    document.getElementById('meta').textContent = 'Any Sleeper league';
    document.title = CONFIG.appName;
    $app.innerHTML = viewStart();
    bindStart();
    return;
  }
  const $status = document.getElementById('status');
  try {
    const info = await leagueInfo(leagueId);
    if (!info) throw new Error('Sleeper has no league with that ID.');
    LG = { key: 'main', name: info.name, leagueId, username, format: info.format };
    if ($status) $status.textContent = 'Loading ' + info.name + ' from Sleeper…';
    const data = await loadAll(LG, msg => { const el = document.getElementById('status'); if (el) el.textContent = msg; });
    M = buildModel(data, LG.format);
    M.px = PX;
    M.league = LG;
    LG.name = (data.seasons[0] && data.seasons[0].name) || info.name;
    remember({ id: leagueId, name: LG.name, u: username });
    document.getElementById('meta').textContent = describe(M, LG);
    $leagues.className = 'league-bar';
    $leagues.innerHTML = `<span class="league-name">${esc(LG.name)}</span><a class="switch" href="./">Switch league</a>`;
    window.addEventListener('hashchange', render);
    render();
    setRefresh('idle');
    if ($refresh) $refresh.addEventListener('click', async () => {
      setRefresh('busy');
      await clearSavedSeasons();
      const y = window.scrollY;
      try {
        const fresh = await loadAll(LG, () => {});
        M = buildModel(fresh, LG.format);
        M.px = PX;
        M.league = LG;
        document.getElementById('meta').textContent = describe(M, LG);
        render();
        window.scrollTo(0, y);
        setRefresh('done');
      } catch (err) { setRefresh('error'); }
    });
  } catch (e) {
    $app.innerHTML = `<div class="wrap status err">Couldn't load that league from Sleeper. Check the link, or <a href="./">pick a league again</a>.<br><span class="note">${esc(e.message)}</span></div>`;
  }
}
start();
