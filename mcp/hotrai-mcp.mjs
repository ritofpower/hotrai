#!/usr/bin/env node
// หอไตร MCP server: lets an AI search and read the Thai Tipitaka (ฉบับหลวง) and the Pali Siam Rath edition
// with as few tokens as possible: compact one-line results, then only the passage it needs.
//
// No dependencies (Node 18+). Speaks MCP over stdio (newline-delimited JSON-RPC), or over HTTP with --http
// (POST /mcp, for claude.ai web and mobile once deployed on a public host; see mcp/README.md).
// The search and text logic is the website's own: the block between /*CORE-START*/ and /*CORE-END*/
// in index.html is loaded as is, so the AI and the website always agree.
//
// Data: the repository folder this file sits in (../), or, when run on its own, the website
// (HOTRAI_BASE, default https://ritofpower.github.io/hotrai/).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOCAL = path.resolve(HERE, '..');
const BASE = process.env.HOTRAI_BASE || (fs.existsSync(path.join(LOCAL, 'index.html')) && fs.existsSync(path.join(LOCAL, 'idx.txt'))
  ? LOCAL : 'https://ritofpower.github.io/hotrai/');
const log = (...a) => process.stderr.write('[hotrai] ' + a.join(' ') + '\n');

// ---------- data ----------
async function readText(name) {
  if (/^https?:/.test(BASE)) {
    const url = new URL(name, BASE.endsWith('/') ? BASE : BASE + '/');
    let r;
    try { r = await fetch(url); }
    catch (e) { throw new Error(`โหลด ${url} ไม่สำเร็จ (${(e.cause && (e.cause.code || e.cause.message)) || e.message}) · ตรวจอินเทอร์เน็ต หรือ clone repo แล้วรันจากในนั้น`); }
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.text();
  }
  return fs.promises.readFile(path.join(BASE, name), 'utf8');
}
// Data files are gzip bytes stored as base64 text; volumes are TIS-620 (windows-874).
const gunzipB64 = s => zlib.gunzipSync(Buffer.from(s.replace(/\s+/g, ''), 'base64'));
let dec874 = null;
function decode874(buf) {
  try { if (!dec874) dec874 = new TextDecoder('windows-874'); return dec874.decode(buf); }
  catch (e) {
    let s = '';
    for (let i = 0; i < buf.length; i += 8192) {
      const part = buf.subarray(i, i + 8192), arr = new Array(part.length);
      for (let j = 0; j < part.length; j++) { const b = part[j]; arr[j] = b < 0x80 ? b : (b >= 0xA1 && b <= 0xFB ? 0x0E00 + b - 0xA0 : 0x3F); }
      s += String.fromCharCode.apply(null, arr);
    }
    return s;
  }
}

let C = null, IX = null, ready = null;
function init() {
  if (!ready) ready = (async () => {
    const html = await readText('index.html');
    const a = html.indexOf('/*CORE-START*/'), b = html.indexOf('/*CORE-END*/');
    if (a < 0 || b < a) throw new Error('index.html has no CORE block');
    const ctx = vm.createContext({});
    C = vm.runInContext(html.slice(a, b) + `
;({ buildQuery, parseRef, nameSearch, prepIndex, parseVol, searchVol, unitText, unitAt, isUnit, unitLabel, entryForItem,
    findMark, markAt, pageOf, pageEnd, thd, ard, SUTTA_VOL, ensureLines, unitBody, lastLE, snippetHTML, nameKey })`, ctx);
    IX = C.prepIndex(JSON.parse(gunzipB64(await readText('idx.txt')).toString('utf8')));
    log(`ready · ${IX.E.length} headings · data from ${BASE}`);
  })().catch(e => { ready = null; throw e; });
  return ready;
}
const vols = new Map();
function loadVol(ed, v) {
  const k = ed + v;
  if (!vols.has(k)) {
    const p = readText(`${ed}${String(v).padStart(2, '0')}.txt`).then(s => C.parseVol(decode874(gunzipB64(s)), ed, v));
    p.catch(() => vols.delete(k));
    vols.set(k, p);
  }
  return vols.get(k);
}

