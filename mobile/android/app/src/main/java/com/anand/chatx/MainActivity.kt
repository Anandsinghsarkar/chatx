package com.anand.chatx

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.DownloadListener
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import com.google.firebase.FirebaseApp
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.URLConnection
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : AppCompatActivity() {

    private lateinit var rootLayout: LinearLayout
    private lateinit var statusBarSpacer: View
    private lateinit var contentContainer: FrameLayout
    private lateinit var bottomSpacer: View
    private lateinit var errorOverlay: LinearLayout
    private lateinit var errorMessageView: TextView
    private var webView: WebView? = null

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingCameraFile: File? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var isDarkThemeUi: Boolean = false
    private var notificationPermissionPrompted = false

    private val notifCounter = AtomicInteger(100)
    private val httpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .build()
    }

    private val assetLoader by lazy {
        WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.PathHandler { path ->
                servePackagedAsset(path)
            })
            .build()
    }

    private val qrScannerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val code = result.data?.getStringExtra(QrScannerActivity.EXTRA_QR_RESULT)
            if (!code.isNullOrBlank()) {
                val quoted = JSONObject.quote(code)
                webView?.post {
                    webView?.evaluateJavascript(
                        "window.__chatxNativeQrCallback && window.__chatxNativeQrCallback($quoted);",
                        null
                    )
                }
            }
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris: Array<Uri>? = when {
            result.resultCode != Activity.RESULT_OK -> null
            result.data?.data != null || result.data?.clipData != null ->
                WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            pendingCameraUri != null && (pendingCameraFile?.length() ?: 0L) > 0L ->
                arrayOf(pendingCameraUri!!)
            else -> null
        }
        filePathCallback?.onReceiveValue(uris)
        filePathCallback = null
        pendingCameraUri = null
        pendingCameraFile = null
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            val audioOk = grants[Manifest.permission.RECORD_AUDIO] == true || hasPermission(Manifest.permission.RECORD_AUDIO)
            val cameraOk = grants[Manifest.permission.CAMERA] == true || hasPermission(Manifest.permission.CAMERA)
            val approved = req.resources.filter { res ->
                when (res) {
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE -> audioOk
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE -> cameraOk
                    else -> false
                }
            }.toTypedArray()
            if (approved.isNotEmpty()) {
                req.grant(approved)
            } else {
                req.deny()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.parseColor("#1565C0")),
            navigationBarStyle = SystemBarStyle.light(Color.WHITE, Color.parseColor("#0F172A"))
        )
        // Eagerly initialize WebViewAssetLoader on the main thread before WebView IO requests arrive
        assetLoader

        rootLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        statusBarSpacer = View(this).apply {
            setBackgroundColor(Color.parseColor("#1565C0"))
        }
        contentContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#F4F7FB"))
        }
        bottomSpacer = View(this).apply {
            setBackgroundColor(Color.WHITE)
        }

        // Native fallback overlay (never shows blank screen if WebView fails/crashes)
        errorOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#F4F7FB"))
            setPadding(48, 48, 48, 48)
            visibility = View.GONE
        }
        val errTitle = TextView(this).apply {
            text = "ChatX could not load right now"
            textSize = 20f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#0F172A"))
            gravity = Gravity.CENTER
        }
        errorMessageView = TextView(this).apply {
            text = "Tap Retry below to reload your secure workspace."
            textSize = 14f
            setTextColor(Color.parseColor("#475569"))
            gravity = Gravity.CENTER
            setPadding(0, 16, 0, 32)
        }
        val retryBtn = Button(this).apply {
            text = "Reload ChatX"
            setTextColor(Color.WHITE)
            setBackgroundColor(Color.parseColor("#1565C0"))
            setOnClickListener {
                errorOverlay.visibility = View.GONE
                loadAppUrl(intent)
            }
        }
        errorOverlay.addView(errTitle)
        errorOverlay.addView(errorMessageView)
        errorOverlay.addView(retryBtn)

        rootLayout.addView(statusBarSpacer, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0))
        rootLayout.addView(contentContainer, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        rootLayout.addView(bottomSpacer, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0))
        setContentView(rootLayout)

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { _, insets ->
            val mask = WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or
                WindowInsetsCompat.Type.ime()
            val bars = insets.getInsets(mask)
            statusBarSpacer.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                bars.top
            )
            bottomSpacer.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                bars.bottom
            )
            rootLayout.setPadding(bars.left, 0, bars.right, 0)
            WindowInsetsCompat.CONSUMED
        }

        val wv = try {
            WebView(this)
        } catch (err: Throwable) {
            contentContainer.addView(
                errorOverlay,
                FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            )
            errorMessageView.text = "Android WebView is unavailable or updating (${err.javaClass.simpleName}). Update Android System WebView from Play Store and tap Reload."
            errorOverlay.visibility = View.VISIBLE
            return
        }

        webView = wv
        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        contentContainer.addView(
            wv,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        contentContainer.addView(
            errorOverlay,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        configureWebView(wv)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val activeWv = webView
                if (activeWv == null) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    return
                }
                activeWv.evaluateJavascript("(function(){return window.chatxHandleBack ? window.chatxHandleBack() : false;})()") { result ->
                    if (result != "true") {
                        if (activeWv.canGoBack()) {
                            activeWv.goBack()
                        } else {
                            isEnabled = false
                            onBackPressedDispatcher.onBackPressed()
                        }
                    }
                }
            }
        })

        loadAppUrl(intent)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            userAgentString = "$userAgentString ChatXAndroid/${BuildConfig.VERSION_NAME} AndroidSDK/${Build.VERSION.SDK_INT}"
        }

        wv.addJavascriptInterface(ChatXNativeBridge(), "ChatXNative")

        wv.setDownloadListener(DownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (url.startsWith("https://") || url.startsWith("http://")) {
                try {
                    val req = DownloadManager.Request(Uri.parse(url)).apply {
                        if (!mimeType.isNullOrBlank()) setMimeType(mimeType)
                        addRequestHeader("User-Agent", userAgent)
                        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                        val guess = URLUtilGuessFilename(url, contentDisposition, mimeType)
                        setTitle(guess)
                        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, guess)
                    }
                    val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                    dm.enqueue(req)
                } catch (_: Exception) {
                    // ignore
                }
            }
        })

        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                if (request.url.host == "appassets.androidplatform.net") {
                    if (request.method.equals("OPTIONS", ignoreCase = true)) {
                        val cors = mapOf(
                            "Access-Control-Allow-Origin" to "*",
                            "Access-Control-Allow-Methods" to "GET, OPTIONS",
                            "Access-Control-Allow-Headers" to "*"
                        )
                        return WebResourceResponse("text/plain", "UTF-8", 204, "No Content", cors, ByteArrayInputStream(ByteArray(0)))
                    }
                    return assetLoader.shouldInterceptRequest(request.url)
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith("https://appassets.androidplatform.net/")) {
                    return false
                }
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                errorOverlay.visibility = View.GONE
                if (!notificationPermissionPrompted) {
                    notificationPermissionPrompted = true
                    requestGentleStartupPermissions()
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    errorMessageView.text = "Unable to display local ChatX UI (${error?.description ?: "Error"}). Tap Reload ChatX."
                    errorOverlay.visibility = View.VISIBLE
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 200) >= 400) {
                    errorMessageView.text = "Unable to display ChatX UI (HTTP ${errorResponse?.statusCode}). Tap Reload ChatX."
                    errorOverlay.visibility = View.VISIBLE
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                errorMessageView.text = "Display engine restarted cleanly. Tap Reload ChatX."
                errorOverlay.visibility = View.VISIBLE
                return true
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                if (consoleMessage?.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    android.util.Log.e(
                        "ChatXWeb",
                        "${consoleMessage.sourceId()}:${consoleMessage.lineNumber()} ${consoleMessage.message()}"
                    )
                }
                return super.onConsoleMessage(consoleMessage)
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    handleWebPermissionRequest(request)
                }
            }

            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback

                val galleryIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "image/*"
                    if (fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                }

                val extraIntents = mutableListOf<Intent>()
                if (hasPermission(Manifest.permission.CAMERA)) {
                    createCameraCaptureIntent()?.let { extraIntents.add(it) }
                }

                val chooser = Intent.createChooser(galleryIntent, "Select Image").apply {
                    if (extraIntents.isNotEmpty()) {
                        putExtra(Intent.EXTRA_INITIAL_INTENTS, extraIntents.toTypedArray())
                    }
                }

                return try {
                    fileChooserLauncher.launch(chooser)
                    true
                } catch (_: Exception) {
                    filePathCallback = null
                    pendingCameraUri = null
                    pendingCameraFile = null
                    false
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleDeepLinkIntent(intent)
    }

    private fun createCameraCaptureIntent(): Intent? {
        return try {
            val camDir = File(cacheDir, "camera").apply { mkdirs() }
            val photoFile = File(camDir, "chatx_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "${BuildConfig.APPLICATION_ID}.fileprovider", photoFile)
            pendingCameraFile = photoFile
            pendingCameraUri = uri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun servePackagedAsset(rawPath: String): WebResourceResponse? {
        val cleanRel = rawPath.trimStart('/').ifEmpty { "index.html" }
        if (cleanRel.contains("..")) return null

        val targetRel = if (tryAssetExists("www/$cleanRel")) {
            "www/$cleanRel"
        } else if (!cleanRel.substringAfterLast('/', cleanRel).contains('.')) {
            "www/index.html"
        } else {
            return null
        }

        return try {
            val stream = assets.open(targetRel)
            val mime = guessMimeType(targetRel)
            val headers = mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "no-cache"
            )
            WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream)
        } catch (_: Exception) {
            null
        }
    }

    private fun tryAssetExists(assetPath: String): Boolean {
        return try {
            assets.open(assetPath).use { true }
        } catch (_: Exception) {
            false
        }
    }

    private fun guessMimeType(path: String): String {
        return when (path.substringAfterLast('.', "").lowercase()) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "webmanifest" -> "application/manifest+json"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "ico" -> "image/x-icon"
            "txt" -> "text/plain"
            else -> URLConnection.guessContentTypeFromName(path) ?: "application/octet-stream"
        }
    }

    private fun URLUtilGuessFilename(url: String, contentDisposition: String?, mimeType: String?): String {
        if (!contentDisposition.isNullOrBlank()) {
            val match = Regex("filename=\"?([^\";]+)\"?").find(contentDisposition)
            if (match != null) return match.groupValues[1]
        }
        val clean = url.substringBefore('?').substringAfterLast('/', "chatx-file")
        if (clean.contains('.')) return clean
        val ext = when (mimeType?.lowercase()) {
            "image/png" -> ".png"
            "image/webp" -> ".webp"
            "text/plain" -> ".txt"
            "application/json" -> ".json"
            else -> ".jpg"
        }
        return "$clean$ext"
    }

    private fun loadAppUrl(intent: Intent?) {
        val baseUrl = "https://appassets.androidplatform.net/index.html"
        val hash = extractDeepLinkHash(intent)
        webView?.loadUrl(if (hash.isNotEmpty()) "$baseUrl$hash" else baseUrl)
    }

    private fun handleDeepLinkIntent(intent: Intent?) {
        val hash = extractDeepLinkHash(intent)
        if (hash.isNotEmpty()) {
            val escaped = hash.replace("'", "")
            webView?.evaluateJavascript("window.location.hash = '$escaped';", null)
        }
    }

    private fun extractDeepLinkHash(intent: Intent?): String {
        val data = intent?.data ?: return ""
        if (data.scheme == "chatx" && data.host == "u") {
            val uid = data.lastPathSegment ?: return ""
            return "#/u/$uid"
        }
        return ""
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun requestGentleStartupPermissions() {
        val needed = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P && !hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
            needed.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }
        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
        }
    }

    private fun handleWebPermissionRequest(request: PermissionRequest) {
        val missing = mutableListOf<String>()
        val grantedResources = mutableListOf<String>()
        for (res in request.resources) {
            when (res) {
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.RECORD_AUDIO)) {
                        grantedResources.add(res)
                    } else {
                        missing.add(Manifest.permission.RECORD_AUDIO)
                    }
                }
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                    if (hasPermission(Manifest.permission.CAMERA)) {
                        grantedResources.add(res)
                    } else {
                        missing.add(Manifest.permission.CAMERA)
                    }
                }
            }
        }
        if (missing.isEmpty()) {
            if (grantedResources.isNotEmpty()) {
                request.grant(grantedResources.toTypedArray())
            } else {
                request.deny()
            }
        } else {
            pendingWebPermissionRequest = request
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun applySystemBarColors(dark: Boolean) {
        isDarkThemeUi = dark
        runOnUiThread {
            try {
                val navBg = if (dark) Color.parseColor("#0F172A") else Color.WHITE
                bottomSpacer.setBackgroundColor(navBg)
                rootLayout.setBackgroundColor(navBg)
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                controller.isAppearanceLightStatusBars = false
                controller.isAppearanceLightNavigationBars = !dark
            } catch (_: Exception) {
                // Ignore if window decorView is not yet attached on OEM devices
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun applyAudioRouteLegacy(am: AudioManager, route: String): Boolean {
        return when (route) {
            "speaker" -> {
                am.stopBluetoothSco()
                am.isBluetoothScoOn = false
                am.isSpeakerphoneOn = true
                true
            }
            "bluetooth" -> {
                am.isSpeakerphoneOn = false
                am.startBluetoothSco()
                am.isBluetoothScoOn = true
                true
            }
            else -> {
                am.stopBluetoothSco()
                am.isBluetoothScoOn = false
                am.isSpeakerphoneOn = false
                true
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun resetAudioRouteInternal() {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.clearCommunicationDevice()
        } else {
            am.stopBluetoothSco()
            am.isBluetoothScoOn = false
            am.isSpeakerphoneOn = false
        }
        am.mode = AudioManager.MODE_NORMAL
    }

    @Suppress("DEPRECATION")
    private fun saveDownloadedBytes(filename: String, mimeType: String, bytes: ByteArray): String {
        val cleanName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "chatx-file" }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ChatX")
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                contentResolver.openOutputStream(uri)?.use { out ->
                    ByteArrayInputStream(bytes).copyTo(out)
                }
                return "Downloads/ChatX/$cleanName"
            }
        }
        val legacyDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "ChatX").apply {
            mkdirs()
        }
        val outFile = File(legacyDir, cleanName)
        FileOutputStream(outFile).use { it.write(bytes) }
        return outFile.name
    }

    private fun safeStorageKey(raw: String): String {
        return raw.replace(Regex("[^a-zA-Z0-9._:-]"), "_").ifBlank { "default" }
    }

    private fun vaultDir(): File = File(filesDir, "chatx_vault").apply { mkdirs() }
    private fun mediaVaultDir(): File = File(filesDir, "chatx_media").apply { mkdirs() }

    @Suppress("DEPRECATION")
    private fun saveImageToPhoneGalleryIfNeeded(safeId: String, filename: String, mimeType: String, bytes: ByteArray): String {
        val galleryPrefs = getSharedPreferences("chatx_gallery_saved", MODE_PRIVATE)
        if (galleryPrefs.getBoolean(safeId, false)) return ""

        val cleanName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "$safeId.jpg" }
        val cleanMime = if (mimeType.startsWith("image/")) mimeType else "image/jpeg"

        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, cleanName)
                    put(MediaStore.Images.Media.MIME_TYPE, cleanMime)
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/ChatX")
                }
                val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    contentResolver.openOutputStream(uri)?.use { out ->
                        ByteArrayInputStream(bytes).copyTo(out)
                    }
                    galleryPrefs.edit().putBoolean(safeId, true).apply()
                    "Pictures/ChatX/$cleanName"
                } else {
                    ""
                }
            } else if (hasPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                val picDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "ChatX").apply {
                    mkdirs()
                }
                val outFile = File(picDir, cleanName)
                FileOutputStream(outFile).use { it.write(bytes) }
                galleryPrefs.edit().putBoolean(safeId, true).apply()
                "Pictures/ChatX/$cleanName"
            } else {
                ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    inner class ChatXNativeBridge {
        private val prefs by lazy { getSharedPreferences("chatx_prefs", MODE_PRIVATE) }

        @JavascriptInterface
        fun isAndroidApp(): Boolean = true

        @JavascriptInterface
        fun getApiLevel(): Int = Build.VERSION.SDK_INT

        @JavascriptInterface
        fun getAppVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getFirebaseReady(): Boolean {
            return try {
                FirebaseApp.getApps(this@MainActivity).isNotEmpty()
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun openQrScanner(): Boolean {
            runOnUiThread {
                qrScannerLauncher.launch(Intent(this@MainActivity, QrScannerActivity::class.java))
            }
            return true
        }

        @JavascriptInterface
        fun showNotification(title: String, body: String, category: String) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !hasPermission(Manifest.permission.POST_NOTIFICATIONS)) {
                    return
                }
                val channel = when (category) {
                    "call" -> ChatXApplication.CHANNEL_CALLS
                    "group" -> ChatXApplication.CHANNEL_GROUPS
                    else -> ChatXApplication.CHANNEL_MESSAGES
                }
                val openIntent = Intent(this@MainActivity, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                }
                val pi = PendingIntent.getActivity(
                    this@MainActivity,
                    0,
                    openIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                val notif = NotificationCompat.Builder(this@MainActivity, channel)
                    .setSmallIcon(R.mipmap.ic_launcher_round)
                    .setContentTitle(title.ifBlank { "ChatX" })
                    .setContentText(body)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build()
                NotificationManagerCompat.from(this@MainActivity).notify(notifCounter.incrementAndGet(), notif)
            } catch (_: Exception) {
                // ignore
            }
        }

        @JavascriptInterface
        fun checkServerHealth(): Boolean {
            return try {
                val base = getServerUrl().trimEnd('/')
                val req = Request.Builder().url("$base/api/health").get().build()
                httpClient.newCall(req).execute().use { it.isSuccessful }
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun getServerUrl(): String {
            val saved = prefs.getString("server_url", null)?.trim()
            if (
                saved.isNullOrEmpty() ||
                saved == "http://10.0.2.2:8787" ||
                saved == "http://127.0.0.1:8787" ||
                saved == "https://chatx-kohl.vercel.app"
            ) {
                return "https://chatx-api.cyberkingapi.workers.dev"
            }
            return saved
        }

        @JavascriptInterface
        fun setServerUrl(url: String) {
            prefs.edit().putString("server_url", url.trim()).apply()
        }

        @JavascriptInterface
        fun getDefaultServerUrl(): String = getServerUrl()

        @JavascriptInterface
        fun setDefaultServerUrl(url: String) = setServerUrl(url)

        @JavascriptInterface
        fun setDarkMode(dark: Boolean) {
            applySystemBarColors(dark)
        }

        @JavascriptInterface
        fun setAudioRoute(route: String): Boolean {
            return try {
                val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val targets = when (route) {
                        "speaker" -> listOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER)
                        "bluetooth" -> listOf(
                            AudioDeviceInfo.TYPE_BLE_HEADSET,
                            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        )
                        else -> listOf(
                            AudioDeviceInfo.TYPE_WIRED_HEADSET,
                            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                            AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                        )
                    }
                    val chosen = am.availableCommunicationDevices.firstOrNull { dev ->
                        targets.contains(dev.type)
                    }
                    if (chosen != null) am.setCommunicationDevice(chosen) else false
                } else {
                    applyAudioRouteLegacy(am, route)
                }
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun resetAudioRoute() {
            try {
                resetAudioRouteInternal()
            } catch (_: Exception) {
                // ignore
            }
        }

        @JavascriptInterface
        fun saveBase64File(filename: String, mimeType: String, base64Data: String): String {
            return try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                saveDownloadedBytes(filename, mimeType.ifBlank { "application/octet-stream" }, bytes)
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun copyToClipboard(text: String): Boolean {
            return try {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("ChatX", text))
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun shareText(title: String, text: String, url: String): Boolean {
            val combined = listOf(text.trim(), url.trim()).filter { it.isNotEmpty() }.joinToString("\n")
            if (combined.isEmpty()) return false
            return try {
                runOnUiThread {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
                        putExtra(Intent.EXTRA_TEXT, combined)
                    }
                    startActivity(Intent.createChooser(shareIntent, title.ifBlank { "Share via" }))
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun shareBase64File(
            title: String,
            filename: String,
            mimeType: String,
            base64Data: String,
            text: String
        ): Boolean {
            return try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val sharedDir = File(cacheDir, "shared").apply { mkdirs() }
                val cleanName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank {
                    "chatx_share_${System.currentTimeMillis()}.png"
                }
                val target = File(sharedDir, cleanName)
                FileOutputStream(target).use { it.write(bytes) }
                val uri = FileProvider.getUriForFile(
                    this@MainActivity,
                    "${BuildConfig.APPLICATION_ID}.fileprovider",
                    target
                )
                val cleanMime = mimeType.ifBlank { "image/png" }
                runOnUiThread {
                    val shareIntent = Intent(Intent.ACTION_SEND).apply {
                        type = cleanMime
                        putExtra(Intent.EXTRA_STREAM, uri)
                        if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
                        if (text.isNotBlank()) putExtra(Intent.EXTRA_TEXT, text)
                        clipData = ClipData.newRawUri(cleanName, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(shareIntent, title.ifBlank { "Share via" }))
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun saveVaultJson(key: String, jsonText: String): Boolean {
            return try {
                val safe = safeStorageKey(key)
                val target = File(vaultDir(), "$safe.json")
                target.writeText(jsonText, Charsets.UTF_8)
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun readVaultJson(key: String): String {
            return try {
                val safe = safeStorageKey(key)
                val target = File(vaultDir(), "$safe.json")
                if (target.exists()) target.readText(Charsets.UTF_8) else ""
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun listVaultKeys(prefix: String): String {
            return try {
                val safePrefix = safeStorageKey(prefix)
                val arr = JSONArray()
                vaultDir().listFiles()?.forEach { file ->
                    if (file.isFile && file.name.endsWith(".json")) {
                        val content = file.readText(Charsets.UTF_8)
                        val obj = JSONObject(content)
                        val recKey = obj.optString("key", "")
                        if (prefix.isBlank() || recKey.startsWith(prefix) || file.name.startsWith(safePrefix)) {
                            arr.put(obj)
                        }
                    }
                }
                arr.toString()
            } catch (_: Exception) {
                "[]"
            }
        }

        @JavascriptInterface
        fun deleteVaultKey(key: String): Boolean {
            return try {
                val safe = safeStorageKey(key)
                File(vaultDir(), "$safe.json").delete()
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun clearVaultByPrefix(prefix: String): Boolean {
            return try {
                vaultDir().listFiles()?.forEach { file ->
                    if (file.isFile && file.name.endsWith(".json")) {
                        if (prefix.isBlank()) {
                            file.delete()
                        } else {
                            val obj = JSONObject(file.readText(Charsets.UTF_8))
                            val owner = obj.optString("ownerUserId", "")
                            val recKey = obj.optString("key", "")
                            if (owner == prefix || recKey.startsWith(prefix)) {
                                file.delete()
                            }
                        }
                    }
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun saveInternalMedia(
            mediaId: String,
            filename: String,
            mimeType: String,
            base64Data: String,
            saveToGallery: Boolean
        ): String {
            return try {
                val safeId = safeStorageKey(mediaId)
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val cleanName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_").ifBlank { "$safeId.jpg" }
                val cleanMime = if (mimeType.isNotBlank()) mimeType else "image/jpeg"

                val binFile = File(mediaVaultDir(), "$safeId.bin")
                FileOutputStream(binFile).use { it.write(bytes) }

                val meta = JSONObject().apply {
                    put("mediaId", mediaId)
                    put("filename", cleanName)
                    put("mimeType", cleanMime)
                    put("sizeBytes", bytes.size)
                    put("savedAt", System.currentTimeMillis())
                }
                File(mediaVaultDir(), "$safeId.json").writeText(meta.toString(), Charsets.UTF_8)

                val galleryPath = if (saveToGallery) {
                    saveImageToPhoneGalleryIfNeeded(safeId, cleanName, cleanMime, bytes)
                } else {
                    ""
                }
                if (galleryPath.isNotEmpty()) galleryPath else "Internal/ChatX/$cleanName"
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun loadInternalMedia(mediaId: String): String {
            return try {
                val safeId = safeStorageKey(mediaId)
                val binFile = File(mediaVaultDir(), "$safeId.bin")
                val metaFile = File(mediaVaultDir(), "$safeId.json")
                if (!binFile.exists()) return ""
                val meta = if (metaFile.exists()) JSONObject(metaFile.readText(Charsets.UTF_8)) else JSONObject()
                meta.put("mediaId", mediaId)
                meta.put("base64", Base64.encodeToString(binFile.readBytes(), Base64.NO_WRAP))
                meta.toString()
            } catch (_: Exception) {
                ""
            }
        }

        @JavascriptInterface
        fun deleteInternalMedia(mediaId: String): Boolean {
            return try {
                val safeId = safeStorageKey(mediaId)
                File(mediaVaultDir(), "$safeId.bin").delete()
                File(mediaVaultDir(), "$safeId.json").delete()
                true
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun getInternalMediaStats(): String {
            return try {
                var count = 0
                var totalBytes = 0L
                mediaVaultDir().listFiles()?.forEach { f ->
                    if (f.isFile && f.name.endsWith(".bin")) {
                        count += 1
                        totalBytes += f.length()
                    }
                }
                JSONObject().apply {
                    put("count", count)
                    put("totalBytes", totalBytes)
                }.toString()
            } catch (_: Exception) {
                "{\"count\":0,\"totalBytes\":0}"
            }
        }

        @JavascriptInterface
        fun clearAllInternalMedia(): Boolean {
            return try {
                mediaVaultDir().listFiles()?.forEach { it.delete() }
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    override fun onDestroy() {
        try {
            resetAudioRouteInternal()
        } catch (_: Exception) {
            // ignore
        }
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
