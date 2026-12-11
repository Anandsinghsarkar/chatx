package com.anand.chatx

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import com.google.firebase.FirebaseApp

class ChatXApplication : Application() {
    companion object {
        const val CHANNEL_MESSAGES = "chatx_messages"
        const val CHANNEL_CALLS = "chatx_calls"
        const val CHANNEL_GROUPS = "chatx_groups"
    }

    override fun onCreate() {
        super.onCreate()
        try {
            FirebaseApp.initializeApp(this)
        } catch (_: Exception) {
            // Firebase config optional fallback if google-services.json absent
        }
        createNotificationChannels()
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(NotificationManager::class.java) ?: return

        val messages = NotificationChannel(
            CHANNEL_MESSAGES,
            "Chat Messages",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Direct realtime ChatX messages"
            enableVibration(true)
        }

        val calls = NotificationChannel(
            CHANNEL_CALLS,
            "Audio & Video Calls",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Incoming ChatX audio and video calls"
            enableVibration(true)
        }

        val groups = NotificationChannel(
            CHANNEL_GROUPS,
            "Group Updates",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Group chats and invitations"
        }

        nm.createNotificationChannels(listOf(messages, calls, groups))
    }
}
