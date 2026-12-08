package com.dsolovyo.aifinancialhub

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.util.Base64
import android.view.ViewGroup
import android.widget.FrameLayout
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * Financial Hub: the single-file web app from the repo root, bundled in the APK and served
 * from https://appassets.androidplatform.net/assets/www/ by WebViewAssetLoader.
 * Everything the user enters stays in this app's WebView storage on the phone. The only network call
 * is the opt-in AI Coach (page fetch to the Supabase money-coach function; the page's CSP allows only that host). Export/Restore backup go through the system file picker.
 */
class MainActivity : AppCompatActivity() {

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$HOST/assets/www/index.html"
    }

    private lateinit var webView: WebView
    private lateinit var billing: BillingManager
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingExport: ByteArray? = null

    private val openDocument = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val cb = filePathCallback
        filePathCallback = null
        cb?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
    }

    private val createDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { uri ->
        val data = pendingExport
        pendingExport = null
        if (uri == null || data == null) return@registerForActivityResult
        try {
            contentResolver.openOutputStream(uri, "wt")?.use { it.write(data) }
            Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, "Could not save the file", Toast.LENGTH_LONG).show()
        }
    }

    /** Called from the page: window.AndroidBridge.saveFile(name, json). */
    inner class Bridge {
        @JavascriptInterface
        fun saveFile(name: String, content: String) {
            save(name, content.toByteArray(Charsets.UTF_8), "backup.json")
        }

        /** Called from the page: window.AndroidBridge.saveDataUrl(name, "data:image/png;base64,..."). */
        @JavascriptInterface
        fun saveDataUrl(name: String, dataUrl: String) {
            val comma = dataUrl.indexOf(',')
            if (!dataUrl.startsWith("data:") || comma < 0 || !dataUrl.substring(0, comma).endsWith(";base64")) return
            val bytes = try { Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT) } catch (e: Exception) { return }
            if (bytes.size > 10_000_000) return
            save(name, bytes, "image.png")
        }

        @JavascriptInterface
        fun billingQueryProducts() {
            billing.queryProducts()
        }

        @JavascriptInterface
        fun billingBuy(productId: String, basePlanId: String?, accountId: String) {
            billing.buy(productId, basePlanId, accountId)
        }

        @JavascriptInterface
        fun billingRestore() {
            billing.restore()
        }

        private fun save(name: String, bytes: ByteArray, fallback: String) {
            runOnUiThread {
                pendingExport = bytes
                val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80).ifBlank { fallback }
                createDocument.launch(safe)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)

        // Gemini 2026-12-06 (Samsung 3-button nav fix): padding a WebView does not shrink Chromium's
        // viewport, so the page's bottom bar sat under the navigation buttons. Pad a parent
        // FrameLayout instead so the WebView itself ends above the system bars.
        val container = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#0F3D3E")) }
        webView = WebView(this)
        container.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(container)

        // Edge-to-edge (required look on Android 15/16): pad the container by the system bars.
        ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = true
        }
        webView.addJavascriptInterface(Bridge(), "AndroidBridge")
        billing = BillingManager(this) { event, json ->
            runOnUiThread {
                val js = "window.__onBilling && window.__onBilling(${JSONObject.quote(event)}, ${JSONObject.quote(json)})"
                webView.evaluateJavascript(js, null)
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.host == HOST) return false
                // Any outside link opens in the user's browser (the AI Coach uses fetch, not navigation).
                if (url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto") {
                    try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: Exception) {}
                }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                val accept = params.acceptTypes.joinToString(",")
                val types = if (accept.contains("json")) arrayOf("application/json", "text/plain", "application/octet-stream")
                            else arrayOf("text/csv", "text/comma-separated-values", "text/plain", "application/vnd.ms-excel", "application/octet-stream")
                return try { openDocument.launch(types); true } catch (e: Exception) {
                    filePathCallback = null; false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })

        if (savedInstanceState != null) webView.restoreState(savedInstanceState) else webView.loadUrl(START_URL)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        if (::billing.isInitialized) billing.end()
        super.onDestroy()
    }
}
