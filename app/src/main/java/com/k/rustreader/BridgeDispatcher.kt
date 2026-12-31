package com.k.rustreader

import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class BridgeDispatcher(
    private val activity: MainActivity,
    private val webView: WebView,
    private val dataDir: String,
    private val saf: SafFileHelper,
    private val sys: SystemBridge,
    private val safeMode: Boolean
) {
    private val io = Executors.newFixedThreadPool(4)

    @JavascriptInterface
    fun post(envelopeJson: String) {
        io.execute {
            val env = try {
                JSONObject(envelopeJson)
            } catch (_: Exception) {
                return@execute
            }
            val id = env.optLong("id", -1)
            val method = env.optString("method", "")
            val params = env.optJSONObject("params") ?: JSONObject()

            try {
                when (method) {
                    "fs.pickFile" -> {
                        saf.pickFile(params) { res -> replyOk(id, res) }
                    }
                    "fs.exportFile" -> {
                        saf.exportFile(params) { res -> replyOk(id, res) }
                    }
                    "system.setBars" -> {
                        sys.setBars(params)
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.setKeepScreenOn" -> {
                        sys.setKeepScreenOn(params.optBoolean("enabled", false))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.setOrientation" -> {
                        sys.setOrientation(params.optString("mode", "auto"))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.setBrightness" -> {
                        sys.setBrightness(params.optDouble("level", -1.0))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.clipboardWrite" -> {
                        sys.clipboardWrite(params.optString("text", ""))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.clipboardRead" -> {
                        activity.runOnUiThread {
                            replyOk(id, JSONObject().put("text", sys.clipboardRead()))
                        }
                    }
                    "system.share" -> {
                        sys.share(params.optString("title", ""), params.optString("text", ""))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.haptic" -> {
                        sys.haptic(params.optString("type", "light"))
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.ttsSpeak" -> {
                        sys.ttsSpeak(
                            params.optString("text", ""),
                            params.optDouble("rate", 1.0),
                            params.optDouble("pitch", 1.0),
                            params.optString("lang", "")
                        )
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.ttsStop" -> {
                        sys.ttsStop()
                        replyOk(id, JSONObject().put("ok", true))
                    }
                    "system.setVolumeKeyIntercept" -> {
                        sys.volumeKeyInterceptEnabled = params.optBoolean("enabled", false)
                        replyOk(id, JSONObject().put("enabled", sys.volumeKeyInterceptEnabled))
                    }
                    "system.getDeviceInfo" -> {
                        replyOk(id, sys.getDeviceInfo(safeMode))
                    }
                    "net.fetch" -> {
                        handlePermissionGatedFetch(id, params)
                    }
                    "safe.markBootHealthy" -> {
                        SafeModeManager.markBootHealthy(activity)
                        replyOk(id, JSONObject().put("healthy", true))
                    }
                    "safe.restartSafeMode" -> {
                        activity.runOnUiThread {
                            activity.relaunchSafeMode()
                        }
                        replyOk(id, JSONObject().put("restarting", true))
                    }
                    "safe.disableAllExtensions" -> {
                        val disabled = SafeModeManager.disableAllExtensions(dataDir)
                        replyOk(id, JSONObject().put("disabledCount", disabled))
                    }
                    else -> {
                        val rustRes = NativeEngine.call(dataDir, method, params)
                        replyRaw(id, rustRes.toString())
                    }
                }
            } catch (e: Exception) {
                replyErr(id, "BRIDGE_ERROR", e.message ?: "Native call failed")
            }
        }
    }

    private fun handlePermissionGatedFetch(id: Long, params: JSONObject) {
        val extId = params.optString("extId", "")
        val urlStr = params.optString("url", "")
        if (extId.isEmpty() || urlStr.isEmpty()) {
            replyErr(id, "PERMISSION_DENIED", "net.fetch requires extId and url")
            return
        }
        val listRes = NativeEngine.call(dataDir, "ext.list")
        val arr = listRes.optJSONArray("data") ?: JSONArray()
        var allowed = false
        val targetHost = try { URL(urlStr).host.lowercase() } catch (_: Exception) { "" }
        for (i in 0 until arr.length()) {
            val e = arr.optJSONObject(i) ?: continue
            if (e.optString("id") == extId && e.optBoolean("enabled", false)) {
                val manifest = e.optJSONObject("manifest") ?: JSONObject()
                val perms = manifest.optJSONArray("permissions") ?: JSONArray()
                var hasNetPerm = false
                for (p in 0 until perms.length()) {
                    if (perms.optString(p) == "network") hasNetPerm = true
                }
                if (hasNetPerm) {
                    val hosts = manifest.optJSONArray("netHosts") ?: JSONArray()
                    for (h in 0 until hosts.length()) {
                        val pat = hosts.optString(h).lowercase()
                        if (pat == "*" || pat == targetHost) {
                            allowed = true
                            break
                        }
                    }
                }
                break
            }
        }
        if (!allowed) {
            replyErr(id, "PERMISSION_DENIED", "Host '$targetHost' not authorized for extension '$extId'")
            return
        }
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = params.optString("method", "GET")
            connectTimeout = 10_000
            readTimeout = 15_000
            val headers = params.optJSONObject("headers")
            headers?.keys()?.forEach { k ->
                setRequestProperty(k, headers.optString(k))
            }
            val body = params.optString("body", "")
            if (body.isNotEmpty() && requestMethod != "GET") {
                doOutput = true
                outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
        }
        val status = conn.responseCode
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.let { BufferedReader(InputStreamReader(it)).use { r -> r.readText() } } ?: ""
        conn.disconnect()
        replyOk(id, JSONObject().put("status", status).put("body", text))
    }

    private fun replyOk(id: Long, data: JSONObject) {
        val env = JSONObject().put("ok", true).put("data", data)
        replyRaw(id, env.toString())
    }

    private fun replyErr(id: Long, code: String, message: String) {
        val env = JSONObject()
            .put("ok", false)
            .put("error", JSONObject().put("code", code).put("message", message))
        replyRaw(id, env.toString())
    }

    private fun replyRaw(id: Long, jsonStr: String) {
        val quoted = JSONObject.quote(jsonStr)
        activity.runOnUiThread {
            webView.evaluateJavascript("window.__rlResolveRpc && window.__rlResolveRpc($id, $quoted);", null)
        }
    }

    fun shutdown() {
        io.shutdownNow()
    }
}
