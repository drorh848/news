// fetch-news.mjs
// רץ ב-GitHub Actions כל 15 דקות: מושך פידים, מתרגם כותרות באנגלית, שומר ל-news.json
// ידיעות נשמרות 24 שעות ממועד הפרסום ואז נמחקות

import fs from 'node:fs';

const OUT_FILE = 'news.json';
const KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_PER_CAT = 400;
const FETCH_TIMEOUT = 20000;

function gn(q) {
  return 'https://news.google.com/rss/search?q=' + encodeURIComponent(q + ' when:1d') + '&hl=he&gl=IL&ceid=IL:he';
}

const FEEDS = {
  il: [
    { id: 'ynet',   name: 'ynet',      color: '#dc2626', url: 'https://www.ynet.co.il/Integration/StoryRss1854.xml' },
    { id: 'n12',    name: 'N12',       color: '#7c3aed', url: gn('site:n12.co.il') },
    { id: 'c14',    name: 'ערוץ 14',   color: '#0891b2', url: gn('site:c14.co.il OR site:now14.co.il') },
    { id: 'walla',  name: 'וואלה',     color: '#ea580c', url: gn('site:walla.co.il') },
    { id: 'maariv', name: 'מעריב',     color: '#2563eb', url: gn('site:maariv.co.il') },
    { id: 'kan',    name: 'כאן חדשות', color: '#16a34a', url: gn('site:kan.org.il') }
  ],
  world: [
    { id: 'gnworld', name: 'עולם', color: null, multiSource: true,
      url: 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=he&gl=IL&ceid=IL:he' }
  ],
  ai: [
    { id: 'geektime',  name: 'גיקטיים',     color: '#0ea5e9', url: gn('site:geektime.co.il') },
    { id: 'ynetdig',   name: 'ynet דיגיטל', color: '#dc2626', url: gn('site:ynet.co.il בינה מלאכותית OR טכנולוגיה') },
    { id: 'calcalist', name: 'כלכליסט',     color: '#b45309', url: gn('site:calcalist.co.il בינה מלאכותית OR טכנולוגיה') },
    { id: 'gnai',      name: 'בינה מלאכותית', color: null, multiSource: true, url: gn('"בינה מלאכותית"') },
    { id: 'verge',     name: 'The Verge',   color: '#a21caf', lang: 'en', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
    { id: 'techcrunch',name: 'TechCrunch',  color: '#15803d', lang: 'en', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' }
  ]
};

/* ---------- עזרים ---------- */
function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}
function clean(s) {
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decodeEntities(s);
  s = s.replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}
function tag(block, name) {
  const m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
  return m ? clean(m[1]) : '';
}
function norm(t) {
  return (t || '').replace(/[\s"'״׳“”‘’.,:;!?\-–—|()\[\]]/g, '').toLowerCase();
}

async function getText(url) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36',
      'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
    }
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return await r.text();
}

/* ---------- פענוח RSS / Atom ---------- */
function parseFeed(xml, feed) {
  const out = [];
  const isAtom = !/<item[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const blocks = xml.match(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) || [];

  for (const b of blocks) {
    let title = tag(b, 'title');
    let link = '';
    if (isAtom) {
      const alt = b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)
               || b.match(/<link[^>]*href=["']([^"']+)["']/i);
      link = alt ? decodeEntities(alt[1]) : '';
    } else {
      link = tag(b, 'link');
      if (!link) { const g = tag(b, 'guid'); if (/^https?:/.test(g)) link = g; }
    }
    const dateStr = isAtom ? (tag(b, 'published') || tag(b, 'updated')) : (tag(b, 'pubDate') || tag(b, 'dc:date'));
    let pub = Date.parse(dateStr);
    if (isNaN(pub) || pub > Date.now()) pub = Date.now();

    let src = feed.name;
    const srcName = tag(b, 'source');
    if (srcName) {
      if (feed.multiSource) src = srcName;
      if (title.endsWith(' - ' + srcName)) title = title.slice(0, -(srcName.length + 3)).trim();
    }
    if (!title || !link) continue;

    out.push({
      key: feed.id + '|' + norm(title),
      title,
      link,
      pub,
      src,
      color: feed.color || null,
      lang: feed.lang || 'he'
    });
  }
  return out;
}

/* ---------- תרגום ---------- */
async function translate(text) {
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=iw&dt=t&q=' + encodeURIComponent(text);
  const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!r.ok) throw new Error('translate HTTP ' + r.status);
  const data = await r.json();
  const result = (data[0] || []).map(seg => seg[0]).join('').trim();
  if (!result) throw new Error('empty translation');
  return result;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- ריצה ---------- */
let db = { updated: 0, items: { il: [], world: [], ai: [] }, errors: { il: [], world: [], ai: [] } };
try {
  const old = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
  if (old && old.items) db.items = { il: [], world: [], ai: [], ...old.items };
} catch (e) { /* ריצה ראשונה */ }

const now = Date.now();

for (const cat of Object.keys(FEEDS)) {
  const map = new Map(db.items[cat].map(x => [x.key, x]));
  const errors = [];

  const results = await Promise.all(FEEDS[cat].map(async f => {
    try {
      const items = parseFeed(await getText(f.url), f);
      if (!items.length) throw new Error('no items');
      console.log(`[${cat}] ${f.name}: ${items.length}`);
      return items;
    } catch (e) {
      console.log(`[${cat}] ${f.name}: ERROR ${e.message}`);
      errors.push(f.name);
      return [];
    }
  }));

  for (const list of results) {
    for (const n of list) {
      if (now - n.pub > KEEP_MS) continue;
      if (map.has(n.key)) continue;
      n.added = now;
      map.set(n.key, n);
    }
  }

  // תרגום כותרות באנגלית שעוד לא תורגמו
  for (const item of map.values()) {
    if (item.lang === 'en' && !item.translated) {
      try {
        item.origTitle = item.title;
        item.title = await translate(item.title);
        item.translated = true;
        await sleep(300);
      } catch (e) {
        console.log('translate failed: ' + e.message);
        item.title = item.origTitle || item.title;
      }
    }
  }

  db.items[cat] = [...map.values()]
    .filter(x => now - x.pub < KEEP_MS)
    .sort((a, b) => b.pub - a.pub)
    .slice(0, MAX_PER_CAT);
  db.errors[cat] = errors;
}

db.updated = now;
fs.writeFileSync(OUT_FILE, JSON.stringify(db));
console.log('saved', Object.fromEntries(Object.entries(db.items).map(([k, v]) => [k, v.length])));
