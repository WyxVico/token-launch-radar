'use strict';
// Token Launch Radar dashboard: renders window.RADAR (written by main.ts to
// ../data.js), filters and sorts the board in the page, and opens a detail
// drawer per protocol with the model breakdown and its six-step farm plan.
// No network, no framework. State can be deep-linked through the hash, e.g.
// #cat=Dexs&verdict=Farm+now or #detail=some-slug.

const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function money(x) {
  if (x >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
  if (x >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
  if (x >= 1e3) return '$' + (x / 1e3).toFixed(0) + 'K';
  return '$' + Math.round(x);
}
const pct = (x) => (x === null ? '—' : (x >= 0 ? '+' : '') + x.toFixed(1) + '%');
const ageText = (d) => (d === null ? 'unknown' : d < 60 ? d + 'd' : (d / 365).toFixed(1) + 'y');
const badgeClass = (v) => 'badge v-' + v.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-for-now$/, '');

const maxImplied = Math.max(...R.rows.map((r) => r.implied_value_usd));

// Header stats: the snapshot, the watchlist floor, and what was set aside.
$('stats').innerHTML = [
  [R.rows.length, 'ranked'],
  [R.watchlist_total + '/' + R.watchlist_total, 'watchlist'],
  [R.live_set_aside, 'live set aside'],
  [R.as_of, 'snapshot'],
].map(([b, s]) => `<div class="stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join('');

$('foot').textContent =
  `Built from the sealed snapshot of ${R.protocols_total} protocols (TVL floor for the watchlist ` +
  `${money(R.floor_usd)}). ${R.candidates} protocols record no token and are not wrappers, staking ` +
  `shells, bridges or exchanges; the board ranks the top ${R.rows.length} by implied value and always ` +
  `includes every watchlist protocol. Global peer multiple ${R.global_multiple}× TVL; ` +
  `${Math.round(R.global_launch_rate * 100)}% of all snapshot protocols record a token. ` +
  `Implied value is an expected value under the stated model, not a forecast that a token will launch.`;

// Category filter options, most common first.
const catCounts = new Map();
for (const r of R.rows) catCounts.set(r.category, (catCounts.get(r.category) || 0) + 1);
for (const [cat, n] of [...catCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
  const opt = document.createElement('option');
  opt.value = cat; opt.textContent = `${cat} (${n})`;
  $('cat').appendChild(opt);
}

const state = { q: '', cat: '', verdict: '', watch: false, sort: 'rank', detail: '' };

function readHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  state.q = params.get('q') || '';
  state.cat = params.get('cat') || '';
  state.verdict = params.get('verdict') || '';
  state.watch = params.get('watch') === '1';
  state.sort = params.get('sort') || 'rank';
  state.detail = params.get('detail') || '';
  $('q').value = state.q; $('cat').value = state.cat;
  $('verdict').value = state.verdict; $('watch').checked = state.watch;
  $('sort').value = state.sort;
}

function writeHash() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.cat) params.set('cat', state.cat);
  if (state.verdict) params.set('verdict', state.verdict);
  if (state.watch) params.set('watch', '1');
  if (state.sort !== 'rank') params.set('sort', state.sort);
  if (state.detail) params.set('detail', state.detail);
  const hash = params.toString();
  history.replaceState(null, '', hash ? '#' + hash : location.pathname + location.search);
}

const SORTS = {
  rank: (a, b) => a.rank - b.rank,
  tvl: (a, b) => b.tvl_usd - a.tvl_usd,
  change: (a, b) => (b.change_7d ?? -Infinity) - (a.change_7d ?? -Infinity),
  prob: (a, b) => b.model.launch_probability - a.model.launch_probability,
  age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
};

function visibleRows() {
  const q = state.q.trim().toLowerCase();
  return R.rows.filter((r) =>
    (!state.cat || r.category === state.cat) &&
    (!state.verdict || r.verdict === state.verdict) &&
    (!state.watch || r.watchlist) &&
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q) ||
      r.chains.some((c) => c.toLowerCase().includes(q))))
    .sort(SORTS[state.sort] || SORTS.rank);
}

function rowHtml(r) {
  const changeCls = r.change_7d === null ? 'flat' : r.change_7d >= 0 ? 'up' : 'down';
  const width = Math.max(2, Math.round(100 * Math.log10(1 + r.implied_value_usd) / Math.log10(1 + maxImplied)));
  return `<tr data-slug="${esc(r.slug)}" class="${r.watchlist ? 'watch' : ''}" tabindex="0">
    <td class="num rank">${r.rank}</td>
    <td class="name">${r.watchlist ? '<span class="star" title="On the watchlist">★</span> ' : ''}${esc(r.name)}
      <span class="slug">${esc(r.slug)} · ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'}</span></td>
    <td class="cat">${esc(r.category)}</td>
    <td class="num">${money(r.tvl_usd)}</td>
    <td class="num ${changeCls}">${pct(r.change_7d)}</td>
    <td class="num">${ageText(r.age_days)}</td>
    <td class="num">${r.model.category_multiple.toFixed(2)}×</td>
    <td class="num">${Math.round(r.model.launch_probability * 100)}%</td>
    <td class="num implied">${money(r.implied_value_usd)}<span class="bar"><i style="width:${width}%"></i></span></td>
    <td><span class="${badgeClass(r.verdict)}">${esc(r.verdict)}</span></td>
  </tr>`;
}

function render() {
  const rows = visibleRows();
  $('rows').innerHTML = rows.map(rowHtml).join('');
  $('empty').hidden = rows.length > 0;
  $('count').textContent = `Showing ${rows.length} of ${R.rows.length} protocols` +
    (state.watch ? ' · watchlist only' : '') +
    (state.cat ? ` · ${state.cat}` : '') +
    (state.verdict ? ` · ${state.verdict}` : '');
  for (const tr of $('rows').querySelectorAll('tr')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.slug));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDetail(tr.dataset.slug); });
  }
}

function factorRow(label, value, max, display) {
  const width = Math.max(2, Math.min(100, Math.round(100 * value / max)));
  return `<div class="factor"><span>${label}</span>
    <div class="track"><i style="width:${width}%"></i></div><b>${display}</b></div>`;
}

function openDetail(slug) {
  const r = R.rows.find((x) => x.slug === slug);
  if (!r) return;
  state.detail = slug; writeHash();
  const m = r.model;
  $('detail').innerHTML = `
    <div class="d-rank">Rank #${r.rank}${r.watchlist ? ' · ★ watchlist' : ' · below the watchlist floor'}</div>
    <h2>${esc(r.name)}</h2>
    <p class="d-sub">${esc(r.category)} · ${esc(r.slug)} · records no token in the ${R.as_of} snapshot</p>
    <div class="d-grid">
      <div class="d-cell"><b>${money(r.implied_value_usd)}</b><span>implied value (expected)</span></div>
      <div class="d-cell"><b>${money(m.gross_value_usd)}</b><span>gross value if it launches</span></div>
      <div class="d-cell"><b>${money(r.tvl_usd)}</b><span>TVL · 7d ${pct(r.change_7d)}</span></div>
      <div class="d-cell"><b>${ageText(r.age_days)}</b><span>without a token${r.listed_at ? ' · since ' + esc(r.listed_at) : ''}</span></div>
    </div>
    <span class="${badgeClass(r.verdict)}">${esc(r.verdict)}</span>
    <h3>Why this value</h3>
    ${factorRow('Category multiple', m.category_multiple, 1.2, m.category_multiple.toFixed(2) + '×')}
    ${factorRow('Growth (7d, damped)', m.growth_factor, 1.6, m.growth_factor.toFixed(2) + '×')}
    ${factorRow('Maturity', m.maturity_factor, 1.3, m.maturity_factor.toFixed(2) + '×')}
    ${factorRow('Chain breadth', m.breadth_factor, 1.4, m.breadth_factor.toFixed(2) + '×')}
    ${factorRow('P(launch)', m.launch_probability, 1, Math.round(m.launch_probability * 100) + '%')}
    <p class="formula">${money(r.tvl_usd)} TVL × ${m.category_multiple.toFixed(2)} peer multiple ` +
    `(${m.category_peers} tokenised ${esc(r.category)} peers in the snapshot) × ${m.growth_factor.toFixed(2)} growth ` +
    `× ${m.maturity_factor.toFixed(2)} maturity × ${m.breadth_factor.toFixed(2)} breadth = ` +
    `${money(m.gross_value_usd)} gross; weighted by a ${Math.round(m.launch_probability * 100)}% launch ` +
    `probability gives the ${money(r.implied_value_usd)} implied value.</p>
    <h3>Chains</h3>
    <div class="chips">${r.chains.map((c) => `<span class="chip">${esc(c)}</span>`).join('') || '<span class="chip">unreported</span>'}</div>
    <h3>Farm plan — six steps</h3>
    <ol class="steps">${r.farm_steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  $('drawer').hidden = false;
  $('scrim').hidden = false;
  $('drawer').scrollTop = 0;
}

function closeDetail() {
  state.detail = ''; writeHash();
  $('drawer').hidden = true;
  $('scrim').hidden = true;
}

$('q').addEventListener('input', (e) => { state.q = e.target.value; writeHash(); render(); });
$('cat').addEventListener('change', (e) => { state.cat = e.target.value; writeHash(); render(); });
$('verdict').addEventListener('change', (e) => { state.verdict = e.target.value; writeHash(); render(); });
$('watch').addEventListener('change', (e) => { state.watch = e.target.checked; writeHash(); render(); });
$('sort').addEventListener('change', (e) => { state.sort = e.target.value; writeHash(); render(); });
for (const th of document.querySelectorAll('th.sortable')) {
  th.addEventListener('click', () => {
    state.sort = th.dataset.sort; $('sort').value = state.sort; writeHash(); render();
  });
}
$('close').addEventListener('click', closeDetail);
$('scrim').addEventListener('click', closeDetail);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });

readHash();
render();
if (state.detail) openDetail(state.detail);
