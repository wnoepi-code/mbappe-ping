package com.mbappeping.app

import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.TextView

object OverlayManager {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var currentOverlay: View? = null

    fun show(context: Context, senderName: String) {
        val appCtx = context.applicationContext
        mainHandler.post {
            wakeScreenBriefly(appCtx)
            vibrateAndRing(appCtx)

            if (!Settings.canDrawOverlays(appCtx)) {
                // Fallback: bring MainActivity to front and show in-app popup
                val intent = Intent(appCtx, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra(MainActivity.EXTRA_SHOW_POPUP, true)
                    putExtra(MainActivity.EXTRA_SENDER_NAME, senderName)
                }
                appCtx.startActivity(intent)
                return@post
            }

            dismissInternal(appCtx)

            val wm = appCtx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val view = LayoutInflater.from(appCtx).inflate(R.layout.overlay_mbappe, null)

            val senderText = view.findViewById<TextView>(R.id.overlaySenderText)
            val closeTop = view.findViewById<Button>(R.id.overlayCloseTopBtn)
            val closeBottom = view.findViewById<Button>(R.id.overlayCloseBottomBtn)

            senderText.text = "$senderName sent Mbappé!"
            closeTop.setOnClickListener { dismiss(appCtx) }
            closeBottom.setOnClickListener { dismiss(appCtx) }

            val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }

            @Suppress("DEPRECATION")
            val flags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON

            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT,
                layoutType,
                flags,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.CENTER
            }

            try {
                wm.addView(view, params)
                currentOverlay = view
            } catch (_: Exception) {
                currentOverlay = null
            }
        }
    }

    fun dismiss(context: Context) {
        val appCtx = context.applicationContext
        mainHandler.post {
            dismissInternal(appCtx)
        }
    }

    private fun dismissInternal(appCtx: Context) {
        val view = currentOverlay ?: return
        currentOverlay = null
        try {
            val wm = appCtx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.removeViewImmediate(view)
        } catch (_: Exception) {
            // View already removed
        }
    }

    @Suppress("DEPRECATION")
    private fun wakeScreenBriefly(context: Context) {
        try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            val wl = pm.newWakeLock(
                PowerManager.FULL_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "MbappePing:PopupWake"
            )
            wl.acquire(4000L)
        } catch (_: Exception) {
        }
    }

    private fun vibrateAndRing(context: Context) {
        try {
            val pattern = longArrayOf(0, 220, 80, 220, 80, 320)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
            } else {
                @Suppress("DEPRECATION")
                val v = context.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
                v.vibrate(VibrationEffect.createWaveform(pattern, -1))
            }
        } catch (_: Exception) {
        }

        try {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val ringtone = RingtoneManager.getRingtone(context, uri)
            ringtone?.play()
        } catch (_: Exception) {
        }
    }
}
