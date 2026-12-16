'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { loadOrCreateVapidKeys, sendWebPush } = require('./webpush');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SUBS_FILE = path.join(DATA_DIR, 'subscriptions.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');

const vapidKeys = loadOrCreateVapidKeys(VAPID_FILE);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp'
};

// room -> Map<deviceId, { res, deviceId, name, connectedAt }>
const liveRooms = new Map();

// room -> Map<deviceId, { deviceId, name, subscription, updatedAt }>
const pushRooms = new Map();

function normalizeRoom(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function sanitizeShortText(raw, fallback, maxLen = 32) {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.trim().slice(0, maxLen);
  return cleaned || fallback;
}

function loadSubscriptions() {
  if (!fs.existsSync(SUBS_FILE)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
    for (const [room, entries] of Object.entries(parsed)) {
      const map = new Map();
      for (const [deviceId, item] of Object.entries(entries)) {
        if (item && item.subscription && item.subscription.endpoint) {
          map.set(deviceId, item);
        }
      }
      if (map.size > 0) pushRooms.set(room, map);
    }
  } catch (err) {
    console.error('[subs] Failed to load subscriptions:', err.message);
  }
}

function saveSubscriptions() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const out = {};
    for (const [room, map] of pushRooms.entries()) {
      if (map.size > 0) {
        out[room] = Object.fromEntries(map.entries());
      }
    }
    fs.writeFileSync(SUBS_FILE, JSON.stringify(out, null, 2), 'utf8');
  } catch (err) {
    console.error('[subs] Failed to save subscriptions:', err.message);
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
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
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function writeSse(res, eventName, dataObj) {
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function broadcastPresence(room) {
  const clients = liveRooms.get(room);
  if (!clients) return;
  const members = Array.from(clients.values()).map((c) => ({
    deviceId: c.deviceId,
    name: c.name
  }));
  const payload = {
    room,
    onlineCount: members.length,
    members
  };
  for (const [deviceId, client] of clients.entries()) {
    if (!writeSse(client.res, 'presence', payload)) {
      clients.delete(deviceId);
    }
  }
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      // Fallback to index.html for unknown app routes
      const indexFile = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(indexFile, (indexErr, content) => {
        if (indexErr) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(content);
      });
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Access-Control-Allow-Origin': '*'
    };

    if (relPath === '/sw.js') {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      headers['Service-Worker-Allowed'] = '/';
    } else if (ext === '.jpg' || ext === '.png' || ext === '.webp') {
      headers['Cache-Control'] = 'public, max-age=86400';
    } else {
      headers['Cache-Control'] = 'no-cache';
    }

    res.writeHead(200, headers);
    fs.createReadStream(fullPath).pipe(res);
  });
}

