package com.mbappeping.app

import android.content.Context
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

object PingClient {
    const val NTFY_BASE = "https://ntfy.sh"
    const val NTFY_TOPIC_PREFIX = "mbappe-ping-v1-"
    private const val WEB_APP_BASE = "https://wnoepi-code.github.io/mbappe-ping"

    data class SendResult(val ok: Boolean, val message: String)

    fun sendPingBlocking(context: Context): SendResult {
        val room = Prefs.getRoom(context)
        if (room.isBlank()) {
            return SendResult(false, "Set and save a Shared Room Code first.")
        }
        val senderId = Prefs.getDeviceId(context)
        val senderName = Prefs.getName(context).ifBlank { "Your Friend" }
        val serverUrl = Prefs.getServerUrl(context)

        return try {
            if (serverUrl.isNotBlank()) {
                val endpoint = "$serverUrl/api/ping"
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json; charset=utf-8")
                }
                val payload = JSONObject().apply {
                    put("room", room)
                    put("senderId", senderId)
                    put("senderName", senderName)
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
                    it.write(payload.toString())
                }
                val code = conn.responseCode
                val body = try {
                    (if (code in 200..299) conn.inputStream else conn.errorStream)
                        ?.bufferedReader()?.readText().orEmpty()
                } catch (_: Exception) {
                    ""
                } finally {
                    conn.disconnect()
                }

                if (code in 200..299) {
                    val json = runCatching { JSONObject(body) }.getOrNull()
                    val live = json?.optInt("sseDelivered", 0) ?: 0
                    val push = json?.optInt("pushSent", 0) ?: 0
                    SendResult(true, "Sent! Live: $live, iPhone/Web Push: $push")
                } else {
                    SendResult(false, "Server error ($code)")
                }
            } else {
                val topic = URLEncoder.encode("$NTFY_TOPIC_PREFIX$room", "UTF-8")
                val encTitle = URLEncoder.encode("$senderName sent Mbappe!", "UTF-8")
                val encAttach = URLEncoder.encode("$WEB_APP_BASE/assets/mbappe.jpg", "UTF-8")
                val clickTarget = "$WEB_APP_BASE/?room=${URLEncoder.encode(room, "UTF-8")}&mode=ntfy&popup=1&from=${URLEncoder.encode(senderName, "UTF-8")}"
                val encClick = URLEncoder.encode(clickTarget, "UTF-8")

                val endpoint = "$NTFY_BASE/$topic?title=$encTitle&priority=urgent&tags=soccer,rotating_light&attach=$encAttach&click=$encClick"
                val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    doOutput = true
                    setRequestProperty("Content-Type", "text/plain; charset=utf-8")
                }
                val payload = JSONObject().apply {
                    put("type", "mbappe_ping")
                    put("senderId", senderId)
                    put("senderName", senderName)
                    put("ts", System.currentTimeMillis())
                }
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
                    it.write(payload.toString())
                }
                val code = conn.responseCode
                conn.disconnect()
                if (code in 200..299) {
                    SendResult(true, "Sent! Your friend's phone is alerting now.")
                } else {
                    SendResult(false, "Relay error ($code)")
                }
            }
        } catch (e: Exception) {
            SendResult(false, "Network error: ${e.message}")
        }
    }
}
