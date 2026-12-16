package com.mbappeping.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Collections
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class PingListenerService : Service() {

    companion object {
        private const val CHANNEL_ID = "mbappe_listener_channel"
        private const val NOTIF_ID = 1001
        val isRunning = AtomicBoolean(false)

        fun start(context: Context) {
            Prefs.setServiceEnabled(context, true)
            val intent = Intent(context, PingListenerService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            Prefs.setServiceEnabled(context, false)
            context.stopService(Intent(context, PingListenerService::class.java))
        }
    }

    private val shouldStop = AtomicBoolean(false)
    private val lastSeenSec = AtomicLong(System.currentTimeMillis() / 1000L)
    private val seenIds = Collections.synchronizedSet(HashSet<String>())

    @Volatile
    private var activeConnection: HttpURLConnection? = null
    private var workerThread: Thread? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        registerNetworkMonitor()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val room = Prefs.getRoom(this)
        val notification = buildNotification(
            if (room.isBlank()) "Waiting for room code..." else "Listening on room: $room"
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIF_ID, notification)
        }

        isRunning.set(true)
        shouldStop.set(false)
        restartWorker()
        return START_STICKY
    }

    override fun onDestroy() {
        shouldStop.set(true)
        isRunning.set(false)
        unregisterNetworkMonitor()
        try {
            activeConnection?.disconnect()
        } catch (_: Exception) {
        }
        workerThread?.interrupt()
        super.onDestroy()
    }

    private fun registerNetworkMonitor() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val req = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    // Force stale socket to reconnect promptly when Wi-Fi / 4G switches
                    try {
                        activeConnection?.disconnect()
                    } catch (_: Exception) {
                    }
                }
            }
            cm.registerNetworkCallback(req, cb)
            networkCallback = cb
        } catch (_: Exception) {
        }
    }

    private fun unregisterNetworkMonitor() {
        val cb = networkCallback ?: return
        networkCallback = null
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.unregisterNetworkCallback(cb)
        } catch (_: Exception) {
        }
    }

    private fun restartWorker() {
        try {
            activeConnection?.disconnect()
        } catch (_: Exception) {
        }
        workerThread?.interrupt()

        workerThread = Thread {
            var backoffMs = 1500L
            while (!shouldStop.get() && !Thread.currentThread().isInterrupted) {
                val room = Prefs.getRoom(this)
                if (room.isBlank()) {
                    try {
                        Thread.sleep(3000L)
                    } catch (_: InterruptedException) {
                        break
                    }
                    continue
                }

                try {
                    listenSseLoop(room)
                    backoffMs = 1500L
                } catch (_: InterruptedException) {
                    break
                } catch (_: Exception) {
                    if (shouldStop.get()) break
                    try {
                        Thread.sleep(backoffMs)
                    } catch (_: InterruptedException) {
                        break
                    }
                    backoffMs = (backoffMs * 2).coerceAtMost(8_000L)
                }
            }
        }.apply {
            name = "MbappeSseListener"
            isDaemon = true
            start()
        }
    }

    private fun listenSseLoop(room: String) {
        val deviceId = Prefs.getDeviceId(this)
        val name = Prefs.getName(this).ifBlank { "Android" }
        val serverUrl = Prefs.getServerUrl(this)
        val usingCustomServer = serverUrl.isNotBlank()

        val sseUrl = if (usingCustomServer) {
            "$serverUrl/api/events?room=${URLEncoder.encode(room, "UTF-8")}" +
                "&deviceId=${URLEncoder.encode(deviceId, "UTF-8")}" +
                "&name=${URLEncoder.encode(name, "UTF-8")}"
        } else {
            val topic = URLEncoder.encode("${PingClient.NTFY_TOPIC_PREFIX}$room", "UTF-8")
            val nowSec = System.currentTimeMillis() / 1000L
            val sinceSec = lastSeenSec.get().coerceAtLeast(nowSec - 300L)
            "${PingClient.NTFY_BASE}/$topic/sse?since=$sinceSec"
        }

        val conn = (URL(sseUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            // ntfy sends keepalive every ~45s; 75s timeout catches dead 4G/Wi-Fi sockets fast!
            readTimeout = 75_000
            setRequestProperty("Accept", "text/event-stream")
            setRequestProperty("Cache-Control", "no-cache")
        }
        activeConnection = conn

        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("HTTP ${conn.responseCode}")
            }

            BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { reader ->
                var currentEvent = "message"
                val dataBuffer = StringBuilder()

                while (!shouldStop.get()) {
                    val line = reader.readLine() ?: break
                    when {
                        line.startsWith("event:") -> {
                            currentEvent = line.removePrefix("event:").trim()
                        }
                        line.startsWith("data:") -> {
                            if (dataBuffer.isNotEmpty()) dataBuffer.append('\n')
                            dataBuffer.append(line.removePrefix("data:").trim())
                        }
                        line.isEmpty() -> {
                            if (dataBuffer.isNotEmpty()) {
                                handleSseEvent(
                                    usingCustomServer = usingCustomServer,
                                    eventName = currentEvent,
                                    data = dataBuffer.toString(),
                                    myDeviceId = deviceId
                                )
                                dataBuffer.setLength(0)
                            }
                            currentEvent = "message"
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
            if (activeConnection === conn) activeConnection = null
        }
    }

    private fun handleSseEvent(
        usingCustomServer: Boolean,
        eventName: String,
        data: String,
        myDeviceId: String
    ) {
        try {
            if (usingCustomServer) {
                if (eventName != "ping") return
                val json = JSONObject(data)
                if (json.optString("senderId") == myDeviceId) return
                val senderName = json.optString("senderName", "Your Friend").ifBlank { "Your Friend" }
                OverlayManager.show(this, senderName)
            } else {
                val outer = JSONObject(data)
                if (outer.optString("event") != "message") return
                val msgId = outer.optString("id", "")
                if (msgId.isNotBlank() && !seenIds.add(msgId)) return
                val msgTime = outer.optLong("time", 0L)
                if (msgTime > 0L) {
                    lastSeenSec.set(maxOf(lastSeenSec.get(), msgTime + 1L))
                }

                val msg = outer.optString("message", "")
                if (msg.isBlank()) return
                val inner = runCatching { JSONObject(msg) }.getOrNull()
                if (inner != null) {
                    if (inner.optString("senderId") == myDeviceId) return
                    val senderName = inner.optString("senderName", "Your Friend").ifBlank { "Your Friend" }
                    OverlayManager.show(this, senderName)
                } else {
                    val senderName = outer.optString("title", "Your Friend").ifBlank { "Your Friend" }
                    OverlayManager.show(this, senderName)
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Mbappé Ping Background Listener",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps Mbappé Ping connected so images pop up over any app"
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Mbappé Ping Active")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(openIntent)
            .build()
    }
}