function createServer() {
  loadSubscriptions();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        roomsActive: liveRooms.size,
        pushRooms: pushRooms.size,
        time: Date.now()
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/vapid-public-key') {
      sendJson(res, 200, { publicKey: vapidKeys.publicKey });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      const room = normalizeRoom(reqUrl.searchParams.get('room') || '');
      const deviceId = sanitizeShortText(reqUrl.searchParams.get('deviceId') || '', `dev-${Date.now()}`, 64);
      const name = sanitizeShortText(reqUrl.searchParams.get('name') || '', 'Friend', 32);

      if (!room) {
        sendJson(res, 400, { error: 'Missing or invalid room code' });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
      });
      res.flushHeaders?.();

      if (!liveRooms.has(room)) {
        liveRooms.set(room, new Map());
      }
      const roomMap = liveRooms.get(room);
      const prev = roomMap.get(deviceId);
      if (prev && prev.res !== res) {
        try { prev.res.end(); } catch {}
      }

      const clientRecord = { res, deviceId, name, connectedAt: Date.now() };
      roomMap.set(deviceId, clientRecord);

      writeSse(res, 'connected', { room, deviceId, time: Date.now() });
      broadcastPresence(room);

      const keepAlive = setInterval(() => {
        if (!writeSse(res, 'heartbeat', { t: Date.now() })) {
          clearInterval(keepAlive);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(keepAlive);
        const currentMap = liveRooms.get(room);
        if (currentMap && currentMap.get(deviceId)?.res === res) {
          currentMap.delete(deviceId);
          if (currentMap.size === 0) {
            liveRooms.delete(room);
          } else {
            broadcastPresence(room);
          }
        }
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/subscribe') {
      try {
        const body = await readJsonBody(req);
        const room = normalizeRoom(body.room || '');
        const deviceId = sanitizeShortText(body.deviceId || '', '', 64);
        const name = sanitizeShortText(body.name || '', 'Friend', 32);
        const subscription = body.subscription;

        if (!room || !deviceId || !subscription || !subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
          sendJson(res, 400, { error: 'Invalid subscription payload' });
          return;
        }

        if (!pushRooms.has(room)) {
          pushRooms.set(room, new Map());
        }
        pushRooms.get(room).set(deviceId, {
          deviceId,
          name,
          subscription,
          updatedAt: Date.now()
        });
        saveSubscriptions();

        sendJson(res, 200, { ok: true, subscribedCount: pushRooms.get(room).size });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/unsubscribe') {
      try {
        const body = await readJsonBody(req);
        const room = normalizeRoom(body.room || '');
        const deviceId = sanitizeShortText(body.deviceId || '', '', 64);
        if (room && deviceId && pushRooms.has(room)) {
          pushRooms.get(room).delete(deviceId);
          if (pushRooms.get(room).size === 0) pushRooms.delete(room);
          saveSubscriptions();
        }
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/ping') {
      try {
        const body = await readJsonBody(req);
        const room = normalizeRoom(body.room || '');
        const senderId = sanitizeShortText(body.senderId || '', 'unknown', 64);
        const senderName = sanitizeShortText(body.senderName || '', 'Your Friend', 32);
        const testSelf = Boolean(body.testSelf);

        if (!room) {
          sendJson(res, 400, { error: 'Missing or invalid room code' });
          return;
        }

        const pingEvent = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          room,
          senderId,
          senderName,
          ts: Date.now(),
          imageUrl: '/assets/mbappe.jpg'
        };

        // 1. Broadcast over real-time SSE (instant popup in open PWA + Native Android Overlay!)
        let sseDelivered = 0;
        const clients = liveRooms.get(room);
        if (clients) {
          for (const [deviceId, client] of clients.entries()) {
            if (!testSelf && deviceId === senderId) continue;
            if (writeSse(client.res, 'ping', pingEvent)) {
              sseDelivered += 1;
            }
          }
        }

        // 2. Send Web Push Notifications (wakes up closed iPhone & Android PWAs!)
        let pushSent = 0;
        let pushFailed = 0;
        const subs = pushRooms.get(room);
        if (subs && subs.size > 0) {
          const pushPayload = {
            title: `${senderName} sent you Mbappé! ⚽🚨`,
            body: 'Tap to pop up the full-screen image now!',
            senderName,
            room,
            pingId: pingEvent.id,
            ts: pingEvent.ts,
            image: '/assets/mbappe.jpg',
            icon: '/assets/icon-192.png'
          };

          const staleIds = [];
          await Promise.all(
            Array.from(subs.entries()).map(async ([deviceId, entry]) => {
              if (!testSelf && deviceId === senderId) return;
              try {
                await sendWebPush(entry.subscription, pushPayload, vapidKeys);
                pushSent += 1;
              } catch (err) {
                pushFailed += 1;
                if (err.statusCode === 404 || err.statusCode === 410) {
                  staleIds.push(deviceId);
                }
              }
            })
          );

          if (staleIds.length > 0) {
            for (const id of staleIds) subs.delete(id);
            if (subs.size === 0) pushRooms.delete(room);
            saveSubscriptions();
          }
        }

        sendJson(res, 200, {
          ok: true,
          pingId: pingEvent.id,
          sseDelivered,
          pushSent,
          pushFailed,
          onlineCount: clients ? clients.size : 0
        });
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (req.method === 'GET') {
      serveStatic(req, res, pathname);
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  });

  return server;
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`Mbappe Ping server running at http://${HOST}:${PORT}`);
  });
}

module.exports = { createServer, normalizeRoom };
