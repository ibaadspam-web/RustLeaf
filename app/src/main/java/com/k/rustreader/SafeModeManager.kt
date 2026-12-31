package com.k.rustreader

import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject

object SafeModeManager {
    private const val PREFS = "rustleaf_safe_mode"
    private const val KEY_STRIKES = "boot_strikes"
    private const val MAX_STRIKES = 2

    fun onBootStart(context: Context, intent: Intent?): Boolean {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val forced = intent?.getBooleanExtra("safe_mode", false) == true ||
            intent?.action == "com.k.rustreader.ACTION_SAFE_MODE"
        if (forced) {
            return true
        }
        val strikes = prefs.getInt(KEY_STRIKES, 0) + 1
        prefs.edit().putInt(KEY_STRIKES, strikes).apply()
        return strikes >= MAX_STRIKES
    }

    fun markBootHealthy(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_STRIKES, 0)
            .apply()
    }

    fun disableAllExtensions(dataDir: String): Int {
        val res = NativeEngine.call(dataDir, "ext.list")
        if (!res.optBoolean("ok", false)) return 0
        val arr = res.optJSONArray("data") ?: JSONArray()
        var disabled = 0
        for (i in 0 until arr.length()) {
            val ext = arr.optJSONObject(i) ?: continue
            if (ext.optBoolean("enabled", false)) {
                val id = ext.optString("id")
                NativeEngine.call(
                    dataDir,
                    "ext.setEnabled",
                    JSONObject().put("extId", id).put("enabled", false)
                )
                disabled++
            }
        }
        return disabled
    }

    fun showRecoveryDialog(
        activity: MainActivity,
        dataDir: String,
        onContinueNormal: () -> Unit
    ) {
        val res = NativeEngine.call(dataDir, "ext.list")
        val arr = res.optJSONArray("data") ?: JSONArray()
        val items = mutableListOf<String>()
        val ids = mutableListOf<String>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id")
            val name = obj.optString("name", id)
            val enabled = obj.optBoolean("enabled", false)
            items.add(if (enabled) "$name (ON)" else "$name (OFF)")
            ids.add(id)
        }

        val message = if (items.isEmpty()) {
            "Safe Mode is active. No extensions are installed."
        } else {
            "Safe Mode is active — extensions were skipped this boot.\nTap Disable All to recover cleanly, or select an extension below."
        }

        AlertDialog.Builder(activity)
            .setTitle("RustLeaf Safe Mode")
            .setMessage(message)
            .setPositiveButton("Disable All & Restart") { _, _ ->
                val count = disableAllExtensions(dataDir)
                markBootHealthy(activity)
                Toast.makeText(activity, "Disabled $count extension(s)", Toast.LENGTH_SHORT).show()
                onContinueNormal()
            }
            .setNeutralButton("Manage Extensions") { _, _ ->
                if (ids.isNotEmpty()) {
                    AlertDialog.Builder(activity)
                        .setTitle("Installed Extensions")
                        .setItems(items.toTypedArray()) { _, which ->
                            val targetId = ids[which]
                            AlertDialog.Builder(activity)
                                .setTitle(items[which])
                                .setPositiveButton("Disable") { _, _ ->
                                    NativeEngine.call(
                                        dataDir,
                                        "ext.setEnabled",
                                        JSONObject().put("extId", targetId).put("enabled", false)
                                    )
                                    Toast.makeText(activity, "Disabled $targetId", Toast.LENGTH_SHORT).show()
                                }
                                .setNegativeButton("Uninstall") { _, _ ->
                                    NativeEngine.call(
                                        dataDir,
                                        "ext.uninstall",
                                        JSONObject().put("extId", targetId).put("wipeData", false)
                                    )
                                    Toast.makeText(activity, "Uninstalled $targetId", Toast.LENGTH_SHORT).show()
                                }
                                .setNeutralButton("Cancel", null)
                                .show()
                        }
                        .setPositiveButton("Done", null)
                        .show()
                }
            }
            .setNegativeButton("Continue in Safe Mode", null)
            .setCancelable(true)
            .show()
    }
}
