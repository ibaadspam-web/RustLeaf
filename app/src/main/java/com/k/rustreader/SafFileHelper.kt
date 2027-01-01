package com.k.rustreader

import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

class SafFileHelper(private val activity: MainActivity) {
    private var pendingPickCallback: ((JSONObject) -> Unit)? = null
    private var pendingExportCallback: ((JSONObject) -> Unit)? = null
    private var pendingExportBytes: ByteArray? = null

    private val openDocLauncher: ActivityResultLauncher<Intent> =
        activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = pendingPickCallback ?: return@registerForActivityResult
            pendingPickCallback = null
            if (result.resultCode != android.app.Activity.RESULT_OK || result.data == null) {
                cb(JSONObject().put("cancelled", true))
                return@registerForActivityResult
            }
            val data = result.data!!
            val uris = mutableListOf<Uri>()
            val clip = data.clipData
            if (clip != null) {
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else {
                data.data?.let { uris.add(it) }
            }
            if (uris.isEmpty()) {
                cb(JSONObject().put("cancelled", true))
                return@registerForActivityResult
            }
            Thread {
                try {
                    val files = JSONArray()
                    for (uri in uris) {
                        copyUriToCache(uri)?.let { files.put(it) }
                    }
                    if (files.length() == 0) {
                        cb(JSONObject().put("cancelled", true).put("error", "Could not read selected file"))
                    } else if (files.length() == 1) {
                        val first = files.getJSONObject(0)
                        val out = JSONObject()
                            .put("path", first.optString("path"))
                            .put("name", first.optString("name"))
                            .put("mime", first.optString("mime"))
                            .put("size", first.optLong("size"))
                            .put("files", files)
                        cb(out)
                    } else {
                        cb(JSONObject().put("files", files))
                    }
                } catch (t: Throwable) {
                    cb(JSONObject().put("cancelled", true).put("error", t.message ?: "Import failed"))
                }
            }.start()
        }

    private val createDocLauncher: ActivityResultLauncher<Intent> =
        activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = pendingExportCallback ?: return@registerForActivityResult
            val bytes = pendingExportBytes
            pendingExportCallback = null
            pendingExportBytes = null
            val uri = result.data?.data
            if (result.resultCode != android.app.Activity.RESULT_OK || uri == null || bytes == null) {
                cb(JSONObject().put("saved", false).put("cancelled", true))
                return@registerForActivityResult
            }
            Thread {
                try {
                    val outStream = activity.contentResolver.openOutputStream(uri)
                        ?: throw IllegalStateException("Could not open destination file")
                    outStream.use { out ->
                        out.write(bytes)
                        out.flush()
                    }
                    cb(JSONObject().put("saved", true).put("uri", uri.toString()))
                } catch (t: Throwable) {
                    cb(JSONObject().put("saved", false).put("error", t.message ?: "Write failed"))
                }
            }.start()
        }

    fun pickFile(params: JSONObject, callback: (JSONObject) -> Unit) {
        pendingPickCallback = callback
        val multiple = params.optBoolean("multiple", false)
        val mimeArr = params.optJSONArray("mimeTypes")
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (mimeArr != null && mimeArr.length() > 0) {
                val safeList = mutableListOf<String>()
                for (i in 0 until mimeArr.length()) {
                    val m = mimeArr.optString(i)
                    if (m.isNotBlank()) safeList.add(m)
                }
                if (safeList.isNotEmpty() && !safeList.contains("application/octet-stream")) {
                    putExtra(Intent.EXTRA_MIME_TYPES, safeList.toTypedArray())
                }
            }
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
        }
        activity.runOnUiThread {
            try {
                openDocLauncher.launch(intent)
            } catch (t: Throwable) {
                pendingPickCallback = null
                callback(JSONObject().put("cancelled", true).put("error", t.message ?: "Cannot open file picker"))
            }
        }
    }

    fun exportFile(params: JSONObject, callback: (JSONObject) -> Unit) {
        try {
            val filename = params.optString("filename", "rustleaf_export.json")
            val mimeType = params.optString("mimeType", "application/json").ifBlank { "application/json" }
            val contentBase64 = params.optString("contentBase64", "")
            pendingExportBytes = try {
                Base64.decode(contentBase64, Base64.DEFAULT)
            } catch (_: Throwable) {
                contentBase64.toByteArray(Charsets.UTF_8)
            }
            pendingExportCallback = callback
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mimeType
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                putExtra(Intent.EXTRA_TITLE, filename)
            }
            activity.runOnUiThread {
                try {
                    createDocLauncher.launch(intent)
                } catch (t: Throwable) {
                    pendingExportCallback = null
                    pendingExportBytes = null
                    callback(JSONObject().put("saved", false).put("error", t.message ?: "Cannot open save dialog"))
                }
            }
        } catch (t: Throwable) {
            pendingExportCallback = null
            pendingExportBytes = null
            callback(JSONObject().put("saved", false).put("error", t.message ?: "Export failed"))
        }
    }

    fun copyUriToCache(uri: Uri): JSONObject? {
        return try {
            var name = "imported_file"
            var size = 0L
            activity.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        name = cursor.getString(nameIdx) ?: name
                    }
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        size = cursor.getLong(sizeIdx)
                    }
                }
            }
            val safeName = name.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val dest = File(activity.cacheDir, "import_${System.currentTimeMillis()}_$safeName")
            activity.contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(dest).use { output ->
                    input.copyTo(output)
                }
            } ?: return null
            val mime = activity.contentResolver.getType(uri) ?: "application/octet-stream"
            JSONObject()
                .put("path", dest.absolutePath)
                .put("name", name)
                .put("mime", mime)
                .put("size", if (size > 0) size else dest.length())
        } catch (_: Throwable) {
            null
        }
    }
}
