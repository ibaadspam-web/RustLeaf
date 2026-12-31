package com.k.rustreader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.speech.tts.TextToSpeech
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.util.Locale

class SystemBridge(private val activity: MainActivity) : TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    @Volatile
    var volumeKeyInterceptEnabled: Boolean = false

    override fun onInit(status: Int) {
        ttsReady = status == TextToSpeech.SUCCESS
    }

    fun setBars(params: JSONObject) {
        activity.runOnUiThread {
            val window = activity.window
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            if (params.has("statusColor")) {
                parseColor(params.optString("statusColor"))?.let {
                    @Suppress("DEPRECATION")
                    window.statusBarColor = it
                }
            }
            if (params.has("navColor")) {
                parseColor(params.optString("navColor"))?.let {
                    @Suppress("DEPRECATION")
                    window.navigationBarColor = it
                }
            }
            if (params.has("lightStatusIcons")) {
                controller.isAppearanceLightStatusBars = params.optBoolean("lightStatusIcons")
            }
            if (params.has("lightNavIcons")) {
                controller.isAppearanceLightNavigationBars = params.optBoolean("lightNavIcons")
            }
            val hide = params.optBoolean("hideSystemBars", false) || params.optBoolean("fullscreen", false)
            if (params.has("hideSystemBars") || params.has("fullscreen")) {
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                if (hide) {
                    controller.hide(WindowInsetsCompat.Type.systemBars())
                } else {
                    controller.show(WindowInsetsCompat.Type.systemBars())
                }
            }
        }
    }

    fun setKeepScreenOn(enabled: Boolean) {
        activity.runOnUiThread {
            if (enabled) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    fun setOrientation(mode: String) {
        activity.runOnUiThread {
            activity.requestedOrientation = when (mode.lowercase()) {
                "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                "landscape" -> ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    fun setBrightness(level: Double) {
        activity.runOnUiThread {
            val lp = activity.window.attributes
            lp.screenBrightness = if (level < 0) {
                WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            } else {
                level.coerceIn(0.01, 1.0).toFloat()
            }
            activity.window.attributes = lp
        }
    }

    fun clipboardWrite(text: String) {
        activity.runOnUiThread {
            val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("RustLeaf", text))
        }
    }

    fun clipboardRead(): String {
        val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val clip = cm.primaryClip ?: return ""
        return if (clip.itemCount > 0) clip.getItemAt(0).coerceToText(activity).toString() else ""
    }

    fun share(title: String, text: String) {
        activity.runOnUiThread {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, title)
                putExtra(Intent.EXTRA_TEXT, text)
            }
            activity.startActivity(Intent.createChooser(send, title.ifEmpty { "Share" }))
        }
    }

    fun haptic(type: String) {
        activity.runOnUiThread {
            val code = when (type) {
                "confirm" -> if (Build.VERSION.SDK_INT >= 30) {
                    HapticFeedbackConstants.CONFIRM
                } else {
                    HapticFeedbackConstants.VIRTUAL_KEY
                }
                "tick" -> HapticFeedbackConstants.CLOCK_TICK
                else -> HapticFeedbackConstants.KEYBOARD_TAP
            }
            activity.window.decorView.performHapticFeedback(code)
            try {
                @Suppress("DEPRECATION")
                val v = activity.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (Build.VERSION.SDK_INT >= 26 && v?.hasVibrator() == true) {
                    v.vibrate(VibrationEffect.createOneShot(12, VibrationEffect.DEFAULT_AMPLITUDE))
                }
            } catch (_: Exception) {
            }
        }
    }

    fun ttsSpeak(text: String, rate: Double, pitch: Double, lang: String) {
        activity.runOnUiThread {
            if (tts == null) {
                tts = TextToSpeech(activity, this)
            }
            val engine = tts ?: return@runOnUiThread
            if (lang.isNotEmpty()) {
                engine.language = Locale.forLanguageTag(lang)
            }
            engine.setSpeechRate(rate.coerceIn(0.5, 2.5).toFloat())
            engine.setPitch(pitch.coerceIn(0.5, 2.0).toFloat())
            engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "rl_tts_${System.currentTimeMillis()}")
        }
    }

    fun ttsStop() {
        tts?.stop()
    }

    fun shutdown() {
        tts?.stop()
        tts?.shutdown()
        tts = null
    }

    fun getDeviceInfo(safeMode: Boolean): JSONObject {
        val uiMode = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val darkMode = uiMode == Configuration.UI_MODE_NIGHT_YES
        return JSONObject()
            .put("model", Build.MODEL ?: "Android")
            .put("manufacturer", Build.MANUFACTURER ?: "")
            .put("sdkInt", Build.VERSION.SDK_INT)
            .put("darkMode", darkMode)
            .put("appVersion", "5.0.0")
            .put("safeMode", safeMode)
    }

    private fun parseColor(raw: String): Int? {
        if (raw.isBlank()) return null
        return try {
            Color.parseColor(raw)
        } catch (_: Exception) {
            null
        }
    }
}
