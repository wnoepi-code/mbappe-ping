'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

// Isolate test data dir
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbappe-ping-test-'));
process.env.DATA_DIR = tmpDir;

const {
  loadOrCreateVapidKeys,
  createVapidAuthHeader,
  encryptPayload,
  toBase64Url,
  fromBase64Url
} = require('./webpush');
const { createServer, normalizeRoom } = require('./server');

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function testVapidAndRfc8291() {
  const vapidKeys = loadOrCreateVapidKeys(path.join(tmpDir, 'vapid-unit.json'));
  const rawPub = fromBase64Url(vapidKeys.publicKey);
  assert.strictEqual(rawPub.length, 65, 'VAPID public key must be 65 bytes uncompressed');
  assert.strictEqual(rawPub[0], 0x04, 'VAPID public key must start with 0x04');

  // Verify ES256 JWT signature
  const authHeader = createVapidAuthHeader('https://web.push.apple.com/QBSomeEndpoint', vapidKeys);
  const match = authHeader.match(/^vapid t=([^,]+), k=(.+)$/);
  assert(match, 'Authorization header format mismatch');
  const jwt = match[1];
  const [h, p, s] = jwt.split('.');
  const decodedPayload = JSON.parse(fromBase64Url(p).toString('utf8'));
  assert.strictEqual(decodedPayload.aud, 'https://web.push.apple.com');

  const pubKeyObj = crypto.createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(rawPub.subarray(1, 33)),
      y: toBase64Url(rawPub.subarray(33, 65))
    },
    format: 'jwk'
  });
  const sigValid = crypto.verify(
    'sha256',
    Buffer.from(`${h}.${p}`, 'utf8'),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    fromBase64Url(s)
  );
  assert.strictEqual(sigValid, true, 'VAPID ES256 JWT signature must verify');

  // Verify RFC 8291 aes128gcm round-trip decryption
  const uaEcdh = crypto.createECDH('prime256v1');
  const uaPublic = uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const subscription = {
    endpoint: 'https://web.push.apple.com/test',
    keys: {
      p256dh: toBase64Url(uaPublic),
      auth: toBase64Url(authSecret)
    }
  };
  const originalText = JSON.stringify({ title: 'Mbappé Alert', senderName: 'Balikesir' });
  const encrypted = encryptPayload(subscription, originalText);

  const salt = encrypted.subarray(0, 16);
  const rs = encrypted.readUInt32BE(16);
  const idlen = encrypted[20];
  assert.strictEqual(rs, 4096);
  assert.strictEqual(idlen, 65);
  const asPublic = encrypted.subarray(21, 21 + idlen);
  const ciphertextWithTag = encrypted.subarray(21 + idlen);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const authTag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);

  const sharedSecret = uaEcdh.computeSecret(asPublic);
  const prkKey = hmacSha256(authSecret, sharedSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = hmacSha256(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmacSha256(salt, ikm);
  const cek = hmacSha256(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmacSha256(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([1])])).subarray(0, 12);

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.strictEqual(decrypted[decrypted.length - 1], 0x02, 'RFC 8291 delimiter must be 0x02');
  const recoveredText = decrypted.subarray(0, decrypted.length - 1).toString('utf8');
  assert.strictEqual(recoveredText, originalText, 'Decrypted Web Push payload must match original');
  console.log('✓ VAPID ES256 JWT & RFC 8291 aes128gcm encryption verified');
}

function connectSse(url) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(url, (res) => {
      assert.strictEqual(res.statusCode, 200);
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop();
        for (const block of blocks) {
          let eventName = 'message';
          let dataStr = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            if (line.startsWith('data:')) dataStr += line.slice(5).trim();
          }
          if (dataStr) {
            events.push({ event: eventName, data: JSON.parse(dataStr) });
          }
        }
      });
      resolve({
        events,
        close: () => req.destroy()
      });
    });
    req.on('error', reject);
  });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('Timed out waiting for condition');
}

