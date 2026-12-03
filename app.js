// Cover Recall: app (import, storage, model worker, UI)
{
const C = window.Core;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PAGE = 40;

// ---------- storage ----------
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('cover-recall', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('emb'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function idb(store, mode, fn) {
  try { const d = await db(); return await new Promise((res, rej) => { const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); }
  catch (e) { console.warn('storage', e); return undefined; }
}
const kvGet = k => idb('kv', 'readonly', s => s.get(k));
const kvSet = (k, v) => idb('kv', 'readwrite', s => s.put(v, k));
async function embAll() {
  const out = new Map();
  try { const d = await db(); await new Promise((res, rej) => { const t = d.transaction('emb'); const c = t.objectStore('emb').openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { out.set(cur.key, cur.value); cur.continue(); } }; t.oncomplete = res; t.onerror = () => rej(t.error); }); }
  catch (e) { console.warn(e); }
  return out;
}
let embBuf = [];
const embPut = (k, v) => { embBuf.push([k, v]); if (embBuf.length >= 25) embFlush(); };
function embFlush() { const b = embBuf; embBuf = []; if (b.length) idb('emb', 'readwrite', s => { for (const [k, v] of b) s.put(v, k); }); }

// ---------- state ----------
let tracks = [];                 // {id,name,artist,album,albumKey,img,url,albumUrl,added,rel,lists,adds}
const byId = new Map();
const coverEmb = new Map(), coverColor = new Map(), coverFail = new Set(), queued = new Set();
let siblings = new Map(), tracklists = {};
let lists = {};                  // name -> {rows, last}
let history = null;              // aggregated listening history
let clues = C.parseQuery(''), vec = null, simImg = null, shown = PAGE;

// ---------- import ----------
const small = u => (u || '').replace('ab67616d0000b273', 'ab67616d00001e02');
const spotifyUrl = (uri, kind) => { const m = new RegExp(kind + '[:/]([A-Za-z0-9]{22})').exec(uri || ''); return m ? `https://open.spotify.com/${kind}/${m[1]}` : ''; };
const listName = fn => { const b = fn.split('/').pop().replace(/\.(csv|json)$/i, ''); return /^liked$/i.test(b) ? 'Liked Songs' : /^saved_albums$/i.test(b) ? 'Saved albums' : b.replace(/_/g, ' ').trim() || 'Imported'; };
const col = (fields, ...pats) => { for (const p of pats) { const f = fields.find(f => p.test(f)); if (f) return f; } return null; };

function rowsFromCsv(text, list) {
  text = text.replace(/^\uFEFF/, '');
  const p = Papa.parse(text, { header: true, skipEmptyLines: true });
  const F = p.meta.fields || [];
  const cUri = col(F, /^track uri$/i, /track.?uri/i, /^uri$/i, /spotify.?uri/i);
  const cName = col(F, /^track name$/i, /track.?name/i, /^name$/i, /^title$/i);
  const cArt = col(F, /^artist name/i, /^album artist name/i, /artist/i);
  const cAlb = col(F, /^album name$/i, /album.?name/i, /^album$/i);
  const cImg = col(F, /album image url/i, /image/i, /artwork|cover/i);
  const cAUri = col(F, /^album uri$/i);
  const cAdd = col(F, /^added at$/i, /added/i, /date/i);
  const cRel = col(F, /release date/i, /release/i, /year/i);
  const cGen = col(F, /^genres?$/i);
  if (!cUri && !cImg && !cAUri) return null;
  return p.data.map(r => ({ list, name: cName ? r[cName] : '', artist: cArt ? String(r[cArt] || '').replace(/\s*;\s*/g, ', ') : '', album: cAlb ? r[cAlb] : '', img: cImg ? r[cImg] : '', uri: cUri ? r[cUri] : '', albumUri: cAUri ? r[cAUri] : '', added: cAdd ? r[cAdd] : '', rel: cRel ? r[cRel] : '', genres: cGen ? r[cGen] : '' }));
}
function rowsFromJson(text, list) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  const items = Array.isArray(j) ? j : (j.tracks || j.items || []);
  return items.map(t => {
    const tr = t.track && typeof t.track === 'object' ? t.track : t;
    return { list, name: tr.name || tr.track || tr.trackName || tr.master_metadata_track_name || '', artist: tr.artist || tr.artistName || tr.master_metadata_album_artist_name || (tr.artists || []).map(a => a.name).join(', '), album: tr.album?.name || tr.album || tr.albumName || tr.master_metadata_album_album_name || '', img: tr.album?.images?.[0]?.url || '', uri: tr.uri || tr.trackUri || tr.spotify_track_uri || '', albumUri: tr.album?.uri || '', added: t.added_at || '', rel: tr.album?.release_date || '' };
  });
}
let historyAdded = 0;
function readText(name, text) {
  if (/\.json$/i.test(name) || /^\s*[\[{]/.test(text)) {
    let j; try { j = JSON.parse(text); } catch { return null; }
    if (C.historyKind(j)) { history = history || { byUri: {}, byName: {} }; historyAdded += C.addHistory(history, j); return []; }
    if (/StreamingHistory|endsong|Streaming_History/i.test(name)) return [];
    if (!Array.isArray(j) && !j.tracks && !j.items) return /\.json$/i.test(name) ? [] : null; // other files in a Spotify data zip
    return rowsFromJson(text, 'Liked Songs');
  }
  const list = listName(name), r = rowsFromCsv(text, list);
  if (r) { const last = r.reduce((m, x) => Math.max(m, C.parseDateMs(x.added) ?? -Infinity), -Infinity); lists[list] = { rows: r.length, last: isFinite(last) ? last : (lists[list]?.last ?? null) }; }
  return r;
}
async function readFile(f) {
  if (/\.zip$/i.test(f.name) || f.type.includes('zip')) {
    const zip = await JSZip.loadAsync(f); let rows = [];
    const entries = Object.values(zip.files).filter(e => !e.dir && /\.(csv|json)$/i.test(e.name) && !/__MACOSX/.test(e.name));
    let i = 0;
    for (const e of entries) {
      showProg('Reading your export…', ++i / entries.length, e.name.split('/').pop());
      const r = readText(e.name, await e.async('string'));
      if (r) rows = rows.concat(r);
    }
    return rows;
  }
  const r = readText(f.name, await f.text());
  if (!r) throw new Error(`${f.name} doesn't look like a Spotify export.`);
  return r;
}
// Cover art for exports without an image column: Spotify's public oEmbed endpoint, one album at a time,
// paced gently and resumable. Songs stay searchable by text and dates while their covers arrive.
const sleep = ms => new Promise(r => setTimeout(r, ms));
let art = { running: false, done: 0, total: 0, paused: 0 };
async function fetchArt() {
  if (art.running) return;
  const cache = (await kvGet('oembed')) || {};
  const need = new Map();
  for (const t of tracks) if (!t.img && t.url && t.url.includes('/track/')) {
    if (cache[t.albumKey]) { t.img = small(cache[t.albumKey]); continue; }
    if (cache[t.albumKey] === null) continue;
    if (!need.has(t.albumKey)) need.set(t.albumKey, []); need.get(t.albumKey).push(t);
  }
  if (!need.size) { updateStatus(); return; }
  art = { running: true, done: 0, total: need.size, paused: 0 };
  const keys = [...need.keys()]; let n = 0;
  const one = async k => {
    const g = need.get(k); let img;
    for (let attempt = 0; attempt < 5 && img === undefined; attempt++) {
      try {
        const r = await fetch('https://open.spotify.com/oembed?url=' + encodeURIComponent(g[0].url));
        if (r.status === 404 || r.status === 400) { img = null; break; }
        if (!r.ok) throw new Error(r.status);
        img = (await r.json()).thumbnail_url || null;
      } catch { // usually Spotify asking us to slow down (it answers without CORS headers, so it looks like a network error)
        art.paused = Date.now() + 20000 * (attempt + 1); updateStatus(); await sleep(20000 * (attempt + 1)); art.paused = 0;
      }
    }
    if (img !== undefined) cache[k] = img;
    if (img) for (const t of g) t.img = small(img);
    art.done++;
  };
  const lane = async () => {
    while (keys.length) {
      await one(keys.shift()); await sleep(300);
      if (++n % 40 === 0) { await kvSet('oembed', cache); await saveTracks(); indexCovers(); updateStatus(); render(); }
    }
  };
  await Promise.all([lane(), lane()]);
  await kvSet('oembed', cache); await saveTracks();
  art.running = false; indexCovers(); updateStatus(); render();
}
function mergeRows(rows) {
  let added = 0; const seenIn = new Map();
  for (const r of rows) {
    const img = small(r.img) || null;
    const isAlbum = !r.uri && r.albumUri;
    const id = r.uri || r.albumUri || C.norm(r.name + '|' + r.artist + '|' + r.album);
    let t = byId.get(id);
    if (!t) {
      t = { id, name: isAlbum ? r.album : (r.name || r.album), isAlbum: !!isAlbum, artist: r.artist || '', album: r.album || '', albumKey: C.norm((r.artist || '').split(',')[0] + '|' + r.album), img, url: spotifyUrl(r.uri, 'track') || spotifyUrl(r.albumUri, 'album'), albumUrl: spotifyUrl(r.albumUri, 'album'), added: null, rel: C.parseDateMs(r.rel), lists: [], adds: {} };
      byId.set(id, t); tracks.push(t); added++;
    }
    const a = C.parseDateMs(r.added);
    const sk = r.list + '\u0000' + id; const cnt = (seenIn.get(sk) || 0) + 1; seenIn.set(sk, cnt);
    if (cnt > 1) { t.dup = t.dup || {}; t.dup[r.list] = Math.max(t.dup[r.list] || 1, cnt); }
    if (r.list && !t.lists.includes(r.list)) t.lists.push(r.list);
    if (a != null) { t.adds[r.list] = Math.min(t.adds[r.list] ?? Infinity, a); t.added = Math.min(t.added ?? Infinity, a); }
    if (t.rel == null) t.rel = C.parseDateMs(r.rel);
    if (!t.img && img) t.img = img;
    if (r.genres && !t.genres) t.genres = r.genres;
  }
  return added;
}
const saveTracks = () => Promise.all([kvSet('tracks', tracks.map(({ h, ...t }) => t)), kvSet('lists', lists)]);
function attachHistory() { if (history) for (const t of tracks) t.h = C.historyFor(history, t); }

async function handleFiles(files) {
  if (!files.length) return;
  try {
    showProg('Reading your export…', 0, '');
    let rows = []; historyAdded = 0;
    for (const f of files) rows = rows.concat(await readFile(f));
    if (historyAdded) { await kvSet('history', history); }
    if (!rows.length && !historyAdded) throw new Error('No songs found in that file.');
    const n = mergeRows(rows);
    const noArt = tracks.filter(t => !t.img).length;
    attachHistory();
    if (!tracks.length) { hideProg(); showProg(historyAdded ? `Listening history loaded (${historyAdded.toLocaleString()} plays). Now add your library export from Exportify.` : 'None of those songs had cover art I could find.', 0, ''); return; }
    await saveTracks();
    showApp(); indexCovers();
    const matched = history ? tracks.filter(t => t.h).length : 0;
    note([rows.length ? `Read ${rows.length.toLocaleString()} rows.` : '', n ? `Added ${n.toLocaleString()} new songs.` : rows.length ? 'Those songs were already in your library.' : '', noArt ? `Your export has no cover images, so I'm fetching ${noArt.toLocaleString()} songs' covers from Spotify in the background. Words, dates and names work right away.` : '', historyAdded ? `Listening history: ${historyAdded.toLocaleString()} plays, matched to ${matched.toLocaleString()} songs in your library.` : ''].filter(Boolean).join(' '));
    window.dispatchEvent(new Event('cr:library'));
    fetchArt();
  } catch (e) { console.error(e); showProg(e.message || String(e), 0, 'Try the zip from Exportify\'s "Export All" button.'); }
}

// ---------- model worker ----------
let worker, modelReady = false, pending = 0, total = 0, doneN = 0, startT = 0, textId = 0;
const textWait = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker('worker.js', { type: 'module' });
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'dl') { if (!modelReady) showProg('Downloading the image model (one time only)…', m.loaded / m.total, `${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB`); }
    else if (m.type === 'ready') { modelReady = true; startT = performance.now(); updateStatus(); if (clues.visual && !vec) search(true); }
    else if (m.type === 'fatal') showProg("The image model couldn't load: " + m.msg, 0, 'Text, date and name clues still work. Reload to try again.');
    else if (m.type === 'text') { const w = textWait.get(m.id); textWait.delete(m.id); w && (m.error ? w.rej(new Error(m.error)) : w.res(m.emb)); }
    else if (m.type === 'img') {
      pending--; doneN++; queued.delete(m.key);
      if (m.error) coverFail.add(m.key);
      else { coverEmb.set(m.key, m.emb); coverColor.set(m.key, m.color); embPut(m.key, { emb: m.emb, color: m.color }); }
      if (doneN % 10 === 0 || pending === 0) { updateStatus(); if (vec || clues.colors.length) render(); }
    }
    else if (m.type === 'idle') { embFlush(); updateStatus(); render(); }
  };
  worker.onerror = e => showProg("The image model couldn't start in this browser.", 0, (e.message || '') + ' Text, date and name clues still work.');
  return worker;
}
const embedText = text => new Promise((res, rej) => { const id = ++textId; textWait.set(id, { res, rej }); getWorker().postMessage({ type: 'text', id, text }); });
function indexCovers() {
  const imgs = [...new Set(tracks.map(t => t.img))].filter(k => k && !coverEmb.has(k) && !coverFail.has(k) && !queued.has(k));
  if (!imgs.length) { getWorker(); updateStatus(); return; }
  imgs.forEach(k => queued.add(k));
  if (!pending) { total = 0; doneN = 0; }
  pending += imgs.length; total += imgs.length;
  getWorker().postMessage({ type: 'imgs', items: imgs.map(k => ({ key: k, url: k })) });
  if (!modelReady) showProg('Loading the image model…', 0, '');
}
function updateStatus() {
  const imgSet = new Set(tracks.map(t => t.img).filter(Boolean)), covers = imgSet.size, ready = [...imgSet].filter(k => coverEmb.has(k)).length, noArt = tracks.filter(t => !t.img).length;
  const lists = new Set(tracks.flatMap(t => t.lists));
  $('stat').innerHTML = tracks.length ? `${tracks.length.toLocaleString()} songs · ${lists.size} lists<br>${ready.toLocaleString()} of ${covers.toLocaleString()} covers ready${noArt ? ` · ${noArt.toLocaleString()} songs waiting for art` : ''}` : '';
  $('stat').title = $('libText').textContent = tracks.length ? `${tracks.length.toLocaleString()} songs and albums from ${lists.size} lists (${[...lists].slice(0, 4).join(', ')}${lists.size > 4 ? '…' : ''}). Add another export any time: duplicates are merged.` : '';
  if (!modelReady && pending) return;
  if (pending > 0 || art.running) {
    const left = art.running ? art.total - art.done : 0, all = covers + left;
    const el = (performance.now() - startT) / 1000, rate = doneN / Math.max(el, 1);
    const mins = Math.ceil(Math.max(left * 0.3, rate > 0 ? (all - ready) / rate : 0) / 60);
    showProg(`Getting your covers ready: ${ready.toLocaleString()} of ${all.toLocaleString()}`, all ? ready / all : 0,
      `About ${mins} min left${art.paused ? ' (Spotify asked me to slow down for a moment)' : ''}. Search by words, dates and names works now; cover matching gets better as it goes. Keep this tab open.`);
  } else if (!tlRunning) hideProg();
}

// ---------- tracklists (optional, via iTunes) ----------
let tlRunning = false, tlStop = false;
function rebuildSiblings() {
  siblings = new Map();
  for (const [k, v] of Object.entries(tracklists)) if (v && v.names && v.names.length) siblings.set(k, v.names.join(' · '));
}
async function lookupTracklists() {
  if (tlRunning) { tlStop = true; return; }
  const albums = new Map();
  for (const t of tracks) if (t.album && !(t.albumKey in tracklists) && !albums.has(t.albumKey)) albums.set(t.albumKey, t);
  if (!albums.size) { $('tlText').textContent = 'Every album in your library already has its tracklist. Words now match other songs on the same album.'; return; }
  tlRunning = true; tlStop = false; $('tlBtn').textContent = 'Stop';
  const list = [...albums.entries()]; let i = 0;
  for (const [key, t] of list) {
    if (tlStop) break;
    const artist = t.artist.split(',')[0];
    $('tlText').textContent = `Looking up ${i + 1} of ${list.length} albums (about ${Math.ceil((list.length - i) * 3.2 / 60)} min left, Apple allows roughly 20 lookups a minute). You can keep searching meanwhile.`;
    try {
      const r = await fetch(`https://itunes.apple.com/search?entity=song&limit=60&term=${encodeURIComponent(artist + ' ' + t.album)}`);
      if (r.status === 403 || r.status === 429) { $('tlText').textContent = 'Apple asked us to slow down. Waiting a minute…'; await new Promise(r => setTimeout(r, 60000)); continue; }
      const j = await r.json(), alb = C.norm(t.album), art = C.norm(artist);
      const hits = (j.results || []).filter(x => { const cn = C.norm(x.collectionName).replace(/ (single|ep|deluxe.*|remaster.*)$/, ''); return (cn === alb || cn.startsWith(alb) || alb.startsWith(cn)) && C.norm(x.artistName).includes(art.split(' ')[0]); });
      tracklists[key] = { names: [...new Set(hits.map(x => x.trackName))], rel: hits[0]?.releaseDate?.slice(0, 10) || '' };
      if (hits[0] && hits[0].releaseDate) for (const tt of tracks) if (tt.albumKey === key && tt.rel == null) tt.rel = C.parseDateMs(hits[0].releaseDate);
    } catch { tracklists[key] = { names: [] }; }
    i++;
    if (i % 10 === 0) { await kvSet('tracklists', tracklists); rebuildSiblings(); }
    await new Promise(r => setTimeout(r, 3200));
  }
  await kvSet('tracklists', tracklists); await saveTracks(); rebuildSiblings();
  tlRunning = false; $('tlBtn').textContent = 'Look up tracklists';
  const have = Object.keys(tracklists).length;
  $('tlText').textContent = tlStop ? `Paused after ${i} albums. Press again to continue where it left off.` : `Done: tracklists for ${have.toLocaleString()} albums. Words now match other songs on the same album.`;
  if (clues.words.length) render();
}

// ---------- search ----------
const EXAMPLES = [
  'bright yellow cover, saved sometime in 2024',
  'black and white photo of a few people, sounds like the 80s',
  'artist has a short two-word name, the word strawberry in the title',
  'neon text on black, added last summer',
];
async function search(keepClues) {
  const q = $('q').value.trim(); simImg = null; shown = PAGE;
  if (!keepClues) { clues = C.parseQuery(q, { playlists: playlistNames() }); syncRefine(); }
  vec = null;
  if (clues.visual && modelReady) { try { vec = await embedText([`an album cover of ${clues.visual}`, `a photo of ${clues.visual}`, clues.visual]); } catch (e) { console.warn(e); } }
  renderClues(); render();
  if (q && !keepClues) $('search').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const playlistNames = () => [...new Set(tracks.flatMap(t => t.lists))];

function renderClues() {
  const out = [];
  const chip = (kind, label, val, extra = '') => out.push(`<span class="clue"><b>${label}</b><span title="${esc(val)}">${esc(val)}</span>${extra}<button type="button" data-rm="${kind}" aria-label="Remove ${esc(label)} clue">×</button></span>`);
  if (clues.visual) chip('visual', 'Cover looks like', clues.visual + (modelReady ? '' : ' (waiting for the image model)'));
  clues.colors.forEach((c, i) => chip('color:' + i, 'Colour', c));
  if (clues.mono) chip('mono', 'Colour', 'black and white');
  if (clues.added) chip('added', 'Saved', C.fmtRange(clues.added), `<button type="button" data-swap="added" title="Treat as release date">↔ release</button>`);
  if (clues.released) chip('released', 'Released', C.fmtRange(clues.released), `<button type="button" data-swap="released" title="Treat as when you listened">↔ listened</button>`);
  if (clues.played) chip('played', history ? 'Listened' : 'Listened (as date saved)', C.fmtRange(clues.played), `<button type="button" data-swap="played" title="Treat as date saved">↔ saved</button>`);
  if (clues.heavy) chip('heavy', 'Played', 'a lot');
  clues.words.forEach((w, i) => chip('word:' + i, w.field === 'any' ? 'Word' : w.field === 'title' ? 'Word in title' : w.field === 'artist' ? 'Artist name has' : 'Album name has', w.term));
  clues.initials.forEach((w, i) => chip('ini:' + i, (w.field === 'any' ? 'Title or artist' : w.field === 'title' ? 'Title' : w.field === 'album' ? 'Album' : 'Artist') + ' starts with', w.letter.toUpperCase()));
  if (clues.shape) { const s = clues.shape; chip('shape', 'Artist name', [s.short && 'short', s.long && 'long', s.initials && 'initials', s.words && s.words.join(' or ') + (s.words.length === 1 && s.words[0] === 1 ? ' word' : ' words')].filter(Boolean).join(', ')); }
  if (clues.playlist) chip('playlist', 'Playlist', clues.playlist);
  else if (clues.wantsPlaylist) chip('playlist', 'Saved in', 'a playlist');
  clues.ignored.forEach(t => out.push(`<span class="clue off" title="I couldn't turn this into a search clue"><b>Not used</b><span>${esc(t)}</span></span>`));
  $('clues').innerHTML = out.join('');
}

function render() {
  if (!$('search').classList.contains('on')) return;
  const g = $('grid'); let list, ranked = null;
  if (simImg) {
    const e = coverEmb.get(simImg);
    const seen = new Set();
    list = tracks.filter(t => t.img && coverEmb.has(t.img)).map(t => ({ t, sc: dotp(coverEmb.get(t.img), e), why: [] }))
      .sort((a, b) => b.sc - a.sc).filter(x => !seen.has(x.t.img) && seen.add(x.t.img));
    ranked = list;
  } else {
    ranked = C.rank(tracks, clues, { coverEmb, coverColor, vec, siblings, hasHistory: !!history });
    list = ranked || tracks.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).map(t => ({ t, why: [] }));
  }
  if (!list.length) { g.innerHTML = '<div class="empty">No songs yet.</div>'; $('moreBtn').classList.add('hide'); return; }
  g.innerHTML = list.slice(0, shown).map((x, i) => {
    const t = x.t, year = t.rel != null ? new Date(t.rel).getUTCFullYear() : '';
    const lists = t.lists.filter(l => l !== 'Liked Songs');
    const saved = t.added != null ? 'Saved ' + C.fmtMonth(t.added) : '';
    const where = [t.lists.includes('Liked Songs') ? 'Liked' : '', ...lists].filter(Boolean).join(', ');
    const playInfo = t.h ? `Played ${t.h.p}×${t.h.p ? ', last ' + C.fmtMonth(t.h.l) : ''}${t.h.s >= 3 ? `, skipped ${t.h.s}×` : ''}` : (history ? 'Never played' : '');
    return `<div class="card"><a class="cover" href="${esc(t.url || t.albumUrl || '#')}" target="_blank" rel="noopener" title="Open in Spotify">${t.img ? `<img loading="lazy" src="${esc(t.img)}" alt="Cover of ${esc(t.album)}">` : `<span class="noart">${esc((t.album || t.name || '?').slice(0, 1))}</span>`}${ranked && i < 3 ? `<span class="rk">${i + 1}</span>` : ''}</a>
      <div class="meta"><b title="${esc(t.name)}">${esc(t.name)}</b><span title="${esc(t.artist)}">${esc(t.artist)}</span><span title="${esc(t.album)}">${t.isAlbum ? 'Album' : esc(t.album)}${year ? ' · ' + year : ''}</span><small title="${esc(where)}">${esc([saved, where].filter(Boolean).join(' · '))}</small>${playInfo ? `<small>${esc(playInfo)}</small>` : ''}</div>
      ${x.why && x.why.length ? `<div class="why">${x.why.slice(0, 5).map(w => `<i>${esc(w[1])}</i>`).join('')}</div>` : ''}
      ${coverEmb.has(t.img) ? `<button class="chip sim" type="button" data-sim="${esc(t.img)}">More covers like this</button>` : ''}</div>`;
  }).join('');
  $('moreBtn').classList.toggle('hide', list.length <= shown);
  const n = $('note'), ready = coverEmb.size, covers = new Set(tracks.map(t => t.img).filter(Boolean)).size;
  if (simImg) { const t = tracks.find(t => t.img === simImg); n.innerHTML = `Covers that look like <b>${esc(t?.album)}</b>. <button class="chip" type="button" id="unsim">Back to my search</button>`; }
  else if (!ranked) n.textContent = 'Your most recently saved songs. Describe what you remember above.';
  else n.textContent = (clues.visual && ready < covers ? `Cover matching has looked at ${ready.toLocaleString()} of ${covers.toLocaleString()} covers so far. ` : '') + 'Best matches first. No luck? Remove a clue you\'re unsure of, or describe the cover differently.';
}
const dotp = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const note = t => { $('note').textContent = t; };

// ---------- refine panel ----------
const monthVal = ms => ms == null ? '' : new Date(ms).toISOString().slice(0, 7);
function syncRefine() {
  $('addFrom').value = monthVal(clues.added?.from); $('addTo').value = monthVal(clues.added?.to);
  $('relFrom').value = clues.released?.from != null ? new Date(clues.released.from).getUTCFullYear() : '';
  $('relTo').value = clues.released?.to != null ? new Date(clues.released.to).getUTCFullYear() : '';
  $('words').value = clues.words.map(w => w.term).join(', ');
  const s = clues.shape; $('shape').value = !s ? '' : s.short && s.words?.includes(2) ? 'short2' : s.short ? 'short' : s.long ? 'long' : s.words?.length === 1 ? String(s.words[0]) : '';
  $('plist').value = clues.playlist || (clues.wantsPlaylist ? '*' : '');
  document.querySelectorAll('#colors .sw').forEach(b => b.setAttribute('aria-pressed', b.dataset.col === 'mono' ? clues.mono : clues.colors.includes(b.dataset.col)));
}
function readRefine() {
  const mStart = v => v ? Date.UTC(+v.slice(0, 4), +v.slice(5, 7) - 1, 1) : null, mEnd = v => v ? Date.UTC(+v.slice(0, 4), +v.slice(5, 7), 1) - 1 : null;
  const af = mStart($('addFrom').value), at = mEnd($('addTo').value);
  clues.added = af == null && at == null ? null : { from: af, to: at };
  const rf = +$('relFrom').value || null, rt = +$('relTo').value || null;
  clues.released = !rf && !rt ? null : { from: rf ? Date.UTC(rf, 0, 1) : null, to: rt ? Date.UTC(rt + 1, 0, 1) - 1 : null };
  const old = new Map(clues.words.map(w => [C.norm(w.term), w.field]));
  clues.words = $('words').value.split(',').map(s => s.trim()).filter(Boolean).map(term => ({ term, field: old.get(C.norm(term)) || 'any' }));
  const sv = $('shape').value;
  clues.shape = !sv ? null : sv === 'short2' ? { short: true, words: [2] } : sv === 'short' ? { short: true } : sv === 'long' ? { long: true } : { words: [+sv] };
  const pv = $('plist').value; clues.playlist = pv && pv !== '*' ? pv : null; clues.wantsPlaylist = !!pv;
  shown = PAGE; renderClues(); render();
}
function fillPlaylistSelect() {
  const sel = $('plist'), cur = sel.value;
  sel.innerHTML = '<option value="">Anywhere in my library</option><option value="*">In any playlist</option>' + playlistNames().filter(l => l !== 'Liked Songs' && l !== 'Saved albums').sort((a, b) => a.localeCompare(b)).map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  sel.value = cur;
}

// ---------- UI wiring ----------
function showProg(text, frac, sub) { $('prog').classList.add('on'); $('progText').textContent = text; $('progBar').style.width = Math.round(Math.max(0, Math.min(1, frac || 0)) * 100) + '%'; $('progSub').textContent = sub || ''; }
function hideProg() { $('prog').classList.remove('on'); }
function showApp() {
  $('intro').classList.add('hide'); $('search').classList.add('on'); $('libActions').classList.remove('hide');
  fillPlaylistSelect(); updateStatus(); renderClues(); render();
  if (Object.keys(tracklists).length) $('tlText').textContent = `Tracklists found for ${Object.keys(tracklists).length.toLocaleString()} albums. Press to look up any new ones.`;
}
$('examples').insertAdjacentHTML('beforeend', EXAMPLES.map(e => `<button class="chip" type="button" data-ex="${esc(e)}">${esc(e)}</button>`).join(''));
$('colors').innerHTML = C.COLORS.map(([n, c]) => `<button class="sw" type="button" aria-pressed="false" data-col="${n}" title="${n}" aria-label="${n}" style="background:rgb(${c})"></button>`).join('') + `<button class="sw" type="button" aria-pressed="false" data-col="mono" title="black and white" aria-label="black and white" style="background:linear-gradient(135deg,#111 50%,#eee 50%)"></button>`;
$('qform').addEventListener('submit', e => { e.preventDefault(); search(false); });
$('q').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); search(false); } });
$('q').addEventListener('input', e => { e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 200) + 'px'; });
$('examples').addEventListener('click', e => { const b = e.target.closest('[data-ex]'); if (b) { $('q').value = b.dataset.ex; search(false); } });
$('clues').addEventListener('click', e => {
  const rm = e.target.closest('[data-rm]'), sw = e.target.closest('[data-swap]');
  if (sw) { const k = sw.dataset.swap, o = { added: 'released', released: 'played', played: 'added' }[k]; clues[o] = C.intersect(clues[o], clues[k]); clues[k] = null; }
  else if (rm) {
    const [k, i] = rm.dataset.rm.split(':');
    if (k === 'visual') { clues.visual = ''; vec = null; }
    else if (k === 'color') clues.colors.splice(+i, 1);
    else if (k === 'word') clues.words.splice(+i, 1);
    else if (k === 'ini') clues.initials.splice(+i, 1);
    else if (k === 'playlist') { clues.playlist = null; clues.wantsPlaylist = false; }
    else if (k === 'mono') clues.mono = false;
    else if (k === 'heavy') clues.heavy = false;
    else clues[k] = null;
  } else return;
  shown = PAGE; syncRefine(); renderClues(); render();
});
$('colors').addEventListener('click', e => {
  const b = e.target.closest('[data-col]'); if (!b) return; const n = b.dataset.col;
  if (n === 'mono') clues.mono = !clues.mono; else clues.colors = clues.colors.includes(n) ? clues.colors.filter(c => c !== n) : [...clues.colors, n];
  syncRefine(); shown = PAGE; renderClues(); render();
});
['addFrom', 'addTo', 'relFrom', 'relTo', 'words', 'shape', 'plist'].forEach(id => $(id).addEventListener('change', readRefine));
$('grid').addEventListener('click', e => { const b = e.target.closest('[data-sim]'); if (b) { simImg = b.dataset.sim; shown = PAGE; render(); $('search').scrollIntoView({ behavior: 'smooth' }); } });
$('note').addEventListener('click', e => { if (e.target.id === 'unsim') { simImg = null; render(); } });
$('moreBtn').addEventListener('click', () => { shown += PAGE; render(); });
$('pick').addEventListener('click', () => $('file').click());
$('addMore').addEventListener('click', () => $('file').click());
$('tlBtn').addEventListener('click', lookupTracklists);
$('file').addEventListener('change', e => { handleFiles([...e.target.files]); e.target.value = ''; });
const drop = $('drop');
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); if (t === 'drop' || e.target === document.documentElement) drop.classList.remove('over'); }));
document.addEventListener('drop', e => handleFiles([...(e.dataTransfer?.files || [])]));
let confirmClear = false;
$('clear').addEventListener('click', async () => {
  if (!confirmClear) { confirmClear = true; $('clear').textContent = 'Click again to forget everything'; setTimeout(() => { confirmClear = false; $('clear').textContent = 'Forget my library'; }, 4000); return; }
  try { (await db()).close(); } catch {} indexedDB.deleteDatabase('cover-recall'); location.reload();
});

