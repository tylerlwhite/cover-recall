// Cover Recall: pure logic (query parsing, text matching, scoring). No DOM.
(function (root) {
  'use strict';
  const DAY = 864e5;

  // ---------- text helpers ----------
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const tokens = s => norm(s).split(' ').filter(Boolean);
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }
  // how well a remembered word or phrase matches a piece of text: 0..1
  function matchTerm(term, text) {
    const t = norm(term); if (!t) return 0;
    const full = norm(text); if (!full) return 0;
    const toks = full.split(' ');
    if (t.includes(' ')) return (' ' + full + ' ').includes(' ' + t + ' ') ? 1 : full.includes(t) ? 0.8 : 0;
    if (toks.includes(t)) return 1;
    if (t.length >= 3 && toks.some(w => w.startsWith(t))) return 0.8;
    if (t.length >= 4 && toks.some(w => w.length >= 4 && t.startsWith(w))) return 0.7;
    if (t.length >= 4 && full.replace(/ /g, '').includes(t)) return 0.7;
    const max = t.length >= 7 ? 2 : t.length >= 4 ? 1 : 0;
    if (max && toks.some(w => lev(t, w, max) <= max)) return 0.6;
    return 0;
  }

  // ---------- dates ----------
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MONTH_RE = '(january|february|march|april|may|june|july|august|september|sept|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)';
  const SEASON = { spring: [2, 4], summer: [5, 7], fall: [8, 10], autumn: [8, 10], winter: [11, 13] };
  const utc = (y, m = 0, d = 1) => Date.UTC(y, m, d);
  const endOf = (y, m) => utc(y, m + 1, 1) - 1;
  function parseDateMs(s) { // '2024-03-05T...' | '2024-03-05' | '2024-03' | '2024'
    if (!s) return null; const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(String(s).trim()); if (!m) return null;
    return utc(+m[1], m[2] ? +m[2] - 1 : 0, m[3] ? +m[3] : 1);
  }
  const fmtMonth = ms => { const d = new Date(ms); return MONTHS[d.getUTCMonth()][0].toUpperCase() + MONTHS[d.getUTCMonth()].slice(1) + ' ' + d.getUTCFullYear(); };
  function fmtRange(r) {
    if (!r) return '';
    const a = r.from != null ? new Date(r.from) : null, b = r.to != null ? new Date(r.to) : null;
    const whole = (d, start) => start ? d.getUTCMonth() === 0 && d.getUTCDate() === 1 : d.getUTCMonth() === 11 && d.getUTCDate() === 31;
    const yr = d => d.getUTCFullYear();
    if (a && b) {
      if (whole(a, true) && whole(b, false)) return yr(a) === yr(b) ? `${yr(a)}` : yr(b) - yr(a) === 9 && yr(a) % 10 === 0 ? `the ${String(yr(a)).slice(2)}s` : `${yr(a)}–${yr(b)}`;
      const fa = fmtMonth(r.from), fb = fmtMonth(r.to);
      return fa === fb ? fa : `${fa} – ${fb}`;
    }
    if (a) return 'after ' + (whole(a, true) ? yr(a) : fmtMonth(r.from));
    if (b) return 'before ' + fmtMonth(r.to + 1);
    return '';
  }
  function intersect(a, b) {
    if (!a) return b; if (!b) return a;
    const from = Math.max(a.from ?? -Infinity, b.from ?? -Infinity), to = Math.min(a.to ?? Infinity, b.to ?? Infinity);
    if (from > to) return b; // contradictory memories: trust the later, more specific one
    return { from: isFinite(from) ? from : null, to: isFinite(to) ? to : null };
  }

  // a date phrase -> {from, to}
  function phraseRange(qual, monthOrSeason, year) {
    year = +year; if (year < 100) year += year > 40 ? 1900 : 2000;
    let from = utc(year, 0, 1), to = endOf(year, 11);
    if (monthOrSeason) {
      const k = monthOrSeason.slice(0, 3);
      const mi = MONTHS.indexOf(k);
      if (SEASON[monthOrSeason]) { const [s, e] = SEASON[monthOrSeason]; from = utc(year, s, 1); to = endOf(year, e); }
      else if (mi >= 0) { from = utc(year, mi, 1); to = endOf(year, mi); }
    }
    if (qual && !monthOrSeason) {
      if (/early/.test(qual)) to = endOf(year, 3);
      else if (/late|end/.test(qual)) from = utc(year, 8, 1);
      else if (/mid/.test(qual)) { from = utc(year, 3, 1); to = endOf(year, 8); }
    }
    return { from, to };
  }

  // ---------- query parsing ----------
  const ADDED_CUE = /\b(saved?|saving|added?|adding|liked?|found|discovered?|playlist|got into|shazam)/;
  const LISTEN_CUE = /\b(listen(ed|ing)?|heard|hearing|playing|played|on repeat|obsessed|bump(ed|ing)?|blast(ed|ing)?|when i|back when|i was)\b/;
  const HEAVY_CUE = /\b(a lot|on repeat|all the time|constantly|obsessed|so much|nonstop|every day|over and over)\b/;
  const RELEASE_CUE = /\b(released?|came out|come out|era|sounds?|sounded|sounding|recorded|old|vintage|throwback|from the|song is from|track is from|made in|decade)\b/;
  const VISUAL_CUE = /\b(cover|covers|album art|artwork|art|image|images|photo|photos|photograph|picture|painting|painted|drawing|drawn|illustrat\w*|cartoon|background|collage|collaged|cut ?out|portrait|face|faces|man|men|woman|women|girl|boy|kid|child|baby|people|person|figure|crowd|silhouette|logo|font|letters|lettering|text|written|graphic|abstract|pattern|shape|sky|sea|ocean|beach|water|car|house|city|street|night|sunset|flower|flowers|animal|dog|cat|horse|bird|blurry|grainy|faded|vintage photo|minimal|bright|dark|neon|pastel|gradient|colou?rs?|colou?rful|red|orange|yellow|green|blue|purple|pink|brown|black|white|grey|gray|gold|silver|teal|monochrome|sepia)\b/;
  const META_CUE = /\b(title|titled|called|named|word|words|name|artist|artists|band|singer|rapper|album name|song name|track name|starts? with|begins? with|letter|spell\w*)\b/;
  const COLOR_WORDS = { red: 'red', crimson: 'red', scarlet: 'red', orange: 'orange', yellow: 'yellow', gold: 'yellow', golden: 'yellow', mustard: 'yellow', green: 'green', lime: 'green', teal: 'teal', turquoise: 'teal', blue: 'blue', navy: 'blue', purple: 'purple', violet: 'purple', lilac: 'purple', pink: 'pink', magenta: 'pink', brown: 'brown', tan: 'brown', black: 'black', white: 'white', grey: 'grey', gray: 'grey', silver: 'grey' };
  const PERSON = /^(man|men|woman|women|guy|guys|girl|boy|kid|person|people|artist|singer|rapper|musician|family|dude|lady)$/;
  const FILLER = /^(and |but |so |also |plus |then |i think |i believe |i feel like |i remember |maybe |probably |pretty sure |like |kind of |its |it s |it was |it is |there is |there was |theres |the album cover is |the album cover was |the cover is |the cover was |the album art is |the art is |the cover has |the album cover has |album cover |cover )+/;
  const NUMWORD = { one: 1, single: 1, two: 2, three: 3, four: 4 };

  function parseQuery(input, opts = {}) {
    const now = opts.now ? new Date(opts.now) : new Date();
    const thisYear = now.getUTCFullYear();
    const playlists = (opts.playlists || []).filter(p => p && p.length >= 3);
    const clues = { visual: '', colors: [], mono: false, added: null, released: null, played: null, heavy: false, words: [], initials: [], shape: null, playlist: null, wantsPlaylist: false, ignored: [] };
    let q = String(input || '').replace(/\s+/g, ' ').trim();
    if (!q) return clues;
    // quoted words are always text clues
    q = q.replace(/["“”]([^"“”]{1,60})["“”]/g, (_, t) => { clues.words.push({ term: t.trim(), field: 'any' }); return ' (q) '; });
    const visual = [];
    const STOP = /^(have|has|had|be|been|it|its|was|is|word|words|something|that|this|the|a|an|song|track|name|one|maybe|some|like|in|me|my)$/;
    let lastShape = false;
    const clauses = q.split(/(?<=[.!?;])\s+|[;\n]|,\s*|\s+-\s+/).map(s => s.trim()).filter(Boolean);
    for (const raw of clauses) {
      let c = ' ' + raw.toLowerCase().replace(/[’]/g, "'").replace(/[!?.]+$/, '') + ' ';
      const hadAdded = ADDED_CUE.test(c), hadRelease = RELEASE_CUE.test(c), hadListen = LISTEN_CUE.test(c) && !hadAdded;
      let used = false;
      const target = (year) => hadAdded ? 'added' : hadListen && year >= 2008 ? 'played' : hadRelease ? 'released' : (year >= 2009 ? 'added' : 'released');
      if (HEAVY_CUE.test(c) && (hadListen || /\b(played|listened)\b/.test(c))) { clues.heavy = true; used = true; c = c.replace(HEAVY_CUE, ' '); }
      const put = (kind, r) => { clues[kind] = intersect(clues[kind], r); used = true; };

      // decades: 80s, '80s, 1980s, early 90s, the eighties
      c = c.replace(/\b(early|mid|late)?[ -]?(?:the )?(?:(19|20)?'?(\d)0'?s|(sixties|seventies|eighties|nineties|two thousands|2000s))\b/g, (m, qual, cent, d, word) => {
        let start;
        if (word) start = { sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990, 'two thousands': 2000, '2000s': 2000 }[word];
        else { const dd = +d; start = cent ? +(cent + d + '0') : (dd >= 5 ? 1900 + dd * 10 : 2000 + dd * 10); }
        let from = utc(start), to = endOf(start + 9, 11);
        if (qual === 'early') to = endOf(start + 4, 11); else if (qual === 'late') from = utc(start + 5); else if (qual === 'mid') { from = utc(start + 3); to = endOf(start + 6, 11); }
        put(hadAdded && start >= 2000 ? 'added' : hadListen && start >= 2000 ? 'played' : 'released', { from, to }); return ' ';
      });
      // relative times
      c = c.replace(/\b(last|this) (year|summer|spring|fall|autumn|winter)\b/g, (m, w, unit) => {
        const y = w === 'last' ? (unit === 'year' ? thisYear - 1 : (SEASON[unit][0] > now.getUTCMonth() ? thisYear - 1 : thisYear)) : thisYear;
        put(hadListen ? 'played' : 'added', phraseRange('', unit === 'year' ? '' : unit, y)); return ' ';
      });
      c = c.replace(/\b(a|one|two|three|four|five|a couple|a few|\d+) years? ago\b/g, (m, n) => {
        const k = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, 'a couple': 2, 'a few': 3 }[n] ?? +n;
        const y = thisYear - k; put(hadListen ? 'played' : 'added', { from: utc(y - (n === 'a few' ? 1 : 0)), to: endOf(y + (n === 'a few' || n === 'a couple' ? 1 : 0), 11) }); return ' ';
      });
      c = c.replace(/\b(recently|lately|the other day|last month|a few weeks ago)\b/g, () => { put('added', { from: now.getTime() - 120 * DAY, to: now.getTime() }); return ' '; });
      // explicit dates with an optional before/after/between/around
      const DATE = `(?:(early|mid|late|end of|the end of|start of|beginning of)\\s+)?(?:${MONTH_RE}|(spring|summer|fall|autumn|winter)\\s*)?\\s*(?:of\\s+)?('\\d{2}|(?:19|20)\\d{2})`;
      c = c.replace(new RegExp(`\\bbetween\\s+${DATE}\\s+and\\s+${DATE}`, 'g'), (m, q1, m1, s1, y1, q2, m2, s2, y2) => {
        const a = phraseRange(q1, m1 || s1, y1.replace("'", '')), b = phraseRange(q2, m2 || s2, y2.replace("'", ''));
        put(target(+y1.replace("'", '')), { from: a.from, to: b.to }); return ' ';
      });
      c = c.replace(new RegExp(`\\b(before|after|since|until|till|by|around|about|circa|in|during|from)?\\s*${DATE}\\b`, 'g'), (m, rel, qual, mon, sea, y) => {
        const yy = y.replace("'", ''); const r = phraseRange(qual, mon || sea, yy); const year = new Date(r.from).getUTCFullYear();
        let range = r;
        if (rel === 'before' || rel === 'until' || rel === 'till' || rel === 'by') range = { from: null, to: r.from - 1 };
        else if (rel === 'after' || rel === 'since') range = { from: r.to + 1, to: null };
        else if (rel === 'around' || rel === 'about' || rel === 'circa') range = { from: r.from - 182 * DAY, to: r.to + 182 * DAY };
        if (rel === 'from' && !hadAdded) put('released', range); else put(target(year), range);
        return ' ';
      });

      // words in a title / name
      const field = /\b(title|song|track|called|titled)\b/.test(c) ? 'title' : /\b(artist|band|singer|rapper|his name|her name|their name|by someone)\b/.test(c) ? 'artist' : /\balbum\b/.test(c) ? 'album' : 'any';
      c = c.replace(/\b(?:the word|word|words|called|titled|named|something like|title (?:has|had|with|contains?|containing|included?|including)|had)\s+(?:something like\s+|the word\s+)?['"]?([a-z0-9][a-z0-9'-]{1,30})/g, (m, w) => {
        if (STOP.test(w)) return m;
        clues.words.push({ term: w.replace(/'s$/, ''), field }); used = true; return ' ';
      });
      c = c.replace(/\b([a-z][a-z'-]{2,30})\s+(?:was |is )?in (?:the )?(?:title|name|song name|track name)\b/g, (m, w) => {
        if (STOP.test(w)) return m;
        clues.words.push({ term: w, field: field === 'any' ? 'title' : field }); used = true; return ' ';
      });
      c = c.replace(/\b(?:starts?|started|begins?|began|starting) with (?:the letter |an? |the )?['"]?([a-z0-9])\b/g, (m, l) => {
        clues.initials.push({ letter: l, field: field === 'title' ? 'title' : field === 'album' ? 'album' : (field === 'artist' || /\bname\b/.test(c)) ? 'artist' : 'any' }); used = true; return ' ';
      });
      // shape of the artist's name ("…two short words, maybe one")
      const cont = lastShape && /^\s*(?:or |maybe |possibly |could be |probably )*(one|two|three|single)(?: words?)?\s*$/.exec(c);
      lastShape = false;
      if (cont) { clues.shape.words = [...new Set([...(clues.shape.words || []), NUMWORD[cont[1]]])].sort(); used = true; lastShape = true; continue; }
      if (/\b(name|artist|band|called|singer|rapper)\b/.test(c) && /\b(short|long|one|single|two|three|four|words?|letters?|initials)\b/.test(c)) {
        const sh = clues.shape || {};
        const counts = new Set(sh.words || []);
        for (const m of c.matchAll(/\b(one|single|two|three|four)(?:[ -](?:very |really |short |long |weird )*)?(?:words?|names?)\b|\bmaybe (one|two|three)\b/g)) counts.add(NUMWORD[m[1] || m[2]]);
        if (/\b(short|tiny)\b/.test(c)) sh.short = true;
        if (/\blong\b/.test(c)) sh.long = true;
        if (/\binitials\b/.test(c)) sh.initials = true;
        if (counts.size) sh.words = [...counts].sort();
        if (sh.short || sh.long || sh.words || sh.initials) { clues.shape = sh; used = true; lastShape = true; }
      }
      // playlists
      if (/\bplaylists?\b/.test(c)) {
        clues.wantsPlaylist = true; used = true;
        const hit = playlists.find(p => c.includes(' ' + norm(p) + ' '));
        if (hit) clues.playlist = hit;
      }

      // what's left: is it about the picture?
      let rest = c.replace(/\(q\)/g, ' ').replace(/\s+/g, ' ').trim();
      const isVisual = VISUAL_CUE.test(rest) && !(/\b(artist|band|singer|rapper)\b/.test(rest) && !/\b(cover|image|photo|picture|art|background)\b/.test(rest));
      const isMeta = META_CUE.test(c) || hadAdded || hadRelease || hadListen || clues.heavy;
      const onlyClause = clauses.length === 1;
      const restWords = rest.replace(/\b(both|very|really|short|long|and|or|maybe|like|kind of|pretty|quite|super|i think)\b/g, '').trim();
      if (isVisual || (!isMeta && !used && onlyClause && restWords.split(' ').length >= 2)) {
        rest = rest.replace(FILLER, '').replace(/\b(the album cover|album cover|the cover|cover art)\b/g, (m) => m).trim();
        if (rest.replace(/\b(cover|album|the|a|an|is|was|it|and|of|on|as well|too|also)\b/g, '').trim().length >= 3) visual.push(rest);
      } else if (!used && rest.length > 3) clues.ignored.push(raw.replace(/\(q\)/g, '').trim());
    }
    clues.visual = visual.join(', ');
    // colours mentioned for the picture (skip "black man", "white guy"...)
    const vw = tokens(clues.visual);
    const mono = /\b(black and white|black & white|b ?& ?w|monochrome|greyscale|grayscale)\b/.test(clues.visual);
    const cols = new Set();
    vw.forEach((w, i) => { const c = COLOR_WORDS[w]; if (!c) return; if ((c === 'black' || c === 'white') && (PERSON.test(vw[i + 1] || '') || (vw[i + 1] === 'and' && /^(white|black)$/.test(vw[i + 2] || '')) || (vw[i - 1] === 'and' && /^(white|black)$/.test(vw[i - 2] || '')))) return; cols.add(c); });
    clues.colors = [...cols];
    clues.mono = mono && !clues.colors.some(c => !['black', 'white', 'grey'].includes(c));
    // de-duplicate words
    const seen = new Set(); clues.words = clues.words.filter(w => { const k = norm(w.term) + w.field; if (!norm(w.term) || seen.has(k)) return false; seen.add(k); return true; });
    return clues;
  }

  // ---------- colour ----------
  function hsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1)); let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, s, l];
  }
  const COLORS = [['red', [214, 40, 40]], ['orange', [240, 128, 32]], ['yellow', [240, 210, 50]], ['green', [60, 160, 70]], ['teal', [30, 150, 150]], ['blue', [40, 80, 200]], ['purple', [120, 60, 170]], ['pink', [240, 120, 170]], ['brown', [120, 80, 50]], ['black', [15, 15, 15]], ['grey', [128, 128, 128]], ['white', [240, 240, 235]]];
  function colorScore(palette, name) {
    if (!palette) return 0;
    const rgb = (COLORS.find(c => c[0] === name) || [])[1]; if (!rgb) return 0;
    const [th, ts, tl] = hsl(rgb); let s = 0;
    for (const [r, g, b, w] of palette) {
      const [h, sa, l] = hsl([r, g, b]); let m;
      if (ts < 0.2) m = Math.max(0, 1 - Math.abs(l - tl) * 3) * Math.max(0, 1 - sa * 1.6);
      else { const dh = Math.min(Math.abs(h - th), 360 - Math.abs(h - th)); m = Math.max(0, 1 - dh / 35) * Math.min(1, sa * 1.8) * Math.max(0, 1 - Math.abs(l - tl) * 1.6); }
      s += w * m;
    }
    return Math.min(1, s * 1.6);
  }
  function monoScore(palette) {
    if (!palette) return 0; let s = 0, tw = 0;
    for (const [r, g, b, w] of palette) { const [, sa] = hsl([r, g, b]); s += w * Math.max(0, 1 - sa * 3); tw += w; }
    return tw ? s / tw : 0;
  }

  // ---------- scoring ----------
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  function rangeFit(ms, r, slackDays) {
    if (ms == null || !r) return null;
    if ((r.from == null || ms >= r.from) && (r.to == null || ms <= r.to)) return 1;
    const off = r.from != null && ms < r.from ? (r.from - ms) / DAY : (ms - r.to) / DAY;
    return -Math.min(1, off / slackDays);
  }
  function nameShapeFit(name, sh) {
    const w = tokens(name); if (!w.length) return 0;
    let s = 0, n = 0;
    if (sh.words) { n++; if (sh.words.includes(w.length)) s += 1; }
    if (sh.short) { n++; const len = w.join('').length; if (w.every(x => x.length <= 7) && len <= 13) s += 1; else if (len <= 16) s += 0.4; }
    if (sh.long) { n++; if (w.join('').length >= 14) s += 1; }
    if (sh.initials) { n++; if (w.some(x => x.length <= 2) || /^([a-z]\.){2,}/i.test(name)) s += 1; }
    return n ? s / n : 0;
  }
  const W = { played: 1.5, visual: 1, color: 1.6, mono: 1.2, added: 1.4, released: 1.1, word: 3, wordAlbum: 1.6, artistFriend: 1.0, initial: 1.0, shape: 0.7, playlist: 0.6, playlistNamed: 2.5 };

  // tracks: [{id,name,artist,album,img,added,rel,lists:[names]}]; ctx: {coverEmb: Map img->Float32Array, coverColor: Map img->palette, vec, siblings: Map albumKey->string}
  function rank(tracks, clues, ctx) {
    const out = [];
    let vis = null;
    if (ctx.vec) {
      let s = 0, s2 = 0, n = 0; const sims = new Map();
      for (const [k, e] of ctx.coverEmb) { const v = dot(e, ctx.vec); sims.set(k, v); s += v; s2 += v * v; n++; }
      if (n) { const m = s / n; vis = { sims, m, sd: Math.sqrt(Math.max(s2 / n - m * m, 1e-6)) }; }
    }
    const active = !!(vis || clues.colors.length || clues.mono || clues.added || clues.released || clues.played || clues.heavy || clues.words.length || clues.initials.length || clues.shape || clues.wantsPlaylist || clues.playlist);
    if (!active) return null;
    // words matched in titles -> boost the same artist's other songs
    const friendArtists = new Map();
    for (const w of clues.words) for (const t of tracks) {
      if (w.field !== 'artist' && w.field !== 'album' && matchTerm(w.term, t.name) >= 0.8) for (const a of t.artist.split(/,\s*/)) friendArtists.set(norm(a), w.term);
    }
    for (const t of tracks) {
      let sc = 0; const why = [];
      if (vis) { const v = vis.sims.get(t.img); if (v != null) { const z = (v - vis.m) / vis.sd; sc += W.visual * z; if (z > 2.2) why.push(['cover', 'Cover matches']); } }
      const pal = ctx.coverColor && ctx.coverColor.get(t.img);
      for (const c of clues.colors) { const cs = colorScore(pal, c); sc += W.color * cs; if (cs > 0.45) why.push(['color', c[0].toUpperCase() + c.slice(1)]); }
      if (clues.mono) { const ms = monoScore(pal); sc += W.mono * (ms - 0.4) * 2; if (ms > 0.75) why.push(['color', 'Black and white']); }
      if (clues.added) { const f = rangeFit(t.added, clues.added, 150); if (f != null) { sc += W.added * f; if (f === 1) why.push(['date', 'Saved ' + fmtMonth(t.added)]); } }
      if (clues.played) {
        if (ctx.hasHistory) {
          const n = t.h ? playsIn(t.h, clues.played) : 0;
          if (n > 0) { sc += W.played * (1 + Math.min(0.6, Math.log2(n) / 8)); why.push(['date', `Played ${n}× then`]); } else sc -= W.played * (t.h ? 0.5 : 0.3);
        } else { const f = rangeFit(t.added, clues.played, 200); if (f != null) { sc += W.added * 0.8 * f; if (f === 1) why.push(['date', 'Saved ' + fmtMonth(t.added)]); } }
      }
      if (clues.heavy && t.h) { const b = Math.min(1.5, Math.log2(1 + t.h.p) / 4); sc += b; if (t.h.p >= 15) why.push(['date', `Played ${t.h.p}×`]); }
      if (clues.released) { const f = rangeFit(t.rel, clues.released, 1100); if (f != null) { sc += W.released * f; if (f === 1) why.push(['date', 'Released ' + new Date(t.rel).getUTCFullYear()]); } }
      for (const w of clues.words) {
        const fields = w.field === 'title' ? [['title', t.name, W.word]] : w.field === 'artist' ? [['artist', t.artist, W.word]] : w.field === 'album' ? [['album', t.album, W.word]] : [['title', t.name, W.word], ['artist', t.artist, W.word * 0.9], ['album', t.album, W.word * 0.8], ['genre', t.genres, W.word * 0.5]];
        if (w.field !== 'artist') fields.push(['album', t.album, W.wordAlbum]);
        let best = 0, bestWhy = null;
        for (const [f, text, wt] of fields) { const m = matchTerm(w.term, text) * wt; if (m > best) { best = m; bestWhy = [f === 'genre' ? `Genre: ${w.term}` : `“${w.term}” in ${f === 'title' ? 'title' : f === 'artist' ? 'artist' : 'album name'}`]; } }
        const sib = ctx.siblings && ctx.siblings.get(t.albumKey);
        if (sib && w.field !== 'artist') { const m = matchTerm(w.term, sib) * W.wordAlbum * 1.2; if (m > best) { best = m; bestWhy = [`“${w.term}” is another song on this album`]; } }
        if (!best && friendArtists.size) { for (const a of t.artist.split(/,\s*/)) if (friendArtists.get(norm(a)) === w.term) { best = W.artistFriend; bestWhy = [`Same artist as a “${w.term}” song`]; break; } }
        sc += best; if (best >= 1) why.push(['word', bestWhy[0]]);
      }
      for (const ini of clues.initials) {
        const f = ini.field === 'any' ? [t.name, t.artist] : [ini.field === 'title' ? t.name : ini.field === 'album' ? t.album : t.artist];
        if (f.some(x => norm(x).startsWith(ini.letter))) { sc += W.initial; why.push(['word', `Starts with ${ini.letter.toUpperCase()}`]); }
      }
      if (clues.shape) { const f = Math.max(nameShapeFit(t.artist.split(/,\s*/)[0], clues.shape), nameShapeFit(t.album, clues.shape) * 0.8); sc += W.shape * f; if (f >= 0.99) why.push(['name', 'Name fits']); }
      if (clues.playlist) { if (t.lists.includes(clues.playlist)) { sc += W.playlistNamed; why.push(['list', 'In ' + clues.playlist]); } }
      else if (clues.wantsPlaylist) { const inPl = t.lists.some(l => l !== 'Liked Songs' && l !== 'Saved albums'); if (inPl) { sc += W.playlist; why.push(['list', 'In a playlist']); } }
      out.push({ t, sc, why });
    }
    out.sort((a, b) => b.sc - a.sc || (b.t.added || 0) - (a.t.added || 0));
    return out;
  }

  function playsIn(h, r) {
    let n = 0; const a = r.from ?? -Infinity, b = r.to ?? Infinity;
    for (const k in h.m) { const ms = Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, 15); if (ms >= a - 15 * DAY && ms <= b + 15 * DAY) n += h.m[k]; }
    return n;
  }

  // ---------- listening history ----------
  // Extended history rows: {ts, ms_played, spotify_track_uri, master_metadata_track_name, master_metadata_album_artist_name, reason_end, skipped}
  // Basic history rows:    {endTime, msPlayed, trackName, artistName}
  function historyKind(rows) {
    const r = Array.isArray(rows) && rows.find(x => x && typeof x === 'object');
    if (!r) return null;
    if ('ms_played' in r && 'ts' in r) return 'extended';
    if ('msPlayed' in r && 'endTime' in r) return 'basic';
    return null;
  }
  function addHistory(agg, rows) { // agg: {byUri:{}, byName:{}, first, last, n}
    const kind = historyKind(rows); if (!kind) return 0;
    let n = 0;
    for (const r of rows) {
      const ms = kind === 'extended' ? r.ms_played : r.msPlayed;
      const name = kind === 'extended' ? r.master_metadata_track_name : r.trackName;
      const artist = kind === 'extended' ? r.master_metadata_album_artist_name : r.artistName;
      if (!name) continue; // podcasts, videos, missing metadata
      const when = parseDateMs(kind === 'extended' ? r.ts : String(r.endTime).replace(' ', 'T'));
      if (when == null) continue;
      const full = ms >= 30000;
      const skip = kind === 'extended' ? (r.skipped === true || (ms < 30000 && /fwdbtn|backbtn/.test(r.reason_end || ''))) : ms < 10000;
      const uri = kind === 'extended' ? r.spotify_track_uri : null;
      const key = uri || ('n:' + norm(name) + '|' + norm(artist));
      const h = (uri ? agg.byUri : agg.byName)[key] || ((uri ? agg.byUri : agg.byName)[key] = { p: 0, s: 0, f: when, l: when, m: {} });
      if (uri) agg.byName['n:' + norm(name) + '|' + norm(artist)] = h;
      if (full) { h.p++; const mk = new Date(when).toISOString().slice(0, 7); h.m[mk] = (h.m[mk] || 0) + 1; }
      if (skip) h.s++;
      if (when < h.f) h.f = when; if (when > h.l && (full || skip)) h.l = when;
      agg.first = Math.min(agg.first ?? when, when); agg.last = Math.max(agg.last ?? when, when); n++;
    }
    agg.n = (agg.n || 0) + n;
    return n;
  }
  const historyFor = (agg, t) => agg && ((t.id && agg.byUri[t.id]) || agg.byName['n:' + norm(t.name) + '|' + norm((t.artist || '').split(',')[0])]) || null;

  // ---------- clean-up analysis ----------
  const LIKED = 'Liked Songs', SAVED = 'Saved albums';
  const cleanTitle = s => norm(String(s || '').replace(/\s*[-–(\[]\s*((\d{4} )?(digital(ly)? )?remaster(ed)?( \d{4})?( version)?|mono( version)?|stereo( version)?|album version|deluxe( edition)?|bonus track|explicit|clean)\s*[)\]]?/gi, ''));
  function analyze(tracks, lists, opts = {}) {
    const now = opts.now ?? Date.now(), out = { albums: [], dupes: [], inPlaylist: [], skipped: [], stale: [], playlists: [] };
    const liked = tracks.filter(t => t.lists.includes(LIKED) && !t.isAlbum);
    const others = t => t.lists.filter(l => l !== LIKED && l !== SAVED);
    const plays = t => (t.h ? t.h.p : 0);
    // whole albums liked at once
    const byAlbum = new Map();
    for (const t of liked) { const a = t.adds && t.adds[LIKED]; if (a == null) continue; if (!byAlbum.has(t.albumKey)) byAlbum.set(t.albumKey, []); byAlbum.get(t.albumKey).push(t); }
    for (const [key, g] of byAlbum) {
      if (g.length < 4) continue;
      g.sort((a, b) => a.adds[LIKED] - b.adds[LIKED]);
      let run = [g[0]];
      const flush = () => {
        if (run.length >= 4) {
          const keep = t => others(t).length > 0 || plays(t) >= 5;
          out.albums.push({ key: key + '@' + run[0].adds[LIKED], album: run[0].album, artist: run[0].artist, img: run[0].img, when: run[0].adds[LIKED], tracks: run.map(t => ({ t, remove: !keep(t), reason: others(t).length ? 'in ' + others(t).slice(0, 2).join(', ') : plays(t) >= 5 ? `played ${plays(t)}×` : '' })) });
        }
      };
      for (let i = 1; i < g.length; i++) { if (g[i].adds[LIKED] - g[i - 1].adds[LIKED] <= 3 * 60e3) run.push(g[i]); else { flush(); run = [g[i]]; } }
      flush();
    }
    out.albums.sort((a, b) => b.tracks.length - a.tracks.length);
    // duplicate versions in liked songs
    const byKey = new Map();
    for (const t of liked) { const k = cleanTitle(t.name) + '|' + norm((t.artist || '').split(',')[0]); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(t); }
    for (const g of byKey.values()) {
      if (g.length < 2) continue;
      const ranked = g.slice().sort((a, b) => plays(b) - plays(a) || others(b).length - others(a).length || (a.adds[LIKED] ?? 0) - (b.adds[LIKED] ?? 0));
      out.dupes.push({ key: ranked[0].id, keep: ranked[0], tracks: ranked.slice(1).map(t => ({ t, remove: true })) });
    }
    // duplicates inside playlists
    for (const [name, meta] of Object.entries(lists)) {
      if (name === LIKED || name === SAVED) continue;
      const inList = tracks.filter(t => t.lists.includes(name));
      const same = inList.filter(t => (t.dup && t.dup[name] > 1));
      const ver = new Map(); for (const t of inList) { const k = cleanTitle(t.name) + '|' + norm((t.artist || '').split(',')[0]); if (!ver.has(k)) ver.set(k, []); ver.get(k).push(t); }
      const versions = [...ver.values()].filter(g => g.length > 1);
      if (same.length || versions.length) out.inPlaylist.push({ key: 'pl:' + name, list: name, copies: same.map(t => ({ t, n: t.dup[name], remove: true })), versions: versions.map(g => ({ keep: g[0], tracks: g.slice(1).map(t => ({ t, remove: true })) })) });
    }
    // listening-based
    if (opts.hasHistory) {
      const histStart = opts.historyFirst ?? 0;
      for (const t of liked) {
        const h = t.h;
        if (h && h.p + h.s >= 5 && h.s / (h.p + h.s) >= 0.6) out.skipped.push({ t, remove: others(t).length === 0, note: `skipped ${h.s} of ${h.p + h.s} plays` });
        else {
          const since = h ? h.l : null, saved = t.adds[LIKED];
          const yearsAgo = since != null ? (now - since) / (365 * DAY) : null;
          if (since != null && yearsAgo >= 3) out.stale.push({ t, remove: false, note: `last played ${fmtMonth(since)}` });
          else if (!h && saved != null && saved > histStart && (now - saved) / (365 * DAY) >= 2) out.stale.push({ t, remove: false, note: `never played since you saved it in ${fmtMonth(saved)}` });
        }
      }
      out.skipped.sort((a, b) => b.t.h.s - a.t.h.s);
      out.stale.sort((a, b) => (a.t.h ? a.t.h.l : 0) - (b.t.h ? b.t.h.l : 0));
    }
    // playlists
    const sets = {};
    for (const name of Object.keys(lists)) if (name !== LIKED && name !== SAVED) sets[name] = new Set(tracks.filter(t => t.lists.includes(name)).map(t => t.id));
    for (const [name, meta] of Object.entries(lists)) {
      if (name === LIKED || name === SAVED) continue;
      const n = sets[name].size, last = meta.last;
      const yrs = last != null ? (now - last) / (365 * DAY) : null;
      if (n === 0) out.playlists.push({ key: 'del:' + name, list: name, kind: 'empty', note: 'empty', remove: true });
      else if (n <= 3) out.playlists.push({ key: 'del:' + name, list: name, kind: 'tiny', note: `only ${n} song${n > 1 ? 's' : ''}`, remove: false });
      else if (yrs != null && yrs >= 3) out.playlists.push({ key: 'del:' + name, list: name, kind: 'stale', note: `${n} songs, nothing added since ${fmtMonth(last)}`, remove: false });
    }
    const names = Object.keys(sets).filter(n => sets[n].size >= 5);
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const A = sets[names[i]], B = sets[names[j]]; let inter = 0; for (const x of A) if (B.has(x)) inter++;
      const small = Math.min(A.size, B.size), jac = inter / (A.size + B.size - inter);
      if (jac >= 0.6 || inter / small >= 0.9) {
        const [into, from] = A.size >= B.size ? [names[i], names[j]] : [names[j], names[i]];
        out.playlists.push({ key: 'merge:' + from + '>' + into, list: from, into, kind: 'overlap', note: `${Math.round(inter / small * 100)}% of “${from}” is already in “${into}”`, remove: false });
      }
    }
    return out;
  }

  const Core = { norm, tokens, lev, matchTerm, parseQuery, parseDateMs, fmtMonth, fmtRange, intersect, hsl, colorScore, monoScore, COLORS, rank, nameShapeFit, DAY, playsIn, historyKind, addHistory, historyFor, cleanTitle, analyze };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core; else root.Core = Core;
})(typeof self !== 'undefined' ? self : this);
