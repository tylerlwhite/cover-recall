// Cover Recall: clean-up tab (suggestions, review, apply via Spotify or by hand)
{
const C = window.Core;
const $ = id => document.getElementById(id);
const CR = () => window.CR;
const esc = s => CR().esc(s);
const LIKED = 'Liked Songs';
const REDIRECT = location.origin + location.pathname;
const SCOPES = 'user-library-read user-library-modify user-follow-modify playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public';
const store = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} } };

let A = null;            // analysis result
let open = new Set(['albums']);

// ---------- analysis ----------
function analyze() {
  const cr = CR(); if (!cr || !cr.tracks.length) return;
  A = C.analyze(cr.tracks, cr.lists, { hasHistory: !!cr.history, historyFirst: cr.history && cr.history.first });
  render();
}
window.addEventListener('cr:library', analyze);

// ---------- plan ----------
function plan() {
  const unlike = new Map(), plRemove = new Map(), plReadd = new Map(), del = new Set(), merges = [];
  const addTo = (m, k, t) => { if (!m.has(k)) m.set(k, new Map()); m.get(k).set(t.id, t); };
  if (!A) return { unlike, plRemove, plReadd, del, merges, count: 0 };
  for (const g of A.albums) for (const x of g.tracks) if (x.remove) unlike.set(x.t.id, x.t);
  for (const g of A.dupes) for (const x of g.tracks) if (x.remove) unlike.set(x.t.id, x.t);
  for (const x of A.skipped) if (x.remove) unlike.set(x.t.id, x.t);
  for (const x of A.stale) if (x.remove) unlike.set(x.t.id, x.t);
  for (const p of A.inPlaylist) {
    for (const x of p.copies) if (x.remove) { addTo(plRemove, p.list, x.t); addTo(plReadd, p.list, x.t); }
    for (const g of p.versions) for (const x of g.tracks) if (x.remove) addTo(plRemove, p.list, x.t);
  }
  for (const p of A.playlists) if (p.remove) { if (p.kind === 'overlap') merges.push(p); else del.add(p.list); }
  for (const m of merges) del.delete(m.list);
  for (const l of [...del, ...merges.map(m => m.list)]) { plRemove.delete(l); plReadd.delete(l); }
  const count = unlike.size + [...plRemove.values()].reduce((s, m) => s + m.size, 0) + del.size + merges.length;
  return { unlike, plRemove, plReadd, del, merges, count };
}

