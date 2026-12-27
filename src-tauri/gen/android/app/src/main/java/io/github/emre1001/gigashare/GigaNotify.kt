package io.github.emre1001.gigashare

import android.app.DownloadManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaScannerConnection
import android.media.RingtoneManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.webkit.MimeTypeMap
import androidx.annotation.Keep
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/** Notifications driven from Rust (`src-tauri/src/android.rs`): requests with Accept / Decline, messages with
 *  inline reply, transfer progress, results, and the background service.
 *  Also reads folders picked with the system's folder picker (`listTree`, `openFd`).
 *  Only Rust calls these, by name: proguard-rules.pro keeps this class, otherwise release builds drop it. */
@Keep
object GigaNotify {
  private const val CH_REQUESTS = "requests"
  private const val CH_MESSAGES = "messages"
  private const val CH_TRANSFERS = "transfers"
  private const val CH_RESULTS = "results"
  private const val CH_CALLS = "calls"
  const val CH_BACKGROUND = "background"
  const val SERVICE_NOTIFICATION = 1
  private const val PAUSED_NOTIFICATION = 2
  const val KEY_REPLY = "reply"

  @JvmStatic external fun nativeRespond(id: String, accept: Boolean)
  @JvmStatic external fun nativeCancel(id: String)
  @JvmStatic external fun nativeEnsureWindow()
  @JvmStatic external fun nativeReply(peer: String, text: String)
  @JvmStatic external fun nativeMarkRead(peer: String)
  @JvmStatic external fun nativeStopBackground()
  @JvmStatic external fun nativeRescan()
  /** Files arrived through "Share": Rust picks them up, nothing has to poll for them. */
  @JvmStatic external fun nativeShared()
  /** A slower search while the screen is off saves battery. */
  @JvmStatic external fun nativeScreen(on: Boolean)

  /** Set while a call runs, so that the service is allowed to use microphone and camera. */
  @Volatile var inCall = false
    private set
  @Volatile var callVideo = false
    private set

  fun isTv(ctx: Context): Boolean {
    val ui = ctx.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
    return ui.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
      ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
  }

  /** For Rust, which calls static methods with a string. */
  @Keep
  @JvmStatic
  fun tv(context: Context, unused: String): Boolean = isTv(context)

  /** Starts or ends the microphone / camera part of the foreground service. */
  fun call(ctx: Context, on: Boolean, video: Boolean) {
    inCall = on
    callVideo = video
    val p = prefs(ctx)
    val i = Intent(ctx, GigaService::class.java)
      .putExtra("title", p.getString("svcTitle", "Giga-Share")).putExtra("text", p.getString("svcText", ""))
      .putExtra("stop", p.getString("svcStop", ""))
    try {
      if (on || p.getBoolean("on", false)) ContextCompat.startForegroundService(ctx, i) else ctx.stopService(i)
    } catch (e: Exception) {
      // Not allowed from the background: the call still works while the app is on screen.
    }
  }

  /** The Rust side runs in this process. False when the system restarted us without the app. */
  @Volatile var alive = false
    private set
  /** The app is on screen: it shows requests and messages itself. */
  @Volatile var inFront = false

  // Transfers keep the CPU and Wi-Fi awake while the screen is off.
  private val running = mutableSetOf<String>()
  private var wake: PowerManager.WakeLock? = null
  private var wifi: WifiManager.WifiLock? = null

  private class Line(val text: String, val at: Long, val mine: Boolean)
  /** Unread lines per chat, for the conversation shown in the notification. */
  private val chats = mutableMapOf<String, MutableList<Line>>()
  /** Last message command per chat, to show it again with our reply added. */
  private val chatInfo = mutableMapOf<String, JSONObject>()

  fun notifId(id: String) = id.hashCode() or 0x10000

  private fun prefs(ctx: Context) = ctx.getSharedPreferences("background", Context.MODE_PRIVATE)