// ---------- helpers ----------
const ED = { th: 'ฉบับหลวง', pali: 'บาลีสยามรัฐ' };
const SCOPES = { all: [1, 45], vin: [1, 8], sut: [9, 33], abh: [34, 45], dn: [9, 11], mn: [12, 14], sn: [15, 19], an: [20, 24], kn: [25, 33] };
function scopeVols(scope) {
  const s = String(scope || 'all').trim().toLowerCase();
  if (SCOPES[s]) { const [a, b] = SCOPES[s]; return range(a, b); }
  const out = new Set();
  for (const part of s.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d{1,2})(?:-(\d{1,2}))?$/);
    if (!m) throw new Error(`scope "${scope}" not understood: use all, vin, sut, abh, dn, mn, sn, an, kn, or volumes like "12-14,20"`);
    for (const v of range(+m[1], +(m[2] || m[1]))) if (v >= 1 && v <= 45) out.add(v);
  }
  if (!out.size) throw new Error('scope has no volume between 1 and 45');
  return [...out].sort((x, y) => x - y);
}
function range(a, b) { const r = []; for (let v = Math.min(a, b); v <= Math.max(a, b); v++) r.push(v); return r; }
const refOf = (v, it, pt) => `${v}/${it}${pt > 1 ? '#' + pt : ''}`;
const nameOf = e => (e.num ? e.num + '. ' : '') + e.title;
function entryLine(e) {
  const where = [IX.vols[e.v - 1], e.ctx].filter(Boolean).join(' › ');
  return `${refOf(e.v, e.it, e.pt)} ${nameOf(e)}${e.code ? ` [${e.code}]` : ''} · ${C.unitLabel(e)}${e.sub ? ` · ${e.sub}` : ''} · ${where}`;
}
const unhtml = s => s.replace(/<mark>/g, '«').replace(/<\/mark>/g, '»')
  .replace(/&(amp|lt|gt|quot|#39);/g, (m, x) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[x]));
const int = (x, d, lo, hi) => { const n = Number.isFinite(+x) && x !== '' && x != null ? Math.trunc(+x) : d; return Math.max(lo, Math.min(hi, n)); };
// "12/131", "12/131#2", "MN 10", "เล่ม 12 ข้อ 131" → { v, it, pt } or a heading
function resolveRef(ref) {
  const s = String(ref || '').trim();
  let m = C.ard(s).match(/^(\d{1,2})\s*\/\s*(\d{1,5})(?:\s*#\s*(\d{1,2}))?$/);
  if (m) return { v: +m[1], it: +m[2], pt: +(m[3] || 1) };
  const r = C.parseRef(s);
  if (r && r.kind === 'item') return { v: r.v, it: r.item, pt: 1 };
  if (r && r.kind === 'code') { const e = IX.E.find(x => x.code === r.code); if (e) return { v: e.v, it: e.it, pt: e.pt, e }; }
  const hits = C.nameSearch(IX, s, null);
  if (hits.length && hits[0].s >= 900) { const e = hits[0].e; return { v: e.v, it: e.it, pt: e.pt, e }; }
  return null;
}

// ---------- tools ----------
async function toolSearch(a) {
  await init();
  const q = String(a.query || '').trim();
  if (!q) throw new Error('query is empty');
  const ed = a.edition === 'pali' ? 'pali' : 'th';
  const vs = scopeVols(a.scope), inScope = new Set(vs);
  const limit = int(a.limit, 10, 1, 50), offset = int(a.offset, 0, 0, 1e6);
  const mode = ['names', 'text'].includes(a.mode) ? a.mode : 'auto';
  const out = [];
  const ref = C.parseRef(q);
  if (ref && (ref.kind === 'item' || ref.kind === 'page' || ref.kind === 'vol')) {
    if (ref.kind === 'item') {
      const e = C.entryForItem(IX, ref.v, 1, ref.item);
      out.push(`อ้างอิงตรง ${refOf(ref.v, ref.item, 1)} · ${IX.vols[ref.v - 1]}${e ? ` · อยู่ใน ${nameOf(e)}` : ''}`, `อ่าน: read ref="${refOf(ref.v, ref.item, 1)}"`);
    } else if (ref.kind === 'vol') out.push(`เล่ม ${ref.v} · ${IX.vols[ref.v - 1]} · ดูสารบัญ: toc volume=${ref.v}`);
    else out.push(`เล่ม ${ref.v} หน้า ${ref.page} (เลขหน้าของฉบับดิจิทัลนี้) · ใช้ toc volume=${ref.v} หรือ search ด้วยคำในเนื้อหาแทน`);
    return out.join('\n');
  }
  if (mode !== 'text') {
    // a strong match (exact title, alias, prefix) hides the loose look-alikes behind it
    const all = C.nameSearch(IX, q, v => inScope.has(v)), floor = all.length ? Math.min(480, all[0].s * 0.5) : 0;
    const names = all.filter(x => x.s >= floor).slice(0, mode === 'names' ? limit : 5);
    if (names.length) out.push(`ชื่อที่ตรง (${names.length}):`, ...names.map(x => '- ' + entryLine(x.e)));
    else if (mode === 'names') out.push('ไม่พบชื่อที่ตรง');
    if (mode === 'names' || (ref && ref.kind === 'code')) return out.join('\n');
  }
  let Q = C.buildQuery(q, !!a.loose);
  if (!Q.terms.length) return out.join('\n') || 'คำค้นไม่มีตัวอักษรให้ค้น';
  const run = async Q => { const res = []; for (const v of vs) res.push(...C.searchVol(await loadVol(ed, v), Q)); return res; };
  let hits = await run(Q), autoLoose = false;
  if (!hits.length && !a.loose) { const Q2 = C.buildQuery(q, true); hits = await run(Q2); if (hits.length) { Q = Q2; autoLoose = true; } }
  hits.sort((x, y) => (y.phrase - x.phrase) || (x.v - y.v) || (x.pi - y.pi));
  const scopeName = vs.length === 45 ? 'ทั้ง 45 เล่ม' : vs.length === 1 ? `เล่ม ${vs[0]}` : `เล่ม ${vs[0]}–${vs[vs.length - 1]}${vs.length !== vs[vs.length - 1] - vs[0] + 1 ? ' (บางเล่ม)' : ''}`;
  if (!hits.length) { out.push(`ไม่พบข้อความ "${q}" ใน${ED[ed]} ${scopeName}`); return out.join('\n'); }
  const shown = hits.slice(offset, offset + limit);
  out.push(`ข้อความ: พบ ${hits.length} หน้าใน${ED[ed]} ${scopeName}${autoLoose ? ' (ไม่พบแบบตรงตัว จึงค้นแบบสะกดใกล้เคียง)' : ''}${shown.length ? ` · แสดง ${offset + 1}–${offset + shown.length}` : ''}:`);
  for (const r of shown) {
    const vol = await loadVol(ed, r.v), mk = C.markAt(vol, r.off);
    const e = C.entryForItem(IX, r.v, mk.pt, mk.n), u = e ? (C.unitAt(IX, e) || e) : null;
    out.push(`- ${refOf(r.v, mk.n, mk.pt)}${u ? ' ' + nameOf(u) : ''}${r.n > 1 ? ` (${r.n} ครั้งในหน้า)` : ''}: ${unhtml(C.snippetHTML(vol, r, Q.srcs))}`);
  }
  if (offset + limit < hits.length) out.push(`ต่อ: offset=${offset + limit}`);
  return out.join('\n');
}

async function toolRead(a) {
  await init();
  const ed = a.edition === 'pali' ? 'pali' : 'th';
  let at = a.ref ? resolveRef(a.ref) : (a.volume ? { v: int(a.volume, 1, 1, 45), it: int(a.item, 1, 0, 99999), pt: int(a.part, 1, 1, 9) } : null);
  if (!at) throw new Error(a.ref ? `ref "${a.ref}" not found: use "volume/item" like "12/131", a code like "MN 10", or an exact title` : 'give ref, or volume and item');
  if (at.v < 1 || at.v > 45) throw new Error('volume must be 1–45');
  const offset = int(a.offset, 0, 0, 1e8), max = int(a.max_chars, 6000, 500, 40000);
  const vol = await loadVol(ed, at.v);
  const unitWanted = a.unit !== 'item';
  let head = '', body = '';
  const e0 = at.e || C.entryForItem(IX, at.v, at.pt, at.it), u = unitWanted && e0 ? C.unitAt(IX, e0) : null;
  if (u) {
    const t = C.unitText(IX, vol, u, a.clean !== false);
    if (t) { head = t.head; body = t.body; }
  }
  if (!body) {   // one numbered item (outside the Sutta Pitaka, or unit=item)
    const k = C.findMark(vol, at.pt, at.it);
    if (k < 0) throw new Error(`ข้อ ${at.it}${at.pt > 1 ? ' ภาค ' + at.pt : ''} not found in ${ED[ed]} เล่ม ${at.v}`);
    const n = int(a.items, 1, 1, 50), kEnd = Math.min(vol.mOff.length, k + n);
    C.ensureLines(vol);
    const L0 = C.lastLE(vol.ls, vol.mOff[k]), end = kEnd < vol.mOff.length ? vol.mOff[kEnd] : vol.text.length;
    const L1 = C.lastLE(vol.ls, end - 1) + 1;
    body = C.unitBody(vol, L0, Math.max(L0 + 1, L1), ed === 'pali', a.clean !== false);
    const last = vol.mN[kEnd - 1];
    const e = e0;
    head = `${e ? nameOf(e) + '\n' : ''}(${ed === 'th' ? 'พระไตรปิฎก ฉบับหลวง' : 'พระไตรปิฎกบาลี ฉบับสยามรัฐ'} เล่ม ${C.thd(at.v)} ข้อ ${C.thd(at.it)}${last !== at.it ? '–' + C.thd(last) : ''}${at.pt > 1 ? ` ภาค ${C.thd(at.pt)}` : ''} · ${IX.vols[at.v - 1]})`;
    if (kEnd < vol.mOff.length) body += `\n\n[ข้อถัดไป: read ref="${refOf(at.v, vol.mN[kEnd], vol.mPart[kEnd])}" unit="item"]`;
  }
  const total = body.length, part = body.slice(offset, offset + max);
  let txt = (offset ? `${head.split('\n')[0]} (ต่อ จากตัวอักษรที่ ${offset})` : head) + '\n\n' + part;
  if (offset + max < total) txt += `\n\n[แสดง ${offset + 1}–${offset + part.length} จาก ${total} ตัวอักษร · อ่านต่อ: offset=${offset + max}]`;
  return txt;
}

async function toolToc(a) {
  await init();
  const v = int(a.volume, 0, 0, 45);
  if (!v) return `45 เล่ม:\n` + IX.vols.map((n, i) => `${i + 1} ${n}`).join('\n');
  const f = a.filter ? C.nameKey(String(a.filter)) : '';
  const arr = (IX.byVol.get(v) || []).filter(e => !f || e.key.includes(f) || (e.subKey && e.subKey.includes(f)) || e.akaKeys.some(k => k.includes(f)));
  const limit = int(a.limit, 150, 1, 1000), offset = int(a.offset, 0, 0, 1e6), shown = arr.slice(offset, offset + limit);
  const out = [`เล่ม ${v} · ${IX.vols[v - 1]} · ${arr.length} หัวข้อ${f ? ` ที่ตรงกับ "${a.filter}"` : ''} (ข้อ ชื่อ):`];
  for (const e of shown) out.push(`${e.lvl === 1 ? '# ' : e.lvl === 2 ? '## ' : ''}${e.pt > 1 ? e.it + '#' + e.pt : e.it} ${nameOf(e)}${e.code ? ` [${e.code}]` : ''}`);
  if (offset + limit < arr.length) out.push(`ต่อ: offset=${offset + limit}`);
  return out.join('\n');
}

const TOOLS = [
  {
    name: 'search',
    description: 'Search the Thai Tipitaka (45 volumes). Finds sutta titles (also aliases, codes like "MN 10", "DN 22") and text passages. ' +
      'Text matching ignores spaces, line breaks and punctuation; several words = all must be on the same page; "quoted words" = one phrase. ' +
      'Each hit is one line: ref (volume/item, "#2" = part 2 where item numbers restart) + sutta + snippet with «match». Then call read with that ref. ' +
      'A query like "12/131" or "เล่ม 12 ข้อ 131" returns the reference directly.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Thai or Pali words, a title, a code ("MN 10"), or a reference ("12/131")' },
        edition: { type: 'string', enum: ['th', 'pali'], description: 'th = ฉบับหลวง Thai (default); pali = Pali, Siam Rath edition in Thai script' },
        scope: { type: 'string', description: 'all (default), vin, sut, abh, dn, mn, sn, an, kn, or volumes like "12-14,20"' },
        mode: { type: 'string', enum: ['auto', 'names', 'text'], description: 'auto (default): best 5 titles + text hits; names: titles only (cheapest); text: passages only' },
        loose: { type: 'boolean', description: 'Tolerant spelling (tone marks, doubled letters, Pali-style spelling). Used automatically when an exact search finds nothing.' },
        limit: { type: 'integer', description: 'Hits per page, default 10, max 50' },
        offset: { type: 'integer', description: 'Skip this many text hits (paging)' }
      },
      required: ['query']
    },
    annotations: { title: 'ค้นพระไตรปิฎก', readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'read',
    description: 'Read text with its exact citation. In the Sutta Pitaka (vols 9–33) returns the whole sutta (or jataka, etc.) containing the item; ' +
      'elsewhere, or with unit="item", returns the numbered item(s). Long text is paged: max_chars per call, continue with offset.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '"12/131", "12/131#2" (part 2), a code "MN 10", or an exact title. Or use volume + item.' },
        volume: { type: 'integer', description: '1–45' },
        item: { type: 'integer', description: 'Item number (ข้อ)' },
        part: { type: 'integer', description: 'Part of the volume where item numbers restart, default 1' },
        edition: { type: 'string', enum: ['th', 'pali'], description: 'th (default) or pali' },
        unit: { type: 'string', enum: ['sutta', 'item'], description: 'sutta (default): whole sutta when in vols 9–33; item: just the numbered item(s)' },
        items: { type: 'integer', description: 'With unit="item": how many items from this one, default 1, max 50' },
        offset: { type: 'integer', description: 'Start at this character of the body (paging)' },
        max_chars: { type: 'integer', description: 'Characters to return, default 6000, max 40000' },
        clean: { type: 'boolean', description: 'Pali: drop footnote numbers and inline reference marks (default true)' }
      }
    },
    annotations: { title: 'อ่านพระไตรปิฎก', readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'toc',
    description: 'Table of contents. No volume: the 45 volume names. With volume: its headings as "item title [code]" ("#"/"##" = larger divisions), optionally filtered by a word.',
    inputSchema: {
      type: 'object',
      properties: {
        volume: { type: 'integer', description: '1–45; omit for the list of volumes' },
        filter: { type: 'string', description: 'Only headings whose title contains this' },
        limit: { type: 'integer', description: 'Default 150, max 1000' },
        offset: { type: 'integer' }
      }
    },
    annotations: { title: 'สารบัญ', readOnlyHint: true, openWorldHint: false }
  }
];
const RUN = { search: toolSearch, read: toolRead, toc: toolToc };
const INSTRUCTIONS = 'หอไตร: Thai Tipitaka, ฉบับหลวง 45 volumes and the Pali Siam Rath edition. ' +
  'Find with search (mode="names" is cheapest for titles), then read the ref it gives. Quote only text returned by read, ' +
  'and cite it as given, e.g. "พระไตรปิฎก ฉบับหลวง เล่ม ๑๒ ข้อ ๑๓๑". Item numbers match 84000.org; page numbers do not. ' +
  'The first text search loads every volume of that edition (a few seconds); later ones are fast.';

// ---------- MCP over stdio ----------
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
async function handle(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return msg && msg.id != null ? { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } } : null;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return null;   // notifications need no answer
  const ok = result => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize': {
      const want = params && params.protocolVersion;
      init().catch(e => log('load failed:', e.message));   // warm up while the client finishes connecting
      return ok({ protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'hotrai', title: 'หอไตร พระไตรปิฎก', version: VERSION }, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      const fn = RUN[params && params.name];
      if (!fn) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params && params.name}` } };
      try { return ok({ content: [{ type: 'text', text: await fn(params.arguments || {}) }] }); }
      catch (e) { return ok({ content: [{ type: 'text', text: 'ผิดพลาด: ' + (e && e.message || e) }], isError: true }); }
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}
// One JSON-RPC message or batch in, its answer (or null for notifications only) out.
async function answer(msg) {
  const list = Array.isArray(msg) ? msg : [msg];
  const rs = (await Promise.all(list.map(m => handle(m).catch(e => ({ jsonrpc: '2.0', id: m && m.id, error: { code: -32603, message: String(e && e.message || e) } })))))
    .filter(Boolean);
  return rs.length ? (Array.isArray(msg) ? rs : rs[0]) : null;
}

if (process.argv.includes('--http')) serveHttp(); else serveStdio();

function serveStdio() {
  let buf = '', pending = 0, ended = false;
  const maybeExit = () => { if (ended && !pending) process.exit(0); };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk; let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      pending++;
      answer(msg).then(r => { if (r) send(r); }).finally(() => { pending--; maybeExit(); });
    }
  });
  process.stdin.on('end', () => { ended = true; maybeExit(); });   // answer what is still running, then leave
  log(`หอไตร MCP ${VERSION} · stdio · data: ${BASE}`);
}

// ---------- MCP over HTTP (Streamable HTTP, stateless, JSON answers) for claude.ai web and mobile ----------
// POST /mcp takes a JSON-RPC message and answers with JSON; there are no sessions and no server-initiated stream.
// The data is public and read-only, so there is no login; any origin may call it.
async function serveHttp() {
  const http = await import('node:http');
  const port = +process.env.PORT || 8787, host = process.env.HOST || '0.0.0.0';
  const HEAD = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Protocol-Version, Mcp-Session-Id', 'Cache-Control': 'no-store' };
  const reply = (res, code, body, type) => {
    res.writeHead(code, { ...HEAD, ...(body != null ? { 'Content-Type': type || 'application/json; charset=utf-8' } : {}), ...(code === 405 ? { Allow: 'POST, OPTIONS' } : {}) });
    res.end(body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return reply(res, 204);
    if (p === '/' || p === '/health') {
      let st = 'กำลังโหลดข้อมูล';
      try { await Promise.race([init(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 50))]); st = `พร้อม · ${IX.E.length} หัวข้อ`; } catch (e) { /* still loading */ }
      return reply(res, 200, `หอไตร MCP ${VERSION} · ${st}\nเพิ่มใน claude.ai เป็น custom connector ด้วย URL: https://${req.headers.host || 'host'}/mcp\n`, 'text/plain; charset=utf-8');
    }
    if (p !== '/mcp') return reply(res, 404, { error: 'not found · MCP endpoint is /mcp' });
    if (req.method !== 'POST') return reply(res, 405);
    let size = 0; const chunks = [];
    try {
      for await (const c of req) { size += c.length; if (size > 1e6) return reply(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request too large' } }); chunks.push(c); }
    } catch (e) { return; }
    let msg;
    try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch (e) { return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const r = await answer(msg);
    return r ? reply(res, 200, r) : reply(res, 202);
  });
  server.requestTimeout = 120000;
  server.listen(port, host, () => log(`หอไตร MCP ${VERSION} · http://${host}:${port}/mcp · data: ${BASE}`));
  init().catch(e => log('load failed:', e.message));
  // Load every Thai volume in the background, so the first full-text search after a cold start is quick.
  if (process.env.HOTRAI_PRELOAD !== '0') init().then(async () => { for (let v = 1; v <= 45; v++) await loadVol('th', v).catch(() => {}); log('preloaded ฉบับหลวง'); }).catch(() => {});
}