async function testServerEndToEnd() {
  assert.strictEqual(normalizeRoom('  Balikesir Ankara 99!! '), 'balikesir-ankara-99');

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Check health, vapid, static assets
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.strictEqual(health.ok, true);

    const vapid = await (await fetch(`${base}/api/vapid-public-key`)).json();
    assert(vapid.publicKey && vapid.publicKey.length > 60);

    const imgRes = await fetch(`${base}/assets/mbappe.jpg`);
    assert.strictEqual(imgRes.status, 200);
    assert.strictEqual(imgRes.headers.get('content-type'), 'image/jpeg');
    assert((await imgRes.arrayBuffer()).byteLength > 10000);

    const swRes = await fetch(`${base}/sw.js`);
    assert.strictEqual(swRes.status, 200);

    const manifestRes = await fetch(`${base}/manifest.json`);
    assert.strictEqual(manifestRes.status, 200);
    console.log('✓ Static PWA files, Service Worker, manifest, and mbappe.jpg verified');

    // 2. Connect Android (Balikesir) and iPhone (Ankara)
    const room = 'balikesir-ankara-99';
    const androidPhone = await connectSse(`${base}/api/events?room=${room}&deviceId=android-1&name=AndroidFriend`);
    const iphone = await connectSse(`${base}/api/events?room=${room}&deviceId=iphone-2&name=iPhoneFriend`);

    await waitFor(() =>
      androidPhone.events.some((e) => e.event === 'presence' && e.data.onlineCount === 2) &&
      iphone.events.some((e) => e.event === 'presence' && e.data.onlineCount === 2)
    );
    console.log('✓ Two-phone live SSE presence verified (onlineCount = 2)');

    // 3. Android presses button -> iPhone receives ping, Android does NOT receive its own ping
    const ping1 = await (await fetch(`${base}/api/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, senderId: 'android-1', senderName: 'AndroidFriend' })
    })).json();
    assert.strictEqual(ping1.ok, true);
    assert.strictEqual(ping1.sseDelivered, 1);

    await waitFor(() => iphone.events.some((e) => e.event === 'ping' && e.data.senderName === 'AndroidFriend'));
    assert.strictEqual(androidPhone.events.filter((e) => e.event === 'ping').length, 0);

    // 4. iPhone presses button -> Android receives ping, iPhone does NOT receive its own ping
    const ping2 = await (await fetch(`${base}/api/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, senderId: 'iphone-2', senderName: 'iPhoneFriend' })
    })).json();
    assert.strictEqual(ping2.ok, true);
    assert.strictEqual(ping2.sseDelivered, 1);

    await waitFor(() => androidPhone.events.some((e) => e.event === 'ping' && e.data.senderName === 'iPhoneFriend'));
    assert.strictEqual(iphone.events.filter((e) => e.event === 'ping').length, 1);
    console.log('✓ Bidirectional Android <-> iPhone instant popup ping verified');

    // 5. Subscribe / Unsubscribe persistence check
    const subRes = await (await fetch(`${base}/api/subscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        room,
        deviceId: 'iphone-2',
        name: 'iPhoneFriend',
        subscription: {
          endpoint: 'https://web.push.apple.com/test-sub',
          keys: { p256dh: 'dummy-p256dh', auth: 'dummy-auth' }
        }
      })
    })).json();
    assert.strictEqual(subRes.ok, true);
    assert.strictEqual(subRes.subscribedCount, 1);

    const unsubRes = await (await fetch(`${base}/api/unsubscribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, deviceId: 'iphone-2' })
    })).json();
    assert.strictEqual(unsubRes.ok, true);
    console.log('✓ Web Push subscription storage & cleanup verified');

    androidPhone.close();
    iphone.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  testVapidAndRfc8291();
  await testServerEndToEnd();
  console.log('\nALL TESTS PASSED!');
})().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