  @Keep
  @JvmStatic
  fun post(context: Context, json: String) {
    alive = true
    val ctx = context.applicationContext
    val o = JSONObject(json)
    channels(ctx)
    val id = o.optString("id")
    val nid = notifId(id)
    when (o.getString("kind")) {
      "service" -> {
        val on = o.getBoolean("on")
        prefs(ctx).edit().putBoolean("on", on)
          .putString("title", o.optString("pausedTitle")).putString("text", o.optString("pausedText"))
          .putString("svcTitle", o.optString("title")).putString("svcText", o.optString("text"))
          .putString("svcStop", o.optString("stop")).apply()
        NotificationManagerCompat.from(ctx).cancel(PAUSED_NOTIFICATION)
        val i = Intent(ctx, GigaService::class.java)
          .putExtra("title", o.optString("title")).putExtra("text", o.optString("text")).putExtra("stop", o.optString("stop"))
        if (on || inCall) ContextCompat.startForegroundService(ctx, i) else ctx.stopService(i)
      }
      "request" -> show(ctx, nid, builder(ctx, CH_REQUESTS, o)
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setCategory(NotificationCompat.CATEGORY_SOCIAL)
        .setSilent(inFront)
        .setOngoing(true)
        .setTimeoutAfter(120_000)
        .addAction(0, o.optString("decline"), action(ctx, "decline", id))
        .addAction(0, o.optString("accept"), action(ctx, "accept", id)))
      "call" -> show(ctx, nid, builder(ctx, CH_CALLS, o)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setSilent(inFront)
        .setOngoing(true)
        .setTimeoutAfter(45_000)
        .setContentIntent(answerCall(ctx, id, false))
        .addAction(0, o.optString("decline"), action(ctx, "decline", id))
        .addAction(0, o.optString("accept"), answerCall(ctx, id, true)))
      "message" -> if (!inFront) synchronized(chats) {
        val peer = o.getString("peer")
        chatInfo[peer] = o
        chats.getOrPut(peer) { mutableListOf() }.add(Line(o.optString("text"), System.currentTimeMillis(), false))
        showChat(ctx, peer, true)
      }
      "progress" -> {
        val p = o.optInt("percent", -1)
        hold(ctx, id, true)
        show(ctx, nid, builder(ctx, CH_TRANSFERS, o)
          .setOngoing(true)
          .setOnlyAlertOnce(true)
          .setSilent(true)
          .setCategory(NotificationCompat.CATEGORY_PROGRESS)
          .setProgress(100, maxOf(p, 0), p < 0)
          .setSubText(if (p >= 0) "$p %" else null)
          .addAction(0, o.optString("cancel"), action(ctx, "cancel", id)))
      }
      "done" -> {
        hold(ctx, id, false)
        val b = builder(ctx, CH_RESULTS, o).setAutoCancel(true).setSilent(inFront).setGroup("results")
        val path = if (o.isNull("path")) null else o.optString("path")
        if (!path.isNullOrEmpty()) {
          scan(ctx, File(path))
          val open = PendingIntent.getActivity(ctx, nid, openIntent(ctx, File(path)), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
          b.setContentIntent(open).addAction(0, o.optString("open"), open)
        }
        show(ctx, nid, b)
      }
      "open" -> ctx.startActivity(openIntent(ctx, File(o.getString("path"))))
      "clear" -> {
        hold(ctx, id, false)
        if (id.startsWith("chat:")) synchronized(chats) { chats.remove(id.removePrefix("chat:")) }
        NotificationManagerCompat.from(ctx).cancel(nid)
      }
    }
  }

  /** Everything below a picked folder as JSON: `{uri, name, size, mtime}` per file (size -1: unknown) and
   *  `{name, dir}` per empty folder. Anything that is not a JSON list is an error message. */
  @Keep
  @JvmStatic
  fun listTree(context: Context, tree: String): String = try {
    val root = Uri.parse(tree.substringBefore('#'))
    val out = JSONArray()
    val open = ArrayDeque<Pair<String, String>>()
    open.addLast(DocumentsContract.getTreeDocumentId(root) to "")
    val cols = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
      Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_FLAGS)
    while (open.isNotEmpty()) {
      val (id, path) = open.removeLast()
      var any = false
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(root, id)
      val cursor = context.contentResolver.query(children, cols, null, null, null)
        ?: throw java.io.IOException(path.ifEmpty { "no access" })
      cursor.use { c ->
        while (c.moveToNext()) {
          val child = c.getString(0)
          val name = path + (c.getString(1) ?: child).replace('/', '_')
          if (c.getString(2) == Document.MIME_TYPE_DIR) {
            open.addLast(child to "$name/")
          } else {
            // Virtual documents (Google Docs) have no content of their own that could be sent.
            if (c.getInt(5) and Document.FLAG_VIRTUAL_DOCUMENT != 0) continue
            out.put(JSONObject().put("uri", DocumentsContract.buildDocumentUriUsingTree(root, child).toString())
              .put("name", name).put("size", if (c.isNull(3)) -1L else c.getLong(3)).put("mtime", c.getLong(4)))
          }
          any = true
        }
      }
      if (!any) out.put(JSONObject().put("name", path.removeSuffix("/")).put("dir", true))
    }
    out.toString()
  } catch (e: Exception) {
    e.message ?: e.toString()
  }

