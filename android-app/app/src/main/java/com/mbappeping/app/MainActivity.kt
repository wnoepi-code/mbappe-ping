package com.mbappeping.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_SHOW_POPUP = "extra_show_popup"
        const val EXTRA_SENDER_NAME = "extra_sender_name"
        private const val REQ_NOTIF = 401
    }

    private lateinit var statusText: TextView
    private lateinit var feedbackText: TextView
    private lateinit var nameInput: EditText
    private lateinit var roomInput: EditText
    private lateinit var serverUrlInput: EditText
    private lateinit var sendPingBtn: Button
    private lateinit var testOverlayBtn: Button
    private lateinit var saveBtn: Button
    private lateinit var overlayPermBtn: Button
    private lateinit var batteryPermBtn: Button
    private lateinit var toggleServiceBtn: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        statusText = findViewById(R.id.statusText)
        feedbackText = findViewById(R.id.feedbackText)
        nameInput = findViewById(R.id.nameInput)
        roomInput = findViewById(R.id.roomInput)
        serverUrlInput = findViewById(R.id.serverUrlInput)
        sendPingBtn = findViewById(R.id.sendPingBtn)
        testOverlayBtn = findViewById(R.id.testOverlayBtn)
        saveBtn = findViewById(R.id.saveBtn)
        overlayPermBtn = findViewById(R.id.overlayPermBtn)
        batteryPermBtn = findViewById(R.id.batteryPermBtn)
        toggleServiceBtn = findViewById(R.id.toggleServiceBtn)

        nameInput.setText(Prefs.getName(this))
        roomInput.setText(Prefs.getRoom(this))
        serverUrlInput.setText(Prefs.getServerUrl(this))

        requestNotifPermissionIfNeeded()

        saveBtn.setOnClickListener {
            Prefs.saveConfig(
                this,
                nameInput.text.toString(),
                roomInput.text.toString(),
                serverUrlInput.text.toString()
            )
            roomInput.setText(Prefs.getRoom(this))
            feedbackText.text = "Saved! Room: ${Prefs.getRoom(this).ifBlank { "(empty)" }}"
            if (PingListenerService.isRunning.get()) {
                PingListenerService.start(this) // Reconnect with updated settings
            }
            refreshUi()
        }

        sendPingBtn.setOnClickListener {
            Prefs.saveConfig(
                this,
                nameInput.text.toString(),
                roomInput.text.toString(),
                serverUrlInput.text.toString()
            )
            feedbackText.text = "Sending Mbappé..."
            sendPingBtn.isEnabled = false
            Thread {
                val res = PingClient.sendPingBlocking(this)
                runOnUiThread {
                    sendPingBtn.isEnabled = true
                    feedbackText.text = res.message
                }
            }.start()
        }

        testOverlayBtn.setOnClickListener {
            OverlayManager.show(this, "Test Preview")
        }

        overlayPermBtn.setOnClickListener {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        }

        batteryPermBtn.setOnClickListener {
            val intent = Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:$packageName")
            )
            try {
                startActivity(intent)
            } catch (_: Exception) {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }

        toggleServiceBtn.setOnClickListener {
            Prefs.saveConfig(
                this,
                nameInput.text.toString(),
                roomInput.text.toString(),
                serverUrlInput.text.toString()
            )
            if (Prefs.getRoom(this).isBlank()) {
                feedbackText.text = "Enter a Shared Room Code first!"
                return@setOnClickListener
            }
            if (PingListenerService.isRunning.get()) {
                PingListenerService.stop(this)
                feedbackText.text = "Background listener stopped."
            } else {
                requestNotifPermissionIfNeeded()
                PingListenerService.start(this)
                feedbackText.text = "Background listener ON! Mbappé will now pop up over any app."
            }
            refreshUi()
        }

        handleIncomingPopupIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIncomingPopupIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        refreshUi()
    }

    private fun handleIncomingPopupIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_SHOW_POPUP, false) == true) {
            val sender = intent.getStringExtra(EXTRA_SENDER_NAME) ?: "Your Friend"
            val dialog = android.app.Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
            val view = layoutInflater.inflate(R.layout.overlay_mbappe, null)
            view.findViewById<TextView>(R.id.overlaySenderText).text = "$sender sent Mbappé!"
            view.findViewById<Button>(R.id.overlayCloseTopBtn).setOnClickListener { dialog.dismiss() }
            view.findViewById<Button>(R.id.overlayCloseBottomBtn).setOnClickListener { dialog.dismiss() }
            dialog.setContentView(view)
            dialog.show()
        }
    }

    private fun requestNotifPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    REQ_NOTIF
                )
            }
        }
    }

    private fun refreshUi() {
        val overlayOk = Settings.canDrawOverlays(this)
        overlayPermBtn.text = if (overlayOk) {
            "1. Display Over Other Apps: GRANTED ✓"
        } else {
            "1. Allow Display Over Other Apps (Required)"
        }

        val pm = getSystemService(POWER_SERVICE) as PowerManager
        val batteryOk = pm.isIgnoringBatteryOptimizations(packageName)
        batteryPermBtn.text = if (batteryOk) {
            "2. Background Battery: UNRESTRICTED ✓"
        } else {
            "2. Allow Background Running (Battery)"
        }

        val running = PingListenerService.isRunning.get()
        val room = Prefs.getRoom(this)
        val mode = if (Prefs.getServerUrl(this).isBlank()) "ntfy.sh" else "App Server"
        statusText.text = if (running) {
            "Background listener: ON ($mode · room: $room)"
        } else {
            "Background listener: OFF"
        }
        toggleServiceBtn.text = if (running) {
            "Stop Background Listener"
        } else {
            "3. Start Background Listener"
        }
    }
}
