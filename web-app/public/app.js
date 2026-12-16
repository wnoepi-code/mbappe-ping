'use strict';

(() => {
  const NTFY_BASE = 'https://ntfy.sh';
  const NTFY_TOPIC_PREFIX = 'mbappe-ping-v1-';

  const els = {
    statusPill: document.getElementById('status-pill'),
    statusText: document.getElementById('status-text'),
    roomBadge: document.getElementById('room-badge'),
    presenceText: document.getElementById('presence-text'),
    sendBtn: document.getElementById('send-btn'),
    feedbackMsg: document.getElementById('feedback-msg'),
    testPopupBtn: document.getElementById('test-popup-btn'),
    copyLinkBtn: document.getElementById('copy-link-btn'),
    nameInput: document.getElementById('name-input'),
    roomInput: document.getElementById('room-input'),
    randomRoomBtn: document.getElementById('random-room-btn'),
    modeSelect: document.getElementById('mode-select'),
    connectBtn: document.getElementById('connect-btn'),
    pushCard: document.getElementById('push-card'),
    iosInstallHint: document.getElementById('ios-install-hint'),
    enablePushBtn: document.getElementById('enable-push-btn'),
    pushStatusText: document.getElementById('push-status-text'),
    overlay: document.getElementById('mbappe-overlay'),
    overlaySender: document.getElementById('overlay-sender'),
    overlayCloseTop: document.getElementById('overlay-close-top'),
    overlayCloseBottom: document.getElementById('overlay-close-bottom')
  };

  function getOrCreateDeviceId() {
    let id = localStorage.getItem('mbappe_device_id');
    if (!id) {
      id = `dev-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
      localStorage.setItem('mbappe_device_id', id);
    }
    return id;
  }

  function normalizeRoom(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64);
  }

  function randomRoomCode() {
    const words = ['mbappe', 'goal', 'turbo', 'match', 'ping', 'nitro'];
    const w = words[Math.floor(Math.random() * words.length)];
    const rand = Math.random().toString(36).slice(2, 8);
    return `${w}-${rand}`;
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  const deviceId = getOrCreateDeviceId();
  let eventSource = null;
  let reconnectTimer = null;
  let swRegistration = null;
  let lastPopupTs = 0;

  const state = {
    name: localStorage.getItem('mbappe_name') || '',
    room: localStorage.getItem('mbappe_room') || '',
    mode: localStorage.getItem('mbappe_mode') || 'server'
  };

  // Preload image into memory so popup renders instantly with zero flicker
  const preloadedImg = new Image();
  preloadedImg.src = 'assets/mbappe.jpg';

  function setStatus(kind, text) {
    els.statusPill.className = `status-pill ${kind}`;
    els.statusText.textContent = text;
  }

  function setFeedback(text) {
    els.feedbackMsg.textContent = text;
  }

  function playAlertSound() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const notes = [660, 880, 1174];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.08);
        gain.gain.setValueAtTime(0.18, now + idx * 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.08);
        osc.stop(now + idx * 0.08 + 0.17);
      });
    } catch {
      // AudioContext may require a prior gesture on iOS
    }
  }

  function showMbappePopup(senderName = 'Your Friend') {
    const now = Date.now();
    if (now - lastPopupTs < 350) return; // Dedupe simultaneous SSE + SW postMessage
    lastPopupTs = now;

    els.overlaySender.textContent = `${senderName} sent Mbappé!`;
    els.overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    if (navigator.vibrate) {
      navigator.vibrate([200, 70, 200, 70, 300]);
    }
    playAlertSound();
  }

  function hideMbappePopup() {
    els.overlay.classList.add('hidden');
    document.body.style.overflow = '';
  }

  function disconnectStream() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  function connectStream() {
    disconnectStream();
    const room = normalizeRoom(state.room);
    if (!room) {
      els.roomBadge.textContent = 'Room: not set';
      els.presenceText.textContent = 'Enter a room code below';
      els.sendBtn.disabled = true;
      setStatus('offline', 'Not paired');
      return;
    }

    els.roomBadge.textContent = `Room: ${room}`;
    els.sendBtn.disabled = false;
    setStatus('connecting', 'Connecting...');

    if (state.mode === 'ntfy') {
      const topic = `${NTFY_TOPIC_PREFIX}${room}`;
      const sseUrl = `${NTFY_BASE}/${encodeURIComponent(topic)}/sse`;
      els.presenceText.textContent = `ntfy topic: ${topic}`;

      eventSource = new EventSource(sseUrl);
      eventSource.onopen = () => {
        setStatus('online', 'Live (ntfy)');
      };
      eventSource.onmessage = (evt) => {
        try {
          const outer = JSON.parse(evt.data);
          if (outer.event !== 'message' || !outer.message) return;
          let payload;
          try {
            payload = JSON.parse(outer.message);
          } catch {
            payload = { senderId: 'remote', senderName: outer.title || 'Your Friend' };
          }
          if (payload.senderId && payload.senderId === deviceId) return;
          showMbappePopup(payload.senderName || 'Your Friend');
        } catch {
          // ignore malformed messages
        }
      };
      eventSource.onerror = () => {
        setStatus('connecting', 'Reconnecting...');
        disconnectStream();
        reconnectTimer = setTimeout(connectStream, 3000);
      };
      return;
    }

    // Default: App Server Mode (Live SSE + Web Push)
    const params = new URLSearchParams({
      room,
      deviceId,
      name: state.name || 'Friend'
    });
    eventSource = new EventSource(`/api/events?${params.toString()}`);

    eventSource.addEventListener('connected', () => {
      setStatus('online', 'Live Connected');
    });

    eventSource.addEventListener('presence', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        const count = data.onlineCount || 1;
        els.presenceText.textContent =
          count >= 2 ? `${count} phones live right now` : '1 phone live (waiting for friend)';
      } catch {}
    });

    eventSource.addEventListener('ping', (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (data.senderId === deviceId) return;
        showMbappePopup(data.senderName || 'Your Friend');
      } catch {}
    });

    eventSource.onerror = () => {
      setStatus('connecting', 'Reconnecting...');
      disconnectStream();
      reconnectTimer = setTimeout(connectStream, 2500);
    };
  }

  async function sendPing() {
    const room = normalizeRoom(state.room);
    if (!room) {
      setFeedback('Set a shared Room Code first.');
      return;
    }

    const senderName = state.name || 'Your Friend';
    setFeedback('Sending Mbappé...');
    if (navigator.vibrate) navigator.vibrate(40);

    try {
      if (state.mode === 'ntfy') {
        const topic = `${NTFY_TOPIC_PREFIX}${room}`;
        const body = JSON.stringify({
          type: 'mbappe_ping',
          senderId: deviceId,
          senderName,
          ts: Date.now()
        });
        const headers = {
          Title: `${senderName} sent Mbappé!`,
          Priority: 'urgent',
          Tags: 'soccer,rotating_light'
        };
        if (window.location.protocol === 'https:') {
          const baseUrl = new URL('./', window.location.href);
          const imgUrl = new URL('assets/mbappe.jpg', baseUrl).toString();
          const clickUrl = new URL('./', baseUrl);
          clickUrl.searchParams.set('room', room);
          clickUrl.searchParams.set('mode', 'ntfy');
          clickUrl.searchParams.set('popup', '1');
          clickUrl.searchParams.set('from', senderName);
          headers.Attach = imgUrl;
          headers.Click = clickUrl.toString();
        }
        const res = await fetch(`${NTFY_BASE}/${encodeURIComponent(topic)}`, {
          method: 'POST',
          headers,
          body
        });
        if (!res.ok) throw new Error(`Relay error ${res.status}`);
        setFeedback(`Sent! (ntfy topic: ${topic})`);
        return;
      }

      const res = await fetch('/api/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room,
          senderId: deviceId,
          senderName
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send');

      const deliveredLive = data.sseDelivered || 0;
      const deliveredPush = data.pushSent || 0;
      if (deliveredLive > 0 || deliveredPush > 0) {
        setFeedback(`Sent! Live popups: ${deliveredLive}, Background push alerts: ${deliveredPush}.`);
      } else {
        setFeedback('Sent! Make sure your friend has joined the same Room Code.');
      }
    } catch (err) {
      setFeedback(`Error: ${err.message}`);
    }
  }

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      swRegistration = await navigator.serviceWorker.register('sw.js');
      navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'SHOW_MBAPPE') {
          showMbappePopup(event.data.senderName || 'Your Friend');
        }
      });
      await refreshPushUiState();
    } catch (err) {
      console.error('SW registration failed:', err);
    }
  }

  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent);
  }

  function isStandalonePwa() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  async function refreshPushUiState() {
    if (isIosDevice() && !isStandalonePwa()) {
      els.iosInstallHint.classList.remove('hidden');
    } else {
      els.iosInstallHint.classList.add('hidden');
    }

    if (!('PushManager' in window) || !('Notification' in window)) {
      els.pushStatusText.textContent = 'Unavailable';
      els.enablePushBtn.disabled = true;
      return;
    }

    if (swRegistration) {
      const sub = await swRegistration.pushManager.getSubscription();
      if (sub && Notification.permission === 'granted') {
        els.pushStatusText.textContent = 'Active';
        els.pushStatusText.style.color = '#22c55e';
        els.enablePushBtn.textContent = 'Re-sync Background Push Alerts';
        return;
      }
    }

    els.pushStatusText.textContent = Notification.permission === 'denied' ? 'Blocked' : 'Off';
    els.pushStatusText.style.color = '';
  }

  async function enableBackgroundPush() {
    const room = normalizeRoom(state.room);
    if (!room) {
      setFeedback('Enter and save a Room Code before enabling background push.');
      return;
    }
    if (state.mode !== 'server') {
      setFeedback('Switch Connection Relay to "App Server" to use iPhone/Android Web Push.');
      return;
    }
    if (!swRegistration) {
      setFeedback('Service worker not ready yet. Reload once and try again.');
      return;
    }

    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setFeedback('Notification permission was not granted.');
        await refreshPushUiState();
        return;
      }

      const keyRes = await fetch('/api/vapid-public-key');
      const { publicKey } = await keyRes.json();
      const applicationServerKey = urlBase64ToUint8Array(publicKey);

      let sub = await swRegistration.pushManager.getSubscription();
      if (!sub) {
        sub = await swRegistration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey
        });
      }

      const saveRes = await fetch('/api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room,
          deviceId,
          name: state.name || 'Friend',
          subscription: sub.toJSON()
        })
      });
      if (!saveRes.ok) throw new Error('Failed to save push subscription');

      setFeedback('Background Push Alerts enabled! Even if closed, this phone will alert you.');
      await refreshPushUiState();
    } catch (err) {
      setFeedback(`Push setup failed: ${err.message}`);
    }
  }

  function saveConfigAndConnect() {
    state.name = els.nameInput.value.trim().slice(0, 24);
    state.room = normalizeRoom(els.roomInput.value);
    state.mode = els.modeSelect.value;

    els.roomInput.value = state.room;
    localStorage.setItem('mbappe_name', state.name);
    localStorage.setItem('mbappe_room', state.room);
    localStorage.setItem('mbappe_mode', state.mode);

    connectStream();
    if (state.room) {
      setFeedback(`Connected to room "${state.room}". Share this exact code with your friend!`);
      // If push was already granted, re-sync room association silently
      if (state.mode === 'server' && swRegistration && Notification.permission === 'granted') {
        swRegistration.pushManager.getSubscription().then((sub) => {
          if (sub) {
            fetch('/api/subscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                room: state.room,
                deviceId,
                name: state.name || 'Friend',
                subscription: sub.toJSON()
              })
            }).catch(() => {});
          }
        });
      }
    }
  }

  async function copyInviteLink() {
    const room = normalizeRoom(state.room || els.roomInput.value);
    if (!room) {
      setFeedback('Enter a Room Code first to copy an invite link.');
      return;
    }
    const url = new URL(window.location.href);
    url.search = '';
    url.searchParams.set('room', room);
    if (state.mode === 'ntfy') url.searchParams.set('mode', 'ntfy');

    try {
      await navigator.clipboard.writeText(url.toString());
      setFeedback('Invite link copied! Send it to your friend on WhatsApp/iMessage.');
    } catch {
      window.prompt('Copy and send this invite link to your friend:', url.toString());
    }
  }

  // Wire up events
  els.sendBtn.addEventListener('click', sendPing);
  els.testPopupBtn.addEventListener('click', () => showMbappePopup('Test Preview'));
  els.copyLinkBtn.addEventListener('click', copyInviteLink);
  els.connectBtn.addEventListener('click', saveConfigAndConnect);
  els.enablePushBtn.addEventListener('click', enableBackgroundPush);
  els.randomRoomBtn.addEventListener('click', () => {
    els.roomInput.value = randomRoomCode();
  });

  els.overlayCloseTop.addEventListener('click', hideMbappePopup);
  els.overlayCloseBottom.addEventListener('click', hideMbappePopup);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideMbappePopup();
  });

  // Read URL params (invite link or push notification click ?popup=1)
  const urlParams = new URLSearchParams(window.location.search);
  const urlRoom = normalizeRoom(urlParams.get('room'));
  const urlMode = urlParams.get('mode');
  if (urlRoom) {
    state.room = urlRoom;
    localStorage.setItem('mbappe_room', state.room);
  }
  if (urlMode === 'ntfy' || urlMode === 'server') {
    state.mode = urlMode;
    localStorage.setItem('mbappe_mode', state.mode);
  }

  els.nameInput.value = state.name;
  els.roomInput.value = state.room;
  els.modeSelect.value = state.mode;

  // Auto-detect static hosting (e.g. GitHub Pages / Cloudflare Pages): switch to zero-server ntfy mode automatically
  async function initApp() {
    if (!localStorage.getItem('mbappe_mode') && !urlMode) {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (!res.ok) throw new Error('No backend');
      } catch {
        state.mode = 'ntfy';
        els.modeSelect.value = 'ntfy';
      }
    }
    registerServiceWorker();
    connectStream();
  }

  initApp();

  // If opened from a push notification tap (?popup=1), pop the 100% full-screen image immediately!
  if (urlParams.get('popup') === '1') {
    const from = urlParams.get('from') || 'Your Friend';
    showMbappePopup(from);
    // Clean URL so refreshing doesn't re-trigger
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('popup');
    cleanUrl.searchParams.delete('from');
    window.history.replaceState({}, '', cleanUrl.toString());
  }
})();