// ---------- render ----------
const thumb = t => t.img ? `<img src="${esc(t.img)}" alt="" loading="lazy">` : `<span class="pli">♪</span>`;
const trackLine = (t, extra = '') => `<span class="tl">${thumb(t)}<span><b>${esc(t.name)}</b><small>${esc(t.artist)} · ${esc(t.album)}${extra ? ' · ' + esc(extra) : ''}</small></span></span>`;
const cb = (id, on, label) => `<label class="ck"><input type="checkbox" data-k="${esc(id)}" ${on ? 'checked' : ''}><span class="sr">${esc(label)}</span></label>`;
function section(key, title, intro, body, n, picked) {
  const isOpen = open.has(key);
  return `<section class="cs${n ? '' : ' none'}"><button type="button" class="ch" data-open="${key}" aria-expanded="${isOpen}"><span><b>${esc(title)}</b><small>${esc(intro)}</small></span><span class="cn">${n ? `${picked} of ${n} selected` : 'Nothing found'}</span></button>${isOpen && n ? `<div class="cb">${body}</div>` : ''}</section>`;
}
function render() {
  const root = $('cleanList'); if (!root || !A) return;
  const cr = CR(), parts = [];
  // whole albums
  const albN = A.albums.reduce((s, g) => s + g.tracks.length, 0), albP = A.albums.reduce((s, g) => s + g.tracks.filter(x => x.remove).length, 0);
  parts.push(section('albums', 'Whole albums you liked at once', 'Runs of 4+ songs from one album saved within minutes of each other, usually from when liking an album liked every song. Songs you also put in a playlist (or play a lot) are kept.',
    A.albums.map((g, gi) => `<div class="grp"><div class="gh">${thumb(g.tracks[0].t)}<span><b>${esc(g.album)}</b><small>${esc(g.artist)} · ${g.tracks.length} songs liked ${esc(C.fmtMonth(g.when))}</small></span><span class="gb"><button type="button" class="mini" data-all="albums:${gi}:1">All</button><button type="button" class="mini" data-all="albums:${gi}:0">None</button></span></div>
      <ul>${g.tracks.map((x, i) => `<li>${cb(`albums:${gi}:${i}`, x.remove, 'Remove ' + x.t.name)}${trackLine(x.t, x.reason ? 'keep: ' + x.reason : '')}</li>`).join('')}</ul></div>`).join(''), albN, albP));
  // duplicates
  const dN = A.dupes.reduce((s, g) => s + g.tracks.length, 0), dP = A.dupes.reduce((s, g) => s + g.tracks.filter(x => x.remove).length, 0);
  parts.push(section('dupes', 'Duplicate songs in Liked Songs', 'The same song liked more than once: single and album versions, remasters, deluxe editions. Keeps the one you play most (or that is in your playlists).',
    A.dupes.map((g, gi) => `<div class="grp"><div class="keep">Keeping ${trackLine(g.keep, g.keep.h ? `played ${g.keep.h.p}×` : '')}</div><ul>${g.tracks.map((x, i) => `<li>${cb(`dupes:${gi}:${i}`, x.remove, 'Remove ' + x.t.name)}${trackLine(x.t, x.t.h ? `played ${x.t.h.p}×` : '')}</li>`).join('')}</ul></div>`).join(''), dN, dP));
  // inside playlists
  const pN = A.inPlaylist.reduce((s, p) => s + p.copies.length + p.versions.reduce((a, g) => a + g.tracks.length, 0), 0);
  const pP = A.inPlaylist.reduce((s, p) => s + p.copies.filter(x => x.remove).length + p.versions.reduce((a, g) => a + g.tracks.filter(x => x.remove).length, 0), 0);
  parts.push(section('inpl', 'Duplicates inside playlists', 'The same song added to one playlist more than once, or two versions of it.',
    A.inPlaylist.map((p, pi) => `<div class="grp"><div class="gh"><span><b>${esc(p.list)}</b></span></div><ul>${p.copies.map((x, i) => `<li>${cb(`inpl:${pi}:c${i}`, x.remove, 'Fix ' + x.t.name)}${trackLine(x.t, `in here ${x.n} times → keep one`)}</li>`).join('')}${p.versions.map((g, vi) => g.tracks.map((x, i) => `<li>${cb(`inpl:${pi}:v${vi}:${i}`, x.remove, 'Remove ' + x.t.name)}${trackLine(x.t, `another version of “${g.keep.name}” (${g.keep.album})`)}</li>`).join('')).join('')}</ul></div>`).join(''), pN, pP));
  // listening based
  if (cr.history) {
    parts.push(section('skipped', 'Songs you almost always skip', 'Liked songs you skipped in most of their last plays. Not pre-selected if they are in a playlist.',
      `<div class="gb top"><button type="button" class="mini" data-all="skipped:x:1">All</button><button type="button" class="mini" data-all="skipped:x:0">None</button></div><ul>${A.skipped.map((x, i) => `<li>${cb(`skipped:${i}`, x.remove, 'Remove ' + x.t.name)}${trackLine(x.t, x.note)}</li>`).join('')}</ul>`, A.skipped.length, A.skipped.filter(x => x.remove).length));
    parts.push(section('stale', "Liked songs you haven't played in years", 'Nothing pre-selected: some of these are old favourites. Tick the ones you are done with.',
      `<div class="gb top"><button type="button" class="mini" data-all="stale:x:1">All</button><button type="button" class="mini" data-all="stale:x:0">None</button></div><ul>${A.stale.slice(0, 400).map((x, i) => `<li>${cb(`stale:${i}`, x.remove, 'Remove ' + x.t.name)}${trackLine(x.t, x.note)}</li>`).join('')}</ul>${A.stale.length > 400 ? `<p class="hint">Showing the 400 longest-unplayed of ${A.stale.length}.</p>` : ''}`, A.stale.length, A.stale.filter(x => x.remove).length));
  }
  // playlists
  parts.push(section('playlists', 'Playlists to tidy', 'Empty, tiny, and long-untouched playlists, plus pairs that mostly overlap. Merging adds the missing songs to the bigger playlist, then deletes the smaller one.',
    `<ul>${A.playlists.map((p, i) => `<li>${cb(`playlists:${i}`, p.remove, (p.kind === 'overlap' ? 'Merge ' : 'Delete ') + p.list)}<span class="tl"><span class="pli">${p.kind === 'overlap' ? '⇢' : '♫'}</span><span><b>${p.kind === 'overlap' ? `Merge “${esc(p.list)}” into “${esc(p.into)}”` : `Delete “${esc(p.list)}”`}</b><small>${esc(p.note)}</small></span></span></li>`).join('')}</ul>`, A.playlists.length, A.playlists.filter(p => p.remove).length));
  root.innerHTML = parts.join('');
  $('histBox').classList.toggle('hide', !!cr.history);
  if (cr.history) $('histDone').textContent = `Listening history loaded: ${cr.history.n.toLocaleString()} plays from ${C.fmtMonth(cr.history.first)} to ${C.fmtMonth(cr.history.last)}.`;
  $('histDone').classList.toggle('hide', !cr.history);
  bar();
}
function bar() {
  const p = plan(), b = $('cleanBar');
  const plN = [...p.plRemove.values()].reduce((s, m) => s + m.size, 0);
  const bits = [p.unlike.size && `unlike ${p.unlike.size} song${p.unlike.size > 1 ? 's' : ''}`, plN && `fix ${plN} playlist entr${plN > 1 ? 'ies' : 'y'}`, p.merges.length && `merge ${p.merges.length} playlist${p.merges.length > 1 ? 's' : ''}`, p.del.size && `delete ${p.del.size} playlist${p.del.size > 1 ? 's' : ''}`].filter(Boolean);
  b.classList.toggle('hide', !p.count);
  $('cleanSum').textContent = bits.length ? 'Selected: ' + bits.join(', ') : '';
}
function item(k) {
  const [sec, a, b, c] = k.split(':');
  if (sec === 'albums') return A.albums[+a].tracks[+b];
  if (sec === 'dupes') return A.dupes[+a].tracks[+b];
  if (sec === 'skipped') return A.skipped[+a];
  if (sec === 'stale') return A.stale[+a];
  if (sec === 'playlists') return A.playlists[+a];
  if (sec === 'inpl') { const p = A.inPlaylist[+a]; return b[0] === 'c' ? p.copies[+b.slice(1)] : p.versions[+b.slice(1)].tracks[+c]; }
}
document.addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.k; if (k && A) { item(k).remove = e.target.checked; const y = window.scrollY; render(); window.scrollTo(0, y); const el = document.querySelector(`[data-k="${CSS.escape(k)}"]`); el && el.focus({ preventScroll: true }); } });
document.addEventListener('click', e => {
  const o = e.target.closest('[data-open]'); if (o && A) { const k = o.dataset.open; open.has(k) ? open.delete(k) : open.add(k); render(); return; }
  const all = e.target.closest('[data-all]'); if (all && A) {
    const [sec, gi, v] = all.dataset.all.split(':'), on = v === '1';
    const arr = sec === 'albums' ? A.albums[+gi].tracks : sec === 'skipped' ? A.skipped : A.stale;
    arr.forEach(x => x.remove = on); render();
  }
});

