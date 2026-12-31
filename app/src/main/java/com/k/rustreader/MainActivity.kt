package com.k.rustreader

import android.annotation.SuppressLint
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.view.KeyEvent
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var safHelper: SafFileHelper
    private lateinit var systemBridge: SystemBridge
    private lateinit var bridge: BridgeDispatcher
    private lateinit var dataDir: String
    private var safeMode = false
    private var backPressPending = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        dataDir = filesDir.absolutePath
        safeMode = SafeModeManager.onBootStart(this, intent)
        NativeEngine.call(dataDir, "core.init")

        safHelper = SafFileHelper(this)
        systemBridge = SystemBridge(this)

        // Single root frame holding ONLY the single live full-screen host WebView.
        val root = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mediaPlaybackRequiresUserGesture = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
        }
        root.addView(webView)
        setContentView(root)

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/www/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/ext/", ExtAssetHandler(File(filesDir, "extensions"), allowExtPrefix = true))
            .addPathHandler("/books/", ExtAssetHandler(File(filesDir, "books"), allowExtPrefix = true))
            .addPathHandler("/covers/", ExtAssetHandler(File(filesDir, "covers"), allowExtPrefix = false))
            .addPathHandler("/pdf/", PdfPageHandler(File(filesDir, "books")))
            .build()

        bridge = BridgeDispatcher(this, webView, dataDir, safHelper, systemBridge, safeMode)
        webView.addJavascriptInterface(bridge, "__rlNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                if (uri.scheme == "https" && uri.host == "appassets.androidplatform.net") {
                    return false
                }
                val payload = JSONObject().put("url", uri.toString())
                emitNativeEvent("link:externalRequested", payload)
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (_: Exception) {
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                handleFileIntent(intent)
                if (safeMode) {
                    SafeModeManager.showRecoveryDialog(this@MainActivity, dataDir) {
                        recreateNormal()
                    }
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                return super.onConsoleMessage(msg)
            }
        }

        // Forward real Android system bar insets as CSS px
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val density = resources.displayMetrics.density.coerceAtLeast(1f)
            val payload = JSONObject()
                .put("top", bars.top / density)
                .put("right", bars.right / density)
                .put("bottom", bars.bottom / density)
                .put("left", bars.left / density)
            emitNativeEvent("system:insetsChanged", payload)
            insets
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (backPressPending) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    return
                }
                webView.evaluateJavascript(
                    "(window.__rlHandleBack && window.__rlHandleBack()) || false"
                ) { result ->
                    if (result != "true") {
                        backPressPending = true
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })

        webView.loadUrl("https://appassets.androidplatform.net/www/index.html")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleFileIntent(intent)
    }

    private fun handleFileIntent(intent: Intent?) {
        val uri: Uri = intent?.data ?: return
        if (intent.action != Intent.ACTION_VIEW) return
        Thread {
            val fileObj = safHelper.copyUriToCache(uri) ?: return@Thread
            emitNativeEvent("system:fileIntent", fileObj)
        }.start()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        val isHardwareInterest = code == KeyEvent.KEYCODE_VOLUME_UP ||
            code == KeyEvent.KEYCODE_VOLUME_DOWN ||
            code == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ||
            code == KeyEvent.KEYCODE_MEDIA_NEXT ||
            code == KeyEvent.KEYCODE_MEDIA_PREVIOUS

        if (isHardwareInterest && systemBridge.volumeKeyInterceptEnabled) {
            val evName = if (event.action == KeyEvent.ACTION_DOWN) "system:keyDown" else "system:keyUp"
            val keyName = when (code) {
                KeyEvent.KEYCODE_VOLUME_UP -> "VolumeUp"
                KeyEvent.KEYCODE_VOLUME_DOWN -> "VolumeDown"
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "MediaPlayPause"
                KeyEvent.KEYCODE_MEDIA_NEXT -> "MediaNext"
                KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "MediaPrevious"
                else -> "Key$code"
            }
            val payload = JSONObject()
                .put("key", keyName)
                .put("keyCode", code)
                .put("repeatCount", event.repeatCount)
            emitNativeEvent(evName, payload)
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onPause() {
        super.onPause()
        emitNativeEvent("system:lifecycle", JSONObject().put("state", "pause"))
    }

    override fun onResume() {
        super.onResume()
        backPressPending = false
        emitNativeEvent("system:lifecycle", JSONObject().put("state", "resume"))
    }

    override fun onLowMemory() {
        super.onLowMemory()
        emitNativeEvent("system:lifecycle", JSONObject().put("state", "lowMemory"))
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val dark = (newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        emitNativeEvent("system:lifecycle", JSONObject().put("state", "configurationChanged").put("darkMode", dark))
        emitNativeEvent("system:lifecycle", JSONObject().put("state", "systemThemeChanged").put("darkMode", dark))
    }

    fun relaunchSafeMode() {
        val i = Intent(this, MainActivity::class.java).apply {
            action = "com.k.rustreader.ACTION_SAFE_MODE"
            putExtra("safe_mode", true)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        }
        startActivity(i)
        finish()
    }

    private fun recreateNormal() {
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        }
        startActivity(i)
        finish()
    }

    fun emitNativeEvent(eventName: String, payload: JSONObject) {
        val nameQ = JSONObject.quote(eventName)
        val payloadQ = JSONObject.quote(payload.toString())
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "window.__rlOnNativeEvent && window.__rlOnNativeEvent($nameQ, $payloadQ);",
                    null
                )
            }
        }
    }

    override fun onDestroy() {
        systemBridge.shutdown()
        bridge.shutdown()
        webView.destroy()
        super.onDestroy()
    }
}
