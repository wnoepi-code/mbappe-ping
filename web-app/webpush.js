'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function toBase64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/**
 * Generates or loads a persistent P-256 VAPID key pair.
 */
function loadOrCreateVapidKeys(storagePath) {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_JWK) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
      privateJwk: JSON.parse(process.env.VAPID_PRIVATE_JWK),
      subject: process.env.VAPID_SUBJECT || 'mailto:mbappe-ping@example.com'
    };
  }

  if (fs.existsSync(storagePath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      if (saved.publicKey && saved.privateJwk) {
        return {
          publicKey: saved.publicKey,
          privateJwk: saved.privateJwk,
          subject: process.env.VAPID_SUBJECT || saved.subject || 'mailto:mbappe-ping@example.com'
        };
      }
    } catch {
      // Regenerate below if corrupted
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1'
  });

  const pubJwk = publicKey.export({ format: 'jwk' });
  const privateJwk = privateKey.export({ format: 'jwk' });

  // Uncompressed 65-byte EC point: 0x04 || x (32 bytes) || y (32 bytes)
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    fromBase64Url(pubJwk.x),
    fromBase64Url(pubJwk.y)
  ]);

  const keys = {
    publicKey: toBase64Url(rawPub),
    privateJwk,
    subject: process.env.VAPID_SUBJECT || 'mailto:mbappe-ping@example.com'
  };

  fs.mkdirSync(path.dirname(storagePath), { recursive: true });
  fs.writeFileSync(storagePath, JSON.stringify(keys, null, 2), 'utf8');
  return keys;
}

/**
 * Creates an RFC 8292 VAPID Authorization header (ES256 JWT).
 */
function createVapidAuthHeader(endpoint, vapidKeys) {
  const url = new URL(endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;

  const header = toBase64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = toBase64Url(
    JSON.stringify({
      aud: audience,
      exp,
      sub: vapidKeys.subject
    })
  );

  const signingInput = `${header}.${payload}`;
  const privateKeyObj = crypto.createPrivateKey({
    key: vapidKeys.privateJwk,
    format: 'jwk'
  });

  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKeyObj,
    dsaEncoding: 'ieee-p1363'
  });

  const jwt = `${signingInput}.${toBase64Url(signature)}`;
  return `vapid t=${jwt}, k=${vapidKeys.publicKey}`;
}

/**
 * Encrypts a push payload according to RFC 8291 (aes128gcm).
 */
function encryptPayload(subscription, payloadString) {
  const uaPublic = fromBase64Url(subscription.keys.p256dh);
  const authSecret = fromBase64Url(subscription.keys.auth);

  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscriber auth secret');
  }

  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys(); // 65-byte uncompressed point
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  // IKM derivation
  const prkKey = hmacSha256(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublic,
    asPublic
  ]);
  const ikm = hmacSha256(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));

  // CEK & NONCE derivation
  const prk = hmacSha256(salt, ikm);
  const cekInfo = Buffer.from('Content-Encoding: aes128gcm\0', 'utf8');
  const cek = hmacSha256(prk, Buffer.concat([cekInfo, Buffer.from([1])])).subarray(0, 16);

  const nonceInfo = Buffer.from('Content-Encoding: nonce\0', 'utf8');
  const nonce = hmacSha256(prk, Buffer.concat([nonceInfo, Buffer.from([1])])).subarray(0, 12);

  // Encrypt with AES-128-GCM, appending 0x02 final-record delimiter
  const plaintext = Buffer.concat([Buffer.from(payloadString, 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // RFC 8188 aes128gcm header: salt(16) || rs(4) || idlen(1) || keyid(65)
  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(4096, 0);
  const header = Buffer.concat([
    salt,
    recordSize,
    Buffer.from([asPublic.length]),
    asPublic
  ]);

  return Buffer.concat([header, encrypted, authTag]);
}

/**
 * Sends a Web Push notification to a browser/PWA push subscription.
 */
async function sendWebPush(subscription, payloadObj, vapidKeys) {
  const payloadString = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
  const body = encryptPayload(subscription, payloadString);
  const authorization = createVapidAuthHeader(subscription.endpoint, vapidKeys);

  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.length),
      TTL: '86400',
      Urgency: 'high'
    },
    body
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`Push failed (${res.status}): ${errText}`);
    err.statusCode = res.status;
    throw err;
  }

  return { statusCode: res.status };
}

module.exports = {
  loadOrCreateVapidKeys,
  createVapidAuthHeader,
  encryptPayload,
  sendWebPush,
  toBase64Url,
  fromBase64Url
};