  /** A file descriptor that belongs to the caller, or -1. */
  @Keep
  @JvmStatic
  fun openFd(context: Context, uri: String): Int = try {
    context.contentResolver.openFileDescriptor(Uri.parse(uri), "r")?.detachFd() ?: -1
  } catch (e: Exception) {
    -1
  }

  private fun showChat(ctx: Context, peer: String, alert: Boolean) {
    val o = chatInfo[peer] ?: return
    val lines = chats[peer] ?: return
    val them = Person.Builder().setName(o.optString("title")).setKey(peer).build()
    val style = NotificationCompat.MessagingStyle(Person.Builder().setName(o.optString("you").ifEmpty { "…" }).build())
    lines.takeLast(8).forEach { style.addMessage(it.text, it.at, if (it.mine) null else them) }
    val nid = notifId("chat:$peer")
    val input = RemoteInput.Builder(KEY_REPLY).setLabel(o.optString("reply")).build()
    // The system writes the typed text into this intent, so it has to be mutable.
    val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
    val replyIntent = Intent(ctx, GigaActionReceiver::class.java).setAction("reply").putExtra("id", peer)
    val reply = NotificationCompat.Action.Builder(0, o.optString("reply"),
      PendingIntent.getBroadcast(ctx, nid, replyIntent, mutable or PendingIntent.FLAG_UPDATE_CURRENT))
      .addRemoteInput(input).setAllowGeneratedReplies(true)
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).setShowsUserInterface(false).build()
    val read = NotificationCompat.Action.Builder(0, o.optString("markRead"), action(ctx, "read", peer))
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).setShowsUserInterface(false).build()
    show(ctx, nid, builder(ctx, CH_MESSAGES, o)
      .setStyle(style)
      .setContentIntent(openApp(ctx, peer))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      // Content stays hidden on a locked screen when the user hides sensitive notifications.
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setSilent(!alert)
      .addAction(reply)
      .addAction(read))
  }

  /** Shows our own answer in the conversation; without this the reply field keeps spinning. */
  fun replied(ctx: Context, peer: String, text: String) = synchronized(chats) {
    chats.getOrPut(peer) { mutableListOf() }.add(Line(text, System.currentTimeMillis(), true))
    showChat(ctx, peer, false)
  }

  /** The process is back without the app behind it (system restart, reboot): receiving needs one tap. */
  fun showPaused(ctx: Context) {
    val p = prefs(ctx)
    if (!p.getBoolean("on", false)) return
    channels(ctx)
    val o = JSONObject().put("title", p.getString("title", "Giga-Share")).put("text", p.getString("text", ""))
    show(ctx, PAUSED_NOTIFICATION, builder(ctx, CH_RESULTS, o).setAutoCancel(true).setSilent(true))
  }

  /** Received files appear in the gallery and file pickers right away. */
  private fun scan(ctx: Context, f: File) {
    val files = if (f.isDirectory) f.walkTopDown().filter { it.isFile }.take(500).map { it.path }.toList() else listOf(f.path)
    if (files.isNotEmpty()) MediaScannerConnection.scanFile(ctx, files.toTypedArray(), null, null)
  }

  private fun openIntent(ctx: Context, f: File): Intent {
    if (f.isDirectory) return Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase()) ?: "*/*"
    return try {
      val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", f)
      val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      Intent.createChooser(view, f.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } catch (e: IllegalArgumentException) { // e.g. on an SD card, outside the provider's paths
      Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
  }

  private fun show(ctx: Context, nid: Int, b: NotificationCompat.Builder) {
    try {
      NotificationManagerCompat.from(ctx).notify(nid, b.build())
    } catch (e: SecurityException) {
      // POST_NOTIFICATIONS denied: the in-app UI still works.
    }
  }

  fun builder(ctx: Context, channel: String, o: JSONObject): NotificationCompat.Builder =
    NotificationCompat.Builder(ctx, channel)
      .setSmallIcon(R.drawable.ic_stat_giga)
      .setContentTitle(o.optString("title"))
      .setContentText(o.optString("text"))
      .setStyle(NotificationCompat.BigTextStyle().bigText(o.optString("text")))
      .setContentIntent(openApp(ctx))

  /** `chat`: P2P id of the conversation to show. */
  fun openApp(ctx: Context, chat: String? = null): PendingIntent {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (chat != null) launch.putExtra("chat", chat)
    return PendingIntent.getActivity(ctx, chat?.hashCode() ?: 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /** Answering needs the screen (microphone, camera), so it opens the app. */
  private fun answerCall(ctx: Context, id: String, accept: Boolean): PendingIntent {
    val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    if (accept) launch.putExtra("answer", id)
    return PendingIntent.getActivity(ctx, (id + accept).hashCode(), launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  fun action(ctx: Context, act: String, id: String): PendingIntent {
    val i = Intent(ctx, GigaActionReceiver::class.java).setAction(act).putExtra("id", id)
    return PendingIntent.getBroadcast(ctx, (act + id).hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  @Synchronized
  private fun hold(ctx: Context, id: String, on: Boolean) {
    if (on) running.add(id) else running.remove(id)
    if (running.isNotEmpty() && wake == null) {
      wake = (ctx.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "giga-share:transfer").apply { acquire(6 * 3600_000L) }
      // Not LOW_LATENCY: that one only counts while the screen is on.
      @Suppress("DEPRECATION")
      val mode = WifiManager.WIFI_MODE_FULL_HIGH_PERF
      wifi = (ctx.getSystemService(Context.WIFI_SERVICE) as WifiManager)
        .createWifiLock(mode, "giga-share:transfer").apply { acquire() }
    } else if (running.isEmpty()) {
      wake?.let { if (it.isHeld) it.release() }
      wifi?.let { if (it.isHeld) it.release() }
      wake = null; wifi = null
    }
  }

  private var channelsMade = false
  private fun channels(ctx: Context) {
    if (channelsMade || Build.VERSION.SDK_INT < 26) return
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val calls = NotificationChannel(CH_CALLS, ctx.getString(R.string.ch_calls), NotificationManager.IMPORTANCE_HIGH)
    calls.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
      AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
    calls.enableVibration(true)
    nm.createNotificationChannel(calls)
    nm.createNotificationChannel(NotificationChannel(CH_REQUESTS, ctx.getString(R.string.ch_requests), NotificationManager.IMPORTANCE_HIGH))
    nm.createNotificationChannel(NotificationChannel(CH_MESSAGES, ctx.getString(R.string.ch_messages), NotificationManager.IMPORTANCE_HIGH))
    nm.createNotificationChannel(NotificationChannel(CH_RESULTS, ctx.getString(R.string.ch_results), NotificationManager.IMPORTANCE_DEFAULT))
    nm.createNotificationChannel(NotificationChannel(CH_TRANSFERS, ctx.getString(R.string.ch_transfers), NotificationManager.IMPORTANCE_LOW))
    nm.createNotificationChannel(NotificationChannel(CH_BACKGROUND, ctx.getString(R.string.ch_background), NotificationManager.IMPORTANCE_MIN))
    channelsMade = true
  }
}

/** Buttons and the reply field on the notifications. */
class GigaActionReceiver : BroadcastReceiver() {
  override fun onReceive(c: Context, i: Intent) {
    val id = i.getStringExtra("id") ?: return
    if (!GigaNotify.alive) {
      // Process was restarted without the app: nothing is waiting for this answer any more.
      if (i.action != "stop") GigaNotify.showPaused(c)
      NotificationManagerCompat.from(c).cancel(GigaNotify.notifId(id))
      return
    }
    try {
      when (i.action) {
        "accept" -> GigaNotify.nativeRespond(id, true)
        "decline" -> GigaNotify.nativeRespond(id, false)
        "cancel" -> GigaNotify.nativeCancel(id)
        "stop" -> GigaNotify.nativeStopBackground()
        "read" -> GigaNotify.nativeMarkRead(id)
        "reply" -> {
          val text = RemoteInput.getResultsFromIntent(i)?.getCharSequence(GigaNotify.KEY_REPLY)?.toString()?.trim()
          if (!text.isNullOrEmpty()) {
            GigaNotify.replied(c.applicationContext, id, text)
            GigaNotify.nativeReply(id, text)
          }
          return
        }
      }
    } catch (e: UnsatisfiedLinkError) {
      return
    }
    if (i.action == "accept" || i.action == "decline") NotificationManagerCompat.from(c).cancel(GigaNotify.notifId(id))
  }
}

/** After a reboot or an update Android does not let us start the receiver without the app: offer it with one tap. */
class GigaBootReceiver : BroadcastReceiver() {
  override fun onReceive(c: Context, i: Intent) {
    if (i.action == Intent.ACTION_BOOT_COMPLETED || i.action == Intent.ACTION_MY_PACKAGE_REPLACED) GigaNotify.showPaused(c)
  }
}

/** Keeps the process (and with it the Rust receiver: LAN, discovery, P2P) alive in the background. */
class GigaService : Service() {
  private var multicast: WifiManager.MulticastLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  /** With the screen off the Wi-Fi chip may sleep: devices that know us still reach us directly. */
  private val screen = object : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
      val on = i.action == Intent.ACTION_SCREEN_ON
      multicast?.let { if (on) it.acquire() else if (it.isHeld) it.release() }
      try { if (GigaNotify.alive) GigaNotify.nativeScreen(on) } catch (e: UnsatisfiedLinkError) { }
    }
  }

  override fun onCreate() {
    super.onCreate()
    // Discovery broadcasts are dropped without it, also while the activity is gone.
    multicast = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
      .createMulticastLock("giga-share-service").apply { setReferenceCounted(false); acquire() }
    registerReceiver(screen, IntentFilter().apply { addAction(Intent.ACTION_SCREEN_ON); addAction(Intent.ACTION_SCREEN_OFF) })
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent == null || !GigaNotify.alive) {
      // Restarted by the system after it ended the process: there is no Rust runtime behind this service.
      GigaNotify.showPaused(this)
      stopSelf()
      return START_NOT_STICKY
    }
    val o = JSONObject().put("title", intent.getStringExtra("title")).put("text", intent.getStringExtra("text"))
    val n = GigaNotify.builder(this, GigaNotify.CH_BACKGROUND, o)
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
      .addAction(0, intent.getStringExtra("stop"), GigaNotify.action(this, "stop", "service"))
      .build()
    if (Build.VERSION.SDK_INT >= 29) {
      var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
      if (GigaNotify.inCall && Build.VERSION.SDK_INT >= 30) {
        type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        if (GigaNotify.callVideo) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
      }
      try {
        startForeground(GigaNotify.SERVICE_NOTIFICATION, n, type)
      } catch (e: SecurityException) { // microphone or camera not granted
        startForeground(GigaNotify.SERVICE_NOTIFICATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
      }
    } else startForeground(GigaNotify.SERVICE_NOTIFICATION, n)
    // Sticky, so a system kill brings us back far enough to tell the user (see above).
    return START_STICKY
  }

  override fun onDestroy() {
    unregisterReceiver(screen)
    multicast?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }
}
