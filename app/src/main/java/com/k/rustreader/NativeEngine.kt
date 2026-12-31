package com.k.rustreader

import org.json.JSONObject

object NativeEngine {
    init {
        System.loadLibrary("rustreader")
    }

    external fun nativeCall(dataDir: String, requestJson: String): String

    fun call(dataDir: String, method: String, params: JSONObject = JSONObject()): JSONObject {
        val req = JSONObject()
            .put("method", method)
            .put("params", params)
        val raw = nativeCall(dataDir, req.toString())
        return JSONObject(raw)
    }
}
