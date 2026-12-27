package io.github.emre1001.gigashare

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.MimeTypeMap
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** Android 17: without it the system drops all LAN traffic of apps targeting 37 (discovery and transfers). */
private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
private const val RELEASES = "https://github.com/Emre1001/Giga-Share/releases/download/"

class MainActivity : TauriActivity() {
  private var multicastLock: WifiManager.MulticastLock? = null
  private var webView: WebView? = null
  private var insets: Insets = Insets.NONE
  @Volatile private var updateCancelled = false
  private var updateHandedOff = false
  /** Conversation to open, from a tapped message notification. */
  private var openChat: String? = null
  /** Call answered from its notification. */
  private var answer: String? = null
  private val updateDir get() = File(cacheDir, "updates")

  private val folderPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
    if (tree != null) keepAccess(tree)
    folderPicked(tree?.let { "$it#${Uri.encode(folderName(it))}" } ?: "")
  }

  /** The access has to outlive this activity: a transfer goes on after the app was swiped away. */
  private fun keepAccess(tree: Uri) {
    try {
      contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      // Android keeps a limited number of them; the last few are enough.
      contentResolver.persistedUriPermissions.sortedByDescending { it.persistedTime }.drop(16).forEach {
        contentResolver.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    } catch (e: SecurityException) { } // The provider grants it only for now.
  }

  private fun folderName(tree: Uri): String {
    val id = DocumentsContract.getTreeDocumentId(tree)
    return try { displayName(DocumentsContract.buildDocumentUriUsingTree(tree, id)) } catch (e: Exception) { null }
      ?: id.substringAfterLast('/').substringAfterLast(':')
  }

  /** `uri` is empty when nothing was chosen. */
  private fun folderPicked(uri: String) {
    webView?.evaluateJavascript("window.__gsFolder && window.__gsFolder(${JSONObject.quote(uri)})", null)
  }

  // Back closes the newest overlay in the web layer; only with nothing open does the system leave the app.
  private val backCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      val wv = webView ?: return leave()
      wv.evaluateJavascript("window.__nativeBack ? window.__nativeBack() : false") { r -> if (r != "true") leave() }
    }
    private fun leave() {
      isEnabled = false
      onBackPressedDispatcher.onBackPressed()
      isEnabled = true
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    updateDir.deleteRecursively() // installer files are never kept
    // Many Android devices drop UDP broadcasts unless a MulticastLock is held.
    val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    multicastLock = wifi.createMulticastLock("giga-share-discovery").apply {
      setReferenceCounted(false)
      acquire()
    }
    val wanted = mutableListOf<String>()
    if (Build.VERSION.SDK_INT >= 37) wanted += LOCAL_NETWORK
    if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
    if (Build.VERSION.SDK_INT <= 29) wanted += Manifest.permission.WRITE_EXTERNAL_STORAGE
    val missing = wanted.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    if (missing.isNotEmpty()) {
      getSharedPreferences("permissions", Context.MODE_PRIVATE).edit()
        .putBoolean("asked_lan", true).putBoolean("asked_notify", true).apply()
      requestPermissions(missing.toTypedArray(), 1)
    }
    handleShare(intent)
    if (savedInstanceState == null) { handleChat(intent); handleCall(intent) }
  }

  private fun open(f: File): String {
    if (!f.exists()) return "gone"
    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase())
    val uri = try { FileProvider.getUriForFile(this, "$packageName.fileprovider", f) }
      catch (e: IllegalArgumentException) { return e.message ?: "noapp" }
    // The exact type first; "anything" lets the person pick an app for unknown files.
    for (type in listOfNotNull(mime, "*/*")) {
      val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      view.clipData = ClipData.newRawUri(f.name, uri)
      try {
        startActivity(view)
        return ""
      } catch (e: ActivityNotFoundException) {
        // Try the next, wider type.
      } catch (e: Exception) {
        return e.message ?: e.toString()
      }
    }
    return "noapp"
  }

  private fun handleChat(intent: Intent?) {
    openChat = intent?.getStringExtra("chat") ?: return
    webView?.evaluateJavascript("window.dispatchEvent(new Event('gs-open-chat'))", null)
  }

  private fun has(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    permissionsChanged()
  }

  /** Permissions may have changed (prompt answered, back from the system settings): search again, refresh the UI. */
  private fun permissionsChanged() {
    try { if (GigaNotify.alive) GigaNotify.nativeRescan() } catch (e: UnsatisfiedLinkError) { }
    webView?.evaluateJavascript("window.dispatchEvent(new Event('gs-permissions'))", null)
  }

  private fun openAppSettings() = startActivity(
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))

  /** Opens the first of these system screens that exists on this device. */
  private fun openFirst(vararg intents: Intent) {
    for (i in intents) try { startActivity(i); return } catch (e: Exception) { }
  }

  override fun onPause() {
    GigaNotify.inFront = false
    super.onPause()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleShare(intent)
    handleChat(intent)
    handleCall(intent)
  }

  private fun handleCall(intent: Intent?) {
    answer = intent?.getStringExtra("answer") ?: return
    intent.removeExtra("answer")
    webView?.evaluateJavascript("window.dispatchEvent(new Event('gs-answer-call'))", null)
  }

  override fun onStart() {
    super.onStart()
    multicastLock?.let { if (!it.isHeld) it.acquire() }
  }

  /** Off screen the background service holds its own lock; the activity must not keep the radio busy. */
  override fun onStop() {
    multicastLock?.let { if (it.isHeld) it.release() }
    super.onStop()
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Bridge(), "GigaNative")
    // The remote's arrows and OK reach the page only while the WebView holds the focus.
    if (GigaNotify.isTv(this)) {
      webView.isFocusable = true
      webView.isFocusableInTouchMode = true
      webView.requestFocus()
    }
    onBackPressedDispatcher.addCallback(this, backCallback)
    // Edge-to-edge: forward bar/cut-out insets to CSS (--native-inset-*), shrink the WebView above the keyboard.
    ViewCompat.setOnApplyWindowInsetsListener(webView) { v, all ->
      val bars = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val imeVisible = all.isVisible(WindowInsetsCompat.Type.ime())
      val ime = all.getInsets(WindowInsetsCompat.Type.ime()).bottom
      (v.layoutParams as? ViewGroup.MarginLayoutParams)?.let {
        val want = if (imeVisible) ime else 0
        if (it.bottomMargin != want) { it.bottomMargin = want; v.layoutParams = it }
      }
      insets = Insets.of(bars.left, bars.top, bars.right, if (imeVisible) 0 else bars.bottom)
      v.post { webView.evaluateJavascript("window.__gsInsets && window.__gsInsets(${insetsJson()})", null) }
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onResume() {
    super.onResume()
    GigaNotify.inFront = true
    permissionsChanged()
    // Process survived in the background without UI (app swiped away): Rust attaches a new webview.
    try { GigaNotify.nativeEnsureWindow() } catch (e: UnsatisfiedLinkError) { }
    // Back from the system installer (installed or cancelled): the APK is no longer needed.
    if (updateHandedOff) { updateHandedOff = false; updateDir.deleteRecursively() }
  }

  private fun insetsJson(): String {
    val d = resources.displayMetrics.density
    return JSONObject().put("top", insets.top / d).put("right", insets.right / d)
      .put("bottom", insets.bottom / d).put("left", insets.left / d).toString()
  }

  private fun emitUpdate(json: JSONObject) = runOnUiThread {
    webView?.evaluateJavascript("window.__gsUpdate && window.__gsUpdate($json)", null)
  }

  /** `window.GigaNative` in the web layer. */
  @androidx.annotation.Keep
  inner class Bridge {
    @JavascriptInterface fun insets(): String = insetsJson()

    /** Opens a received file in another app. "" when it worked, "noapp" or the error otherwise. */
    @JavascriptInterface fun openFile(path: String): String = open(File(path))

    @JavascriptInterface fun isTv(): Boolean = GigaNotify.isTv(this@MainActivity)

    /** Choosing files on a TV needs access to the storage: there is no system file dialog there. */
    @JavascriptInterface fun requestStorage() = runOnUiThread {
      if (Build.VERSION.SDK_INT >= 30) {
        openFirst(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")),
          Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION),
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
      } else requestPermissions(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE), 3)
    }

    /** A call keeps microphone (and camera) while the app is in the background. */
    @JavascriptInterface fun callActive(on: Boolean, video: Boolean) = runOnUiThread { GigaNotify.call(this@MainActivity, on, video) }

    @JavascriptInterface fun takeAnswer(): String {
      val id = answer ?: ""
      answer = null
      return id
    }

    @JavascriptInterface fun takeChat(): String {
      val chat = openChat ?: ""
      openChat = null
      return chat
    }

    /** The answer arrives in `window.__gsFolder`. */
    @JavascriptInterface fun pickFolder() = runOnUiThread {
      try { folderPicker.launch(null) } catch (e: ActivityNotFoundException) { folderPicked("") }
    }

    @JavascriptInterface fun setDarkBars(dark: Boolean) = runOnUiThread {
      WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = !dark
        isAppearanceLightNavigationBars = !dark
      }
    }

    @JavascriptInterface fun status(): String {
      val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
      return JSONObject()
        .put("localNetwork", Build.VERSION.SDK_INT < 37 || has(LOCAL_NETWORK))
        .put("notifications", androidx.core.app.NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled())
        .put("battery", pm.isIgnoringBatteryOptimizations(packageName))
        .put("storage", if (Build.VERSION.SDK_INT >= 30) android.os.Environment.isExternalStorageManager() else has(Manifest.permission.READ_EXTERNAL_STORAGE))
        .toString()
    }

    /** Asks for the permission, or opens the app's settings once Android no longer shows the prompt. */
    @JavascriptInterface fun requestLocalNetwork() = ask(LOCAL_NETWORK, "asked_lan") { openAppSettings() }

    @JavascriptInterface fun requestNotifications() {
      val settings = {
        openFirst(Intent("android.settings.APP_NOTIFICATION_SETTINGS").putExtra("android.provider.extra.APP_PACKAGE", packageName),
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
      }
      if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) ask(Manifest.permission.POST_NOTIFICATIONS, "asked_notify", settings)
      else runOnUiThread { settings() }
    }

    private fun ask(permission: String, key: String, otherwise: () -> Unit) = runOnUiThread {
      val prefs = getSharedPreferences("permissions", Context.MODE_PRIVATE)
      if (shouldShowRequestPermissionRationale(permission) || !prefs.getBoolean(key, false)) {
        prefs.edit().putBoolean(key, true).apply()
        requestPermissions(arrayOf(permission), 2)
      } else otherwise()
    }

    /** Doze cuts the network while the phone lies still, unless the user exempts the app. */
    @JavascriptInterface fun requestBattery() = runOnUiThread {
      openFirst(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
        Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    @JavascriptInterface fun canInstallPackages(): Boolean =
      Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()

    @JavascriptInterface fun openInstallSettings() {
      if (Build.VERSION.SDK_INT >= 26) startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
    }

    @JavascriptInterface fun cancelUpdate() { updateCancelled = true }

    /** Downloads the release APK into cache/updates and opens the system installer. */
    @JavascriptInterface fun downloadUpdate(url: String) {
      if (!url.startsWith(RELEASES)) return emitUpdate(JSONObject().put("type", "error").put("message", "unexpected URL"))
      updateCancelled = false
      Thread {
        val file = File(updateDir, "update.apk")
        var error: Exception? = null
        // Mobile connections drop: up to three attempts before reporting the error.
        for (attempt in 1..3) {
          if (updateCancelled) break
          try {
            download(url, file)
            error = null
            break
          } catch (e: Exception) {
            error = e
            if (!updateCancelled && attempt < 3) Thread.sleep(2000L * attempt)
          }
        }
        if (error != null || updateCancelled) {
          updateDir.deleteRecursively()
          if (!updateCancelled) emitUpdate(JSONObject().put("type", "error").put("message", error.toString()))
          return@Thread
        }
        val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
        runOnUiThread {
          updateHandedOff = true
          try {
            startActivity(Intent(Intent.ACTION_VIEW).apply {
              setDataAndType(uri, "application/vnd.android.package-archive")
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            emitUpdate(JSONObject().put("type", "handoff"))
          } catch (e: Exception) {
            updateHandedOff = false
            emitUpdate(JSONObject().put("type", "error").put("message", e.toString()))
          }
        }
      }.start()
    }
  }

  /** Downloads `url` into `file`, following GitHub's redirect to its CDN; checks status and length. */
  private fun download(url: String, file: File) {
    updateDir.deleteRecursively(); updateDir.mkdirs()
    var conn = URL(url).openConnection() as HttpURLConnection
    var hops = 0
    while (true) {
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 20_000; conn.readTimeout = 30_000
      conn.setRequestProperty("User-Agent", "Giga-Share-Updater")
      val code = conn.responseCode
      if (code in 300..399 && hops++ < 5) {
        val next = conn.getHeaderField("Location") ?: throw java.io.IOException("Redirect without location")
        conn.disconnect()
        conn = URL(URL(url), next).openConnection() as HttpURLConnection
        if (conn.url.protocol != "https") throw java.io.IOException("Insecure redirect")
        continue
      }
      if (code != 200) throw java.io.IOException("HTTP $code")
      break
    }
    try {
      val total = conn.contentLengthLong
      var done = 0L
      conn.inputStream.use { input -> file.outputStream().use { out ->
        val buf = ByteArray(64 * 1024); var last = -1
        while (true) {
          if (updateCancelled) throw InterruptedException("cancelled")
          val n = input.read(buf); if (n < 0) break
          out.write(buf, 0, n); done += n
          if (total > 0) { val p = (done * 100 / total).toInt(); if (p != last) { last = p; emitUpdate(JSONObject().put("type", "progress").put("percent", p)) } }
        }
      } }
      if (total > 0 && done != total) throw java.io.IOException("Incomplete download ($done of $total bytes)")
    } finally { conn.disconnect() }
  }

  override fun onDestroy() {
    multicastLock?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }

  /** Copies shared content:// files into the cache and appends their paths to
   *  cache/shared/inbox.txt, which the Rust side picks up. */
  private fun handleShare(intent: Intent?) {
    if (intent == null) return
    val uris = mutableListOf<Uri>()
    when (intent.action) {
      Intent.ACTION_SEND -> {
        @Suppress("DEPRECATION")
        (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris += it }
        if (uris.isEmpty()) intent.getStringExtra(Intent.EXTRA_TEXT)?.let { text ->
          val dir = File(cacheDir, "shared/${System.currentTimeMillis()}").apply { mkdirs() }
          val f = File(dir, "Shared text.txt").apply { writeText(text) }
          appendInbox(listOf(f.absolutePath))
          intent.action = null
          return
        }
      }
      Intent.ACTION_SEND_MULTIPLE -> {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { uris += it }
      }
      else -> return
    }
    if (uris.isEmpty()) return
    Thread {
      val dir = File(cacheDir, "shared/${System.currentTimeMillis()}").apply { mkdirs() }
      val paths = uris.mapNotNull { uri ->
        try {
          val name = displayName(uri) ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file"
          val out = File(dir, name.replace('/', '_'))
          contentResolver.openInputStream(uri)?.use { input -> out.outputStream().use { input.copyTo(it) } }
          out.absolutePath
        } catch (e: Exception) {
          null
        }
      }
      appendInbox(paths)
    }.start()
    intent.action = null
  }

  private fun displayName(uri: Uri): String? =
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
      if (c.moveToFirst()) c.getString(0) else null
    }

  @Synchronized
  private fun appendInbox(paths: List<String>) {
    if (paths.isEmpty()) return
    val dir = File(cacheDir, "shared").apply { mkdirs() }
    File(dir, "inbox.txt").appendText(paths.joinToString("\n", postfix = "\n"))
    // Before the app is up it looks into the inbox by itself.
    try { if (GigaNotify.alive) GigaNotify.nativeShared() } catch (e: UnsatisfiedLinkError) { }
  }
}
