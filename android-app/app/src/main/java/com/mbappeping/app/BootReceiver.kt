package com.mbappeping.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            if (Prefs.isServiceEnabled(context) && Prefs.getRoom(context).isNotBlank()) {
                PingListenerService.start(context)
            }
        }
    }
}
