# Mbappé Ping — Instant Phone-to-Phone Image Popup App

Press one button on your phone and the **Mbappé image** pops up **100% full-screen & closable** on your friend's phone — works over **4G/5G and Wi-Fi across cities (e.g. Balıkesir ↔ Ankara) with zero VPN**.

---

## Important Note: Android vs iPhone Background Popups

- **Android (`android-app/`):** Uses Android's **Display Over Other Apps** (`SYSTEM_ALERT_WINDOW`) + a persistent background listener. When your friend presses the button, the **100% full-screen closable Mbappé image literally pops up on top of Instagram, TikTok, WhatsApp, games, or the Lock Screen**, even when the app is closed!
- **iPhone (`web-app/` PWA):** Apple strictly blocks *every* iOS app from drawing overlays on top of other apps automatically. To get as close as iOS allows:
  - When installed via **Safari → Share → Add to Home Screen**, our app registers real **Apple Web Push Notifications**.
  - Even if the iPhone is locked or inside another app, pressing the button immediately drops a **high-priority banner + sound on top of their screen**. Tapping the banner opens the **100% full-screen closable Mbappé image** immediately.
  - Whenever the app is open on screen, the full-screen image pops up **automatically in < 0.5 seconds** with no tap needed.

---

## Project Structure

- `web-app/` — Zero-dependency Node.js server + Installable Mobile App (PWA for **iPhone & Android**) with real-time SSE + RFC 8291 Web Push Notifications.
- `android-app/` — Native Kotlin Android app with **Draw-Over-Other-Apps full-screen overlay** + background Foreground Service. Connects to the exact same room code as the iPhone app!
- `.github/workflows/build-android-apk.yml` — Automatically builds an installable `app-debug.apk` on GitHub so you don't even need Android Studio installed.
- `render.yaml` — 1-click free HTTPS hosting config for Render.com (required for iPhone Web Push).

---

## Step 1: Host the App Server (Free, ~2 Minutes, No VPN Needed)

iPhone Web Push requires an HTTPS URL. The easiest free option is **Render.com**:

1. Push this `mbappe-ping` folder to a free GitHub repository (can be private).
2. Go to [render.com](https://render.com) → **New +** → **Blueprint** (or **Web Service**) → select your GitHub repo.
   - Render automatically detects `render.yaml` (Root Dir: `web-app`, Start Command: `node server.js`, Zero dependencies!).
3. Once deployed, Render gives you a permanent HTTPS link like:
   `https://mbappe-ping-xxxx.onrender.com`

*(Optional: To test locally on your PC first, run `cd web-app` then `node server.js` and open `http://localhost:3000`.)*

---

## Step 2: Install on iPhone

1. Open your Render HTTPS link (`https://mbappe-ping-xxxx.onrender.com`) in **Safari** (must be Safari on iPhone).
2. Tap the **Share** button (bottom bar) → tap **Add to Home Screen** → tap **Add**.
3. Open **Mbappé Ping** from your Home Screen.
4. Enter your name and a shared secret **Room Code** (for example: `balikesir-ankara-99`), keep **Connection Relay** on **App Server**, and tap **Save & Connect**.
5. Tap **Enable Background Push Alerts** and allow notifications.

---

## Step 3: Install on Android (True Overlay Over Any App!)

### Option A — Get the `.apk` automatically via GitHub (No Android Studio needed)
1. When you push this folder to GitHub, open the **Actions** tab → click **Build Android APK** → click **Run workflow** (or open the latest run).
2. Download the **`mbappe-ping-android-apk`** artifact and unzip `app-debug.apk`.
3. Send `app-debug.apk` to the Android phone (WhatsApp / Telegram / USB) and tap it to install (allow "Install unknown apps").

### Option B — Build locally in Android Studio
1. Open `android-app/` in Android Studio.
2. Click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

### First-Time Setup on the Android Phone
1. Open **Mbappé Ping** on Android.
2. Enter your name, the **exact same Room Code** (`balikesir-ankara-99`), and paste your Render **Server URL** (`https://mbappe-ping-xxxx.onrender.com`), then tap **Save Settings**.
   - *(Tip: If you leave Server URL blank on Android AND switch the iPhone app to "Direct ntfy.sh Relay", both phones talk over `ntfy.sh` with zero server hosting! However, using your Render Server URL is recommended so iPhone background push alerts work even when the iPhone app is closed.)*
3. Tap **1. Allow Display Over Other Apps** and toggle it **ON**.
4. Tap **2. Allow Background Running (Battery)** and choose **Allow / Unrestricted** (prevents Android from sleeping the listener).
5. Tap **3. Start Background Listener**.

Now press **SEND MBAPPÉ TO FRIEND** on either phone and watch it pop up!
