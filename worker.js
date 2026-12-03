// Cover Recall: runs the CLIP image/text model off the main thread.
import { AutoTokenizer, CLIPTextModelWithProjection, AutoProcessor, CLIPVisionModelWithProjection, RawImage, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

const MODEL = 'Xenova/clip-vit-base-patch32';
env.allowLocalModels = false;

const files = {};
const progress = p => {
  if (p.status !== 'progress' || !p.total) return;
  files[p.file] = [p.loaded, p.total];
  let l = 0, t = 0; for (const k in files) { l += files[k][0]; t += files[k][1]; }
  postMessage({ type: 'dl', loaded: l, total: t });
};

let tok, tm, proc, vm;
const ready = (async () => {
  [tok, tm, proc, vm] = await Promise.all([
    AutoTokenizer.from_pretrained(MODEL),
    CLIPTextModelWithProjection.from_pretrained(MODEL, { dtype: 'q8', progress_callback: progress }),
    AutoProcessor.from_pretrained(MODEL),
    CLIPVisionModelWithProjection.from_pretrained(MODEL, { dtype: 'q8', progress_callback: progress }),
  ]);
  postMessage({ type: 'ready' });
})().catch(e => postMessage({ type: 'fatal', msg: String((e && e.message) || e) }));

const norm = a => { let s = 0; for (const v of a) s += v * v; s = Math.sqrt(s) || 1; return a.map(v => v / s); };

async function palette(blob) {
  try {
    const bm = await createImageBitmap(blob, { resizeWidth: 24, resizeHeight: 24 });
    const c = new OffscreenCanvas(24, 24), x = c.getContext('2d'); x.drawImage(bm, 0, 0);
    const d = x.getImageData(0, 0, 24, 24).data, h = {};
    for (let i = 0; i < d.length; i += 4) { const k = (d[i] >> 5) + ',' + (d[i + 1] >> 5) + ',' + (d[i + 2] >> 5); h[k] = (h[k] || 0) + 1; }
    return Object.entries(h).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => [...k.split(',').map(v => v * 32 + 16), n / 576]);
  } catch { return null; }
}

const texts = [], imgs = [], pre = new Map();
let busy = false;
const grab = it => {
  if (!pre.has(it.key)) pre.set(it.key, fetch(it.url, { mode: 'cors' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); }));
  return pre.get(it.key);
};

async function loop() {
  if (busy) return; busy = true;
  await ready;
  while (texts.length || imgs.length) {
    if (texts.length) {           // searches jump the queue
      const { id, text } = texts.shift();
      try {
        const { text_embeds } = await tm(tok(Array.isArray(text) ? text : [text], { padding: true, truncation: true }));
        const rows = text_embeds.tolist().map(norm);
        const e = new Float32Array(norm(rows[0].map((_, j) => rows.reduce((s, r) => s + r[j], 0))));
        postMessage({ type: 'text', id, emb: e }, [e.buffer]);
      } catch (err) { postMessage({ type: 'text', id, error: String(err) }); }
      continue;
    }
    const it = imgs.shift();
    for (let i = 0; i < 6 && i < imgs.length; i++) grab(imgs[i]);
    try {
      const blob = await grab(it); pre.delete(it.key);
      const [img, color] = await Promise.all([RawImage.fromBlob(blob), palette(blob)]);
      const { image_embeds } = await vm(await proc(img));
      const e = new Float32Array(norm(Array.from(image_embeds.data)));
      postMessage({ type: 'img', key: it.key, emb: e, color }, [e.buffer]);
    } catch (err) { pre.delete(it.key); postMessage({ type: 'img', key: it.key, error: String(err) }); }
  }
  busy = false;
  postMessage({ type: 'idle' });
}

onmessage = ({ data }) => {
  if (data.type === 'text') texts.push(data);
  else if (data.type === 'imgs') imgs.push(...data.items);
  loop();
};