// ---------- boot ----------
(async () => {
  let saved = await kvGet('tracks');
  if (!saved) { // upgrade from the first version, which stored covers
    const lib = await kvGet('library');
    if (lib && lib.length) saved = lib.flatMap(c => (c.tracks.length ? c.tracks : [{ name: c.album, url: c.albumUrl }]).map(t => ({ id: t.url || C.norm(t.name + c.album), name: t.name, artist: t.artist || c.artist, album: c.album, albumKey: C.norm((c.artist || '').split(',')[0] + '|' + c.album), img: c.img, url: t.url, albumUrl: c.albumUrl, added: null, rel: null, lists: ['Liked Songs'], adds: {} })));
  }
  tracklists = (await kvGet('tracklists')) || {}; rebuildSiblings();
  lists = (await kvGet('lists')) || {}; history = (await kvGet('history')) || null;
  if (saved && saved.length) {
    tracks = saved; tracks.forEach(t => { if (t.artist && t.artist.includes(';')) { t.artist = t.artist.replace(/\s*;\s*/g, ', '); t.albumKey = C.norm(t.artist.split(',')[0] + '|' + t.album); } byId.set(t.id, t); }); attachHistory();
    const embs = await embAll();
    for (const [k, v] of embs) { coverEmb.set(k, v.emb); coverColor.set(k, v.color); }
    showApp(); indexCovers();
    window.dispatchEvent(new Event('cr:library'));
    fetchArt();
  }
})();

// shared with clean.js
window.CR = {
  get tracks() { return tracks; }, get lists() { return lists; }, get history() { return history; },
  esc, kvGet, kvSet, showProg, hideProg, saveTracks, render: () => render(), updateStatus: () => updateStatus(),
  removeFromList(ids, list) { const s = new Set(ids); for (const t of tracks) if (s.has(t.id)) { t.lists = t.lists.filter(l => l !== list); if (t.dup) delete t.dup[list]; delete t.adds[list]; } tracks = tracks.filter(t => t.lists.length); byId.clear(); tracks.forEach(t => byId.set(t.id, t)); },
  dropList(name) { delete lists[name]; this.removeFromList(tracks.filter(t => t.lists.includes(name)).map(t => t.id), name); },
  addToList(ids, list) { const s = new Set(ids); for (const t of tracks) if (s.has(t.id) && !t.lists.includes(list)) t.lists.push(list); },
};
}