// ---------- Spotify connection (your own developer app, PKCE) ----------
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function connect() {
  const id = $('clientId').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(id)) { $('spMsg').textContent = 'That doesn\'t look like a Client ID: it should be 32 letters and numbers, from your app\'s settings page.'; return; }
  store.set('cr_client', id);
  const verifier = rand(64), state = rand(16);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('cr_pkce', JSON.stringify({ verifier, state }));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({ client_id: id, response_type: 'code', redirect_uri: REDIRECT, code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state });
}
async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'Spotify login failed (' + r.status + ')');
  const tok = { access: j.access_token, refresh: j.refresh_token || (store.get('cr_tok') || {}).refresh, exp: Date.now() + (j.expires_in - 60) * 1000 };
  store.set('cr_tok', tok); return tok;
}
async function finishLogin() {
  const q = new URLSearchParams(location.search); if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', location.pathname + '#clean');
  if (q.get('error')) { $('spMsg').textContent = 'Spotify login was cancelled (' + q.get('error') + ').'; return; }
  const pk = JSON.parse(sessionStorage.getItem('cr_pkce') || '{}'); sessionStorage.removeItem('cr_pkce');
  if (!pk.verifier || pk.state !== q.get('state')) { $('spMsg').textContent = 'That login link had expired. Press Connect again.'; return; }
  try { await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, client_id: store.get('cr_client'), code_verifier: pk.verifier }); await whoami(); }
  catch (e) { $('spMsg').textContent = e.message + '. Check that the Redirect URI in your Spotify app is exactly ' + REDIRECT; }
}
async function token() {
  let t = store.get('cr_tok'); if (!t) throw new Error('Not connected to Spotify');
  if (Date.now() > t.exp) t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: store.get('cr_client') });
  return t.access;
}
async function api(method, path, body, tries = 0) {
  const r = await fetch('https://api.spotify.com/v1' + path, { method, headers: { Authorization: 'Bearer ' + await token(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 429 && tries < 5) { const s = +(r.headers.get('Retry-After') || 2); await new Promise(res => setTimeout(res, Math.min(s, 60) * 1000 + 250)); return api(method, path, body, tries + 1); }
  if (r.status === 401 && tries < 1) { const t = store.get('cr_tok'); if (t) { t.exp = 0; store.set('cr_tok', t); } return api(method, path, body, tries + 1); }
  const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw new Error(`${method} ${path.split('?')[0]}: ${(j && j.error && (j.error.message || j.error)) || r.status}`);
  return j;
}
let me = null;
async function whoami() {
  try { me = await api('GET', '/me'); } catch (e) { me = null; $('spMsg').textContent = e.message.includes('403') ? 'Spotify refused: in your app\'s settings, add your Spotify email under User Management, and make sure the account owner has Premium.' : e.message; }
  renderConn();
}
function renderConn() {
  const has = !!store.get('cr_tok') && me;
  $('spSetup').classList.toggle('hide', !!has); $('spOn').classList.toggle('hide', !has);
  if (has) $('spWho').textContent = `Connected to Spotify as ${me.display_name || me.id}.`;
  $('redirectUri').textContent = REDIRECT;
  const id = store.get('cr_client'); if (id && !$('clientId').value) $('clientId').value = id;
  $('applyBtn').textContent = has ? 'Apply in Spotify…' : 'Review and apply…';
}

// ---------- apply ----------
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
function log(msg, cls = '') { const li = document.createElement('li'); li.className = cls; li.textContent = msg; $('applyLog').appendChild(li); li.scrollIntoView({ block: 'nearest' }); }
function openApply() {
  const p = plan(); if (!p.count) return;
  const connected = !!(store.get('cr_tok') && me);
  const lines = [];
  if (p.unlike.size) lines.push(`Remove <b>${p.unlike.size}</b> songs from Liked Songs`);
  for (const [l, m] of p.plRemove) lines.push(`Fix <b>${m.size}</b> entr${m.size > 1 ? 'ies' : 'y'} in “${esc(l)}”`);
  for (const m of p.merges) lines.push(`Merge “${esc(m.list)}” into “${esc(m.into)}”, then delete “${esc(m.list)}”`);
  for (const d of p.del) lines.push(`Delete playlist “${esc(d)}”`);
  $('applyList').innerHTML = lines.map(l => `<li>${l}</li>`).join('');
  $('applyLog').innerHTML = ''; $('applyGo').disabled = false; $('applyGo').textContent = 'Apply in Spotify';
  $('applyAuto').classList.toggle('hide', !connected); $('applyManual').classList.toggle('hide', connected);
  if (!connected) $('manualSteps').innerHTML = manualSteps(p);
  $('applyDlg').classList.remove('hide'); $('applyDlg').querySelector('h2').focus();
}
function manualSteps(p) {
  const s = [];
  if (p.unlike.size) s.push(`<li><b>Unlike ${p.unlike.size} songs.</b> Press <button type="button" class="mini" data-copy="unlike">Copy song links</button>. In the Spotify desktop app, make a new playlist called “To unlike”, click into its empty song list and paste (⌘V / Ctrl+V). Then select all (⌘A / Ctrl+A), right-click and choose “Remove from your Liked Songs”. Delete the “To unlike” playlist when you are done.</li>`);
  for (const [l, m] of p.plRemove) s.push(`<li><b>In “${esc(l)}”</b>, remove: ${[...m.values()].map(t => esc(t.name)).join(', ')}${p.plReadd.has(l) ? ' (for songs listed twice, remove one copy)' : ''}.</li>`);
  for (const m of p.merges) s.push(`<li><b>Merge “${esc(m.list)}” into “${esc(m.into)}”:</b> open “${esc(m.list)}”, select all, right-click → Add to playlist → “${esc(m.into)}” (if Spotify asks about songs already there, skip them). Then delete “${esc(m.list)}”.</li>`);
  for (const d of p.del) s.push(`<li><b>Delete “${esc(d)}”</b>: right-click it in Your Library → Delete.</li>`);
  return s.join('');
}
document.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]'); if (!c) return;
  const p = plan(); const links = [...p.unlike.values()].map(t => t.url || ('https://open.spotify.com/track/' + t.id.split(':').pop())).join('\n');
  try { await navigator.clipboard.writeText(links); c.textContent = `Copied ${p.unlike.size} links`; } catch { $('copyFallback').value = links; $('copyFallback').classList.remove('hide'); $('copyFallback').select(); }
});

