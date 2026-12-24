'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// --- Yapilandirma ---
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'messages.json');
const MAX_MESSAGES = 5000;
const MAX_BODY_BYTES = 8 * 1024; // 8 KB (tek mesaj icin fazlasiyla yeterli)
const MAX_TEXT_LENGTH = 2000;
const MAX_SENDER_LENGTH = 32;
const AUTO_CLEAR_MS = 48 * 60 * 60 * 1000; // 2 gun (48 saat)

function pruneOldMessages() {
  const cutoff = Date.now() - AUTO_CLEAR_MS;
  const before = messages.length;
  if (before === 0) return;

  messages = messages.filter((m) => {
    const t = Number(m.ts || m.timestamp || m.time || (m.createdAt ? Date.parse(m.createdAt) : 0));
    if (!t || Number.isNaN(t)) return true; // zaman damgasi yoksa koru
    return t >= cutoff;
  });

  if (messages.length !== before) {
    clientIdMap.clear();
    for (const m of messages) {
      if (m.cid) clientIdMap.set(m.cid, m);
    }
    try {
      const tmpFile = DATA_FILE + ".tmp";
      fs.writeFileSync(tmpFile, JSON.stringify(messages, null, 2), "utf8");
      fs.renameSync(tmpFile, DATA_FILE);
    } catch (e) {}
    console.log(`[DB] 2 gunden eski ${before - messages.length} mesaj temizlendi.`);
  }
}

setInterval(pruneOldMessages, 60 * 60 * 1000); // saatte bir kontrol et
setTimeout(pruneOldMessages, 5000); // acilistan 5 sn sonra ilk kontrol


// --- Bellek Ici Durum + Atomik JSON Kaydi ---
let messages = [];

/* MC_TG_HELPER */
const TG_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "BURAYA_BOT_TOKEN";
const TG_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "BURAYA_CHAT_ID";

