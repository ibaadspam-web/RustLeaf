package com.k.rustreader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.webkit.MimeTypeMap
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.ConcurrentHashMap

class AssetDirHandler(
    private val context: Context,
    private val assetPrefix: String
) : WebViewAssetLoader.PathHandler {

    override fun handle(path: String): WebResourceResponse? {
        return try {
            val clean = path.trimStart('/')
            if (clean.isEmpty() || clean.contains("..") || clean.contains('\u0000')) {
                return null
            }
            val fullPath = if (assetPrefix.isEmpty()) clean else "$assetPrefix/$clean"
            val stream = context.assets.open(fullPath)
            val mime = guessMime(clean)
            val resp = WebResourceResponse(mime, "UTF-8", stream)
            resp.responseHeaders = mapOf(
                "Access-Control-Allow-Origin" to "https://appassets.androidplatform.net",
                "Cache-Control" to "no-store"
            )
            resp
        } catch (_: Exception) {
            null
        }
    }
}

class ExtAssetHandler(
    private val baseDir: File,
    private val allowExtPrefix: Boolean = false
) : WebViewAssetLoader.PathHandler {

    override fun handle(path: String): WebResourceResponse? {
        return try {
            val cleanPath = path.trimStart('/')
            if (cleanPath.isEmpty() || cleanPath.contains('\u0000') || cleanPath.contains("..")) {
                return forbidden()
            }
            val canonicalBase = baseDir.canonicalFile
            val target = File(canonicalBase, cleanPath).canonicalFile

            if (allowExtPrefix) {
                val firstSeg = cleanPath.substringBefore('/')
                if (firstSeg.isEmpty() || firstSeg.startsWith('.')) return forbidden()
                val extRoot = File(canonicalBase, firstSeg).canonicalFile
                if (!target.path.startsWith(extRoot.path + File.separator) && target != extRoot) {
                    return forbidden()
                }
            } else {
                if (!target.path.startsWith(canonicalBase.path + File.separator) && target != canonicalBase) {
                    return forbidden()
                }
            }

            if (!target.exists() || !target.isFile) {
                return notFound()
            }
            val mime = guessMime(target.name)
            val resp = WebResourceResponse(mime, "UTF-8", FileInputStream(target))
            resp.responseHeaders = mapOf(
                "Access-Control-Allow-Origin" to "https://appassets.androidplatform.net",
                "Cache-Control" to "no-store"
            )
            resp
        } catch (_: Exception) {
            forbidden()
        }
    }

    private fun forbidden() = WebResourceResponse(
        "text/plain",
        "UTF-8",
        403,
        "Forbidden",
        emptyMap(),
        ByteArrayInputStream("Forbidden".toByteArray())
    )

    private fun notFound() = WebResourceResponse(
        "text/plain",
        "UTF-8",
        404,
        "Not Found",
        emptyMap(),
        ByteArrayInputStream("Not Found".toByteArray())
    )
}

internal fun guessMime(name: String): String {
    val ext = name.substringAfterLast('.', "").lowercase()
    return when (ext) {
        "js", "mjs" -> "application/javascript"
        "css" -> "text/css"
        "html", "htm" -> "text/html"
        "xhtml" -> "application/xhtml+xml"
        "json" -> "application/json"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        "woff2" -> "font/woff2"
        "woff" -> "font/woff"
        "ttf" -> "font/ttf"
        "otf" -> "font/otf"
        else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }
}

class PdfPageHandler(private val booksDir: File) : WebViewAssetLoader.PathHandler {
    private val cache = ConcurrentHashMap<String, ByteArray>()

    override fun handle(path: String): WebResourceResponse? {
        return try {
            val parts = path.trimStart('/').split('/')
            if (parts.size != 2) return null
            val bookId = parts[0]
            if (bookId.contains("..") || bookId.contains('/')) return null
            val pdfFile = File(booksDir, "$bookId/source.pdf").canonicalFile
            if (!pdfFile.exists() || !pdfFile.path.startsWith(booksDir.canonicalPath)) return null

            if (parts[1] == "meta.json") {
                ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                    PdfRenderer(pfd).use { renderer ->
                        val json = """{"pageCount":${renderer.pageCount}}"""
                        return WebResourceResponse(
                            "application/json",
                            "UTF-8",
                            ByteArrayInputStream(json.toByteArray())
                        )
                    }
                }
            }

            val pageIdx = parts[1].substringBefore('.').toIntOrNull() ?: return null
            val cacheKey = "$bookId:$pageIdx"
            val pngBytes = cache[cacheKey] ?: renderPage(pdfFile, pageIdx, 1080)?.also {
                if (cache.size > 16) cache.clear()
                cache[cacheKey] = it
            } ?: return null

            WebResourceResponse("image/png", null, ByteArrayInputStream(pngBytes))
        } catch (_: Exception) {
            null
        }
    }

    private fun renderPage(pdfFile: File, pageIndex: Int, targetWidth: Int): ByteArray? {
        ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                if (pageIndex < 0 || pageIndex >= renderer.pageCount) return null
                renderer.openPage(pageIndex).use { page ->
                    val scale = targetWidth.toFloat() / page.width.coerceAtLeast(1)
                    val w = targetWidth
                    val h = (page.height * scale).toInt().coerceAtLeast(1)
                    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(android.graphics.Color.WHITE)
                    page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    val out = ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.PNG, 92, out)
                    bmp.recycle()
                    return out.toByteArray()
                }
            }
        }
    }
}