async function applyAuto() {
  const p = plan(); $('applyGo').disabled = true; $('applyClose').disabled = true;
  const cr = CR(); const done = { unlike: [], pl: new Map(), del: [], merged: [] }; let errors = 0;
  try {
    log('Reading your playlists from Spotify…');
    const mine = []; let url = '/me/playlists?limit=50';
    while (url) { const j = await api('GET', url); mine.push(...j.items.filter(Boolean)); url = j.next ? j.next.replace('https://api.spotify.com/v1', '') : null; }
    const byName = new Map(); for (const pl of mine) { const k = pl.name; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(pl); }
    const find = name => { const c = byName.get(name) || byName.get(name.replace(/_/g, ' ')) || []; if (c.length === 1) return c[0]; log(c.length ? `Skipped “${name}”: you have ${c.length} playlists with that name.` : `Skipped “${name}”: couldn't find it in your Spotify account.`, 'warn'); errors++; return null; };
    // 1. backup
    const backupUris = [...new Set([...p.unlike.values(), ...[...p.plRemove.values()].flatMap(m => [...m.values()])].map(t => t.id).filter(id => id.startsWith('spotify:track:')))];
    if (backupUris.length) {
      const d = new Date(), name = `Cover Recall backup ${d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
      const pl = await api('POST', '/me/playlists', { name, public: false, description: 'Songs removed by a Cover Recall clean-up. Like any of them again to restore.' });
      for (const ch of chunks(backupUris, 100)) await api('POST', `/playlists/${pl.id}/items`, { uris: ch });
      log(`Saved a backup playlist “${name}” with ${backupUris.length} songs.`, 'ok');
    }
    // 2. unlike
    const un = [...p.unlike.keys()].filter(id => /^spotify:(track|album):/.test(id));
    let n = 0;
    for (const ch of chunks(un, 40)) { await api('DELETE', '/me/library?uris=' + encodeURIComponent(ch.join(','))); done.unlike.push(...ch); n += ch.length; $('applyProg').textContent = `Unliked ${n} of ${un.length}`; }
    if (un.length) log(`Removed ${un.length} songs from Liked Songs.`, 'ok');
    // 3. playlist fixes
    for (const [name, m] of p.plRemove) {
      const pl = find(name); if (!pl) continue;
      const uris = [...m.keys()].filter(id => id.startsWith('spotify:'));
      for (const ch of chunks(uris, 100)) await api('DELETE', `/playlists/${pl.id}/items`, { items: ch.map(uri => ({ uri })) });
      const back = [...(p.plReadd.get(name) || new Map()).keys()];
      for (const ch of chunks(back, 100)) await api('POST', `/playlists/${pl.id}/items`, { uris: ch });
      done.pl.set(name, uris.filter(u => !back.includes(u)));
      log(`Fixed ${uris.length} entr${uris.length === 1 ? 'y' : 'ies'} in “${name}”${back.length ? ` (songs that were listed twice are now listed once, at the end)` : ''}.`, 'ok');
    }
    // 4. merges
    for (const m of p.merges) {
      const from = find(m.list), into = find(m.into); if (!from || !into) continue;
      const have = new Set(cr.tracks.filter(t => t.lists.includes(m.into)).map(t => t.id));
      const add = cr.tracks.filter(t => t.lists.includes(m.list) && !have.has(t.id) && t.id.startsWith('spotify:track:')).map(t => t.id);
      for (const ch of chunks(add, 100)) await api('POST', `/playlists/${into.id}/items`, { uris: ch });
      await api('DELETE', '/me/library?uris=' + encodeURIComponent('spotify:playlist:' + from.id));
      done.merged.push([m.list, m.into, add]); log(`Merged “${m.list}” into “${m.into}” (${add.length} new songs) and deleted “${m.list}”.`, 'ok');
    }
    // 5. deletes
    for (const name of p.del) {
      const pl = find(name); if (!pl) continue;
      await api('DELETE', '/me/library?uris=' + encodeURIComponent('spotify:playlist:' + pl.id));
      done.del.push(name); log(`Deleted “${name}”.`, 'ok');
    }
    log(errors ? 'Finished, with some items skipped (see above).' : 'All done.', errors ? 'warn' : 'ok');
  } catch (err) { log('Stopped: ' + err.message, 'err'); log('Everything listed above as done really happened; the rest did not. You can run it again.', 'warn'); }
  // update the local library to match
  cr.removeFromList(done.unlike, LIKED);
  for (const [name, ids] of done.pl) cr.removeFromList(ids, name);
  for (const [from, into, add] of done.merged) { cr.addToList(add, into); cr.dropList(from); }
  for (const name of done.del) cr.dropList(name);
  await cr.saveTracks(); cr.updateStatus(); cr.render(); analyze();
  $('applyProg').textContent = ''; $('applyClose').disabled = false; $('applyGo').textContent = 'Done';
}

// ---------- wiring ----------
$('spConnect').addEventListener('click', connect);
$('spOff').addEventListener('click', () => { store.set('cr_tok', null); me = null; renderConn(); });
$('copyRedirect').addEventListener('click', async e => { try { await navigator.clipboard.writeText(REDIRECT); e.target.textContent = 'Copied'; } catch {} });
$('applyBtn').addEventListener('click', openApply);
$('applyGo').addEventListener('click', applyAuto);
$('applyClose').addEventListener('click', () => $('applyDlg').classList.add('hide'));
$('applyDlg').addEventListener('keydown', e => { if (e.key === 'Escape' && !$('applyClose').disabled) $('applyDlg').classList.add('hide'); });
$('histPick').addEventListener('click', () => $('file').click());
// tabs
function tab(name) {
  const clean = name === 'clean';
  $('search').classList.toggle('hide', clean); $('cleanup').classList.toggle('hide', !clean);
  $('tabFind').setAttribute('aria-selected', !clean); $('tabClean').setAttribute('aria-selected', clean);
  if (clean && !A) analyze();
}
$('tabFind').addEventListener('click', () => { history.replaceState(null, '', location.pathname); tab('find'); });
$('tabClean').addEventListener('click', () => { history.replaceState(null, '', location.pathname + '#clean'); tab('clean'); });
window.addEventListener('cr:library', () => { $('tabs').classList.remove('hide'); tab(location.hash === '#clean' ? 'clean' : 'find'); });
renderConn();
finishLogin().then(() => { if (store.get('cr_tok') && !me) whoami(); });
}