function sendToTelegram(msg) {
  try {
    if (!TG_BOT_TOKEN || TG_BOT_TOKEN.includes("BURAYA_") || !TG_CHAT_ID || TG_CHAT_ID.includes("BURAYA_")) return;
    const sender = (msg && msg.sender) ? String(msg.sender) : "Bilinmeyen";
    const text = (msg && msg.text) ? String(msg.text) : "";
    const payload = JSON.stringify({
      chat_id: TG_CHAT_ID,
      text: `[mini-chat v37] ${sender}: ${text}`
    });
    fetch(`https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload
    }).catch(() => {});
  } catch {}
}
/* END_MC_TG_HELPER */

let nextId = 1;
const clientIdMap = new Map(); // cid -> message (tekrar gonderimde cift kaydi onler)

function loadMessages() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(DATA_FILE)) {
      return;
    }
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      messages = parsed;
      for (const m of messages) {
        if (typeof m.id === 'number' && m.id >= nextId) {
          nextId = m.id + 1;
        }
        if (m.cid) {
          clientIdMap.set(m.cid, m);
        }
      }
      console.log(`[DB] ${messages.length} mesaj yuklendi (son id: ${nextId - 1}).`);
    }
  } catch (err) {
    console.error('[DB] Mesajlar yuklenirken hata:', err.message);
  }
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveMessagesSync, 200);
}

function saveMessagesSync() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(messages), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (err) {
    console.error('[DB] Kayit hatasi:', err.message);
  }
}

function addMessage({ cid, sender, text }) {
  // Ayni client_id daha once kaydedildiyse mevcut mesaji don (idempotent)
  if (cid && clientIdMap.has(cid)) {
    return clientIdMap.get(cid);
  }

  const msg = {
    id: nextId++,
    cid: cid || null,
    sender,
    text,
    ts: Date.now()
  };

  messages.push(msg);
  sendToTelegram(msg);
  if (msg.cid) {
    clientIdMap.set(msg.cid, msg);
  }

  // Bellek ve dosya boyutunu sinirli tut
  if (messages.length > MAX_MESSAGES) {
    const removed = messages.splice(0, messages.length - MAX_MESSAGES);
    for (const r of removed) {
      if (r.cid) clientIdMap.delete(r.cid);
    }
  }

  scheduleSave();
  return msg;
}

// --- Yardimci HTTP Fonksiyonlari ---
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png'
};

function sendJson(req, res, statusCode, payload) {
  const json = JSON.stringify(payload);
  const acceptEncoding = req.headers['accept-encoding'] || '';
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };

  if (json.length > 256 && acceptEncoding.includes('gzip')) {
    zlib.gzip(json, (err, compressed) => {
      if (err) {
        res.writeHead(statusCode, headers);
        res.end(json);
        return;
      }
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = compressed.length;
      res.writeHead(statusCode, headers);
      res.end(compressed);
    });
  } else {
    const buf = Buffer.from(json, 'utf8');
    headers['Content-Length'] = buf.length;
    res.writeHead(statusCode, headers);
    res.end(buf);
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  // Path traversal korumasi
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isSw = safePath.endsWith('sw.js');
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': isSw ? 'no-cache' : 'public, max-age=300'
    };

    const acceptEncoding = req.headers['accept-encoding'] || '';
    if (data.length > 512 && acceptEncoding.includes('gzip')) {
      zlib.gzip(data, (zErr, compressed) => {
        if (zErr) {
          headers['Content-Length'] = data.length;
          res.writeHead(200, headers);
          res.end(data);
          return;
        }
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = compressed.length;
        res.writeHead(200, headers);
        res.end(compressed);
      });
    } else {
      headers['Content-Length'] = data.length;
      res.writeHead(200, headers);
      res.end(data);
    }
  });
}

// --- HTTP Sunucu ---

// MC_HTTP_ENDPOINTS
const _mcTyping = {};
const _mcReads = {};
const _mcReacts = {};
async function _mcReadJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}
function _mcJson(res, data) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  // CORS basliklari (APK WebView file:// ve farkli origin erisimi icin)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const pathname = parsedUrl.pathname;

  // 1. Saglik kontrolu

  if (req.method === 'POST' && pathname === '/api/typing') {
    const body = await _mcReadJson(req);
    const user = String(body.user || '').trim();
    if (user) _mcTyping[user] = Date.now();
    return _mcJson(res, { ok: true });
  }
  if (req.method === 'POST' && pathname === '/api/read') {
    const body = await _mcReadJson(req);
    const user = String(body.user || '').trim();
    const lastId = Number(body.lastId || 0);
    if (user && lastId > (_mcReads[user] || 0)) _mcReads[user] = lastId;
    return _mcJson(res, { ok: true, reads: _mcReads });
  }
  if (req.method === 'POST' && pathname === '/api/react') {
    const body = await _mcReadJson(req);
    const id = String(body.id || '').trim();
    const emoji = String(body.emoji || '').trim();
    const user = String(body.user || '').trim();
    if (id && emoji && user) {
      if (!_mcReacts[id]) _mcReacts[id] = {};
      if (_mcReacts[id][user] === emoji) delete _mcReacts[id][user];
      else _mcReacts[id][user] = emoji;
    }
    return _mcJson(res, { ok: true, reacts: _mcReacts[id] || {} });
  }
  if (req.method === 'GET' && pathname === '/api/status') {
    const now = Date.now();
    const typing = [];
    for (const k of Object.keys(_mcTyping)) {
      if (now - _mcTyping[k] < 4500) typing.push(k);
      else delete _mcTyping[k];
    }
    return _mcJson(res, { typing, reads: _mcReads, reacts: _mcReacts });
  }

  // MC_V21_RECEIPT_ROUTES
  global._mcReceipts = global._mcReceipts || {};
  if (req.method === 'GET' && pathname === '/api/receipts') {
    return _mcJson(res, { receipts: global._mcReceipts });
  }
  if (req.method === 'POST' && pathname === '/api/receipt') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const d = JSON.parse(body || '{}');
        const u = String(d.user || '').trim().toLowerCase();
        const cnt = Number(d.count) || 0;
        if (u) {
          const cur = global._mcReceipts[u] || { delivered: 0, read: 0, ts: 0 };
          if (d.type === 'delivered' && cnt > cur.delivered) cur.delivered = cnt;
          if (d.type === 'read') {
            if (cnt > cur.delivered) cur.delivered = cnt;
            if (cnt > cur.read) cur.read = cnt;
          }
          cur.ts = Date.now();
          global._mcReceipts[u] = cur;
        }
        return _mcJson(res, { ok: true, receipts: global._mcReceipts });
      } catch (e) {
        return _mcJson(res, { ok: false });
      }
    });
    return;
  }

  
  /* MC_V25_HTTP_MEDIA */
  if (!global._mcMediaStore) global._mcMediaStore = new Map();

  if (req.method === 'POST' && pathname === '/api/media') {
    let raw = '';
    let tooBig = false;
    req.on('data', chunk => {
      if (tooBig) return;
      raw += chunk;
      if (raw.length > 35 * 1024 * 1024) tooBig = true;
    });
    req.on('end', () => {
      if (tooBig) return _mcJson(res, { ok: false, error: 'Dosya cok buyuk (Max 25MB)' });
      try {
        const body = JSON.parse(raw || '{}');
        const { dataUrl, mime, viewOnce } = body;
        if (!dataUrl || typeof dataUrl !== 'string') {
          return _mcJson(res, { ok: false, error: 'Dosya bos' });
        }
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!match) return _mcJson(res, { ok: false, error: 'Gecersiz format' });
        const realMime = mime || match[1];
        const buf = Buffer.from(match[2], 'base64');
        if (buf.length > 25 * 1024 * 1024) {
          return _mcJson(res, { ok: false, error: 'Dosya 25MB uzerinde' });
        }
        const id = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
        global._mcMediaStore.set(id, { buf, mime: realMime, viewOnce: !!viewOnce, opened: false, ts: Date.now() });
        if (global._mcMediaStore.size > 150) {
          const oldestKey = global._mcMediaStore.keys().next().value;
          global._mcMediaStore.delete(oldestKey);
        }
        const kind = realMime.startsWith('video/') ? 'video' : 'image';
        return _mcJson(res, { ok: true, id, kind, viewOnce: !!viewOnce });
      } catch (e) {
        return _mcJson(res, { ok: false, error: 'Yukleme hatasi' });
      }
    });
    return;
  }

  if (pathname.startsWith('/api/media/')) {
    const parts = pathname.split('/').filter(Boolean); // ['api', 'media', id, action?]
    const id = parts[2];
    const action = parts[3] || '';

    if (req.method === 'GET' && action === 'status') {
      const item = global._mcMediaStore.get(id);
      if (!item) return _mcJson(res, { exists: false, opened: true });
      return _mcJson(res, { exists: true, opened: !!item.opened, viewOnce: !!item.viewOnce });
    }

    if (req.method === 'POST' && action === 'open') {
      const item = global._mcMediaStore.get(id);
      if (item && item.viewOnce) {
        item.opened = true;
        item.buf = null;
      }
      return _mcJson(res, { ok: true });
    }

    if (req.method === 'GET' && !action) {
      const item = global._mcMediaStore.get(id);
      if (!item || (item.viewOnce && item.opened) || !item.buf) {
        res.writeHead(410, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: false, error: 'Acildi veya suresi doldu' }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': item.mime,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(item.buf);
      return;
    }
  }
  /* END_MC_V25_HTTP_MEDIA */

  // MC_VERSION_ROUTE
  if (req.method === 'GET' && pathname === '/api/version') {
    return _mcJson(res, { version: 'v37' });
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(req, res, 200, { ok: true, count: messages.length });
    return;
  }

  // 2. Sadece after_id'den sonraki yeni mesajlari getir (Delta Polling)
  if (req.method === 'GET' && (pathname === '/api/messages' || pathname === '/messages')) {
    let afterId = parseInt(parsedUrl.searchParams.get('after_id') || '0', 10) || 0;
    /* MC_V26_AFTERID_FIX */
    const maxMsgId = messages.length ? (Number(messages[messages.length - 1].id) || 0) : 0;
    if (afterId > maxMsgId) afterId = 0;
    /* END_MC_V26_AFTERID_FIX */
    const limitParam = parseInt(parsedUrl.searchParams.get('limit') || '100', 10);
    const limit = Math.min(Math.max(limitParam || 100, 1), 300);

    // Yeni mesaj yoksa 204 No Content don (0 byte govde -> sifira yakin veri tuketimi)
    const lastServerId = messages.length > 0 ? messages[messages.length - 1].id : 0;
    if (afterId > 0 && afterId >= lastServerId) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    let result;
    if (afterId <= 0) {
      // Ilk acilista son `limit` mesaji don
      result = messages.slice(-limit);
    } else {
      // Sadece after_id'den buyuk mesajlar
      result = [];
      for (let i = 0; i < messages.length; i++) {
        if (messages[i].id > afterId) {
          result.push(messages[i]);
          if (result.length >= limit) break;
        }
      }
    }

    if (result.length === 0 && afterId > 0) {
      res.writeHead(204, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    sendJson(req, res, 200, result);
    return;
  }

  // 3. Yeni mesaj gonder (cid ile cift kayit korumali)
  
  /* MC_UNSEND_ROUTE */
  if (req.method === 'POST' && pathname === '/api/unsend') {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      try {
        const body = JSON.parse(raw || '{}');
        const ids = [body.id, body.messageId, body.cid, ...(Array.isArray(body.ids) ? body.ids : [])]
          .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
          .map(v => String(v).trim());
        const targetText = typeof body.text === 'string' ? body.text.trim() : '';

        const before = messages.length;
        if (ids.length) {
          messages = messages.filter(m => {
            if (!m) return false;
            return !ids.includes(String(m.id ?? '')) && !ids.includes(String(m.cid ?? ''));
          });
        }
        if (messages.length === before && targetText) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const mt = String(messages[i]?.text ?? '').trim();
            if (mt && (mt === targetText || targetText.includes(mt))) {
              messages.splice(i, 1);
              break;
            }
          }
        }
        if (messages.length !== before) {
          if (typeof saveMessagesSync === 'function') saveMessagesSync();
          else if (typeof saveMessages === 'function') saveMessages();
          else if (typeof persistMessages === 'function') persistMessages();
          else if (typeof MESSAGES_FILE !== 'undefined') fs.writeFileSync(MESSAGES_FILE, JSON.stringify(messages, null, 2));
        }
        return sendJson(req, res, 200, { ok: true, deleted: before - messages.length, remaining: messages.length });
      } catch (e) {
        return sendJson(req, res, 400, { ok: false, error: 'gecersiz json' });
      }
    });
    return;
  }
  /* END_MC_UNSEND_ROUTE */
  if (req.method === 'POST' && (pathname === '/api/messages' || pathname === '/messages')) {
    try {
      const body = await readJsonBody(req);
      const sender = typeof body.sender === 'string' ? body.sender.trim().slice(0, MAX_SENDER_LENGTH) : '';
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT_LENGTH) : '';
      const cid = typeof body.cid === 'string' ? body.cid.trim().slice(0, 64) : null;

      if (!sender || !text) {
        sendJson(req, res, 400, { error: 'sender ve text alanlari zorunludur.' });
        return;
      }

      const saved = addMessage({ cid, sender, text });
      sendJson(req, res, 200, saved);
    } catch (err) {
      if (err.message === 'PAYLOAD_TOO_LARGE') {
        sendJson(req, res, 413, { error: 'Mesaj cok buyuk.' });
      } else {
        sendJson(req, res, 400, { error: 'Gecersiz JSON verisi.' });
      }
    }
    return;
  }

  // 4. Statik frontend dosyalari
  if (req.method === 'GET') {
    serveStatic(req, res, pathname);
    return;
  }

  res.writeHead(405);
  res.end('Method Not Allowed');
});

// --- Baslatma & Guvenli Kapanis ---
loadMessages();


server.listen(PORT, HOST, () => {
  console.log(`Mini Chat sunucusu calisiyor: http://localhost:${PORT}`);
});

function shutdown() {
  console.log('\nSunucu kapatiliyor, mesajlar kaydediliyor...');
  saveMessagesSync();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);


