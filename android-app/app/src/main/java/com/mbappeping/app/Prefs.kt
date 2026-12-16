package com.mbappeping.app

import android.content.Context
import java.util.UUID

object Prefs {
    private const val FILE = "mbappe_ping_prefs"
    private const val KEY_DEVICE_ID = "device_id"
    private const val KEY_NAME = "name"
    private const val KEY_ROOM = "room"
    private const val KEY_SERVER_URL = "server_url"
    private const val KEY_SERVICE_ENABLED = "service_enabled"

    fun normalizeRoom(raw: String): String {
        return raw.trim()
            .lowercase()
            .replace(Regex("[^a-z0-9-_]"), "-")
            .replace(Regex("-+"), "-")
            .trim('-')
            .take(64)
    }

    fun getDeviceId(context: Context): String {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        val existing = sp.getString(KEY_DEVICE_ID, null)
        if (!existing.isNullOrBlank()) return existing
        val created = "android-${UUID.randomUUID().toString().take(8)}"
        sp.edit().putString(KEY_DEVICE_ID, created).apply()
        return created
    }

    fun getName(context: Context): String {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return sp.getString(KEY_NAME, "") ?: ""
    }

    fun getRoom(context: Context): String {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return sp.getString(KEY_ROOM, "") ?: ""
    }

    fun getServerUrl(context: Context): String {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return (sp.getString(KEY_SERVER_URL, "") ?: "").trim().trimEnd('/')
    }

    fun isServiceEnabled(context: Context): Boolean {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        return sp.getBoolean(KEY_SERVICE_ENABLED, false)
    }

    fun setServiceEnabled(context: Context, enabled: Boolean) {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        sp.edit().putBoolean(KEY_SERVICE_ENABLED, enabled).apply()
    }

    fun saveConfig(context: Context, name: String, room: String, serverUrl: String) {
        val sp = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
        sp.edit()
            .putString(KEY_NAME, name.trim().take(24))
            .putString(KEY_ROOM, normalizeRoom(room))
            .putString(KEY_SERVER_URL, serverUrl.trim().trimEnd('/'))
            .apply()
    }
}
