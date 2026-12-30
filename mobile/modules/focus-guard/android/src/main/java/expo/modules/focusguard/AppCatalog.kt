package expo.modules.focusguard

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.provider.AlarmClock
import android.provider.Settings
import android.telecom.TelecomManager
import android.util.Base64
import android.util.LruCache
import java.io.ByteArrayOutputStream
import java.util.Locale

internal object AppCatalog {
  private const val ICON_SIZE_PX = 48
  private const val ICON_CACHE_MAX_ENTRIES = 60

  // In-memory LRU icon cache ONLY — never written to disk.
  private val iconCache = LruCache<String, String>(ICON_CACHE_MAX_ENTRIES)

  private val KNOWN_ESSENTIAL_PREFIXES: Set<String> = setOf(
    "com.android.dialer",
    "com.google.android.dialer",
    "com.samsung.android.dialer",
    "com.samsung.android.incallui",
    "com.android.phone",
    "com.android.server.telecom",
    "com.android.emergency",
    "com.google.android.apps.safetyhub",
    "com.android.mms",
    "com.google.android.apps.messaging",
    "com.samsung.android.messaging",
    "com.android.settings",
    "com.android.deskclock",
    "com.google.android.deskclock",
    "com.sec.android.app.clockpackage",
    "com.android.systemui",
    "com.android.contacts",
    "com.google.android.contacts",
    "com.samsung.android.app.contacts",
    "com.google.android.apps.nbu.paisa.user", // Google Pay (UPI)
    "com.phonepe.app",                        // PhonePe (UPI)
    "net.one97.paytm",                        // Paytm (UPI)
    "in.org.npci.upiapp",                     // BHIM (UPI)
    "com.dreamplug.androidapp",               // CRED (UPI/banking)
    "com.android.calculator2",
    "com.google.android.calculator"
  )

  private val ESSENTIAL_KEYWORDS: List<String> = listOf(
    "dialer",
    "telecom",
    "incallui",
    "emergency",
    "safetyhub",
    "messaging",
    "deskclock",
    "clockpackage",
    "launcher",
    "systemui"
  )

  fun listInstalledApps(context: Context): List<Map<String, Any>> {
    val pm = context.packageManager
    val selfPackage = context.packageName
    val essentialPackages = collectSystemEssentialPackages(context, pm)

    val launchIntent = Intent(Intent.ACTION_MAIN).apply {
      addCategory(Intent.CATEGORY_LAUNCHER)
    }

    val resolved: List<ResolveInfo> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      pm.queryIntentActivities(launchIntent, PackageManager.ResolveInfoFlags.of(0L))
    } else {
      @Suppress("DEPRECATION")
      pm.queryIntentActivities(launchIntent, 0)
    }

    val seen = mutableSetOf<String>()
    val result = mutableListOf<Map<String, Any>>()

    for (info in resolved) {
      val activityInfo = info.activityInfo ?: continue
      val pkg = activityInfo.packageName ?: continue
      if (pkg == selfPackage || pkg == "android" || pkg == "com.android.systemui") continue
      if (!seen.add(pkg)) continue

      val label = try {
        info.loadLabel(pm).toString().trim().ifEmpty { pkg }
      } catch (_: Throwable) {
        pkg
      }

      val isEssential = isEssentialPackage(pkg, label, essentialPackages)
      result.add(
        mapOf(
          "packageName" to pkg,
          "label" to label,
          "isSystemRecommendedAllowed" to isEssential,
          "category" to if (isEssential) "essential" else "app"
        )
      )
    }

    return result.sortedWith(
      compareBy<Map<String, Any>>(
        { (it["category"] as? String) != "app" }, // regular apps first or essentials clearly sorted
        { (it["label"] as? String ?: "").lowercase(Locale.US) }
      )
    )
  }

  fun getAppIcon(context: Context, packageName: String): String? {
    val pkg = packageName.trim()
    if (pkg.isEmpty()) return null

    synchronized(iconCache) {
      iconCache.get(pkg)?.let { return it }
    }

    return try {
      val pm = context.packageManager
      val drawable = pm.getApplicationIcon(pkg)
      val bitmap = drawableToBitmap48(drawable)
      val output = ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.PNG, 90, output)
      if (!bitmap.isRecycled) {
        bitmap.recycle()
      }
      val base64 = Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
      val dataUri = "data:image/png;base64,$base64"
      synchronized(iconCache) {
        iconCache.put(pkg, dataUri)
      }
      dataUri
    } catch (_: Throwable) {
      null
    }
  }

  fun getAppLabel(context: Context, packageName: String): String {
    if (packageName.isBlank()) return "App"
    return try {
      val pm = context.packageManager
      val appInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.getApplicationInfo(packageName, PackageManager.ApplicationInfoFlags.of(0L))
      } else {
        @Suppress("DEPRECATION")
        pm.getApplicationInfo(packageName, 0)
      }
      pm.getApplicationLabel(appInfo).toString().trim().ifEmpty { packageName }
    } catch (_: Throwable) {
      packageName
    }
  }

  private fun drawableToBitmap48(drawable: Drawable): Bitmap {
    if (drawable is BitmapDrawable && drawable.bitmap != null) {
      val src = drawable.bitmap
      if (src.width == ICON_SIZE_PX && src.height == ICON_SIZE_PX) {
        return src.copy(Bitmap.Config.ARGB_8888, false)
      }
      return Bitmap.createScaledBitmap(src, ICON_SIZE_PX, ICON_SIZE_PX, true)
    }
    val bitmap = Bitmap.createBitmap(ICON_SIZE_PX, ICON_SIZE_PX, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    drawable.setBounds(0, 0, canvas.width, canvas.height)
    drawable.draw(canvas)
    return bitmap
  }

  private fun collectSystemEssentialPackages(context: Context, pm: PackageManager): Set<String> {
    val set = mutableSetOf<String>()
    set.addAll(KNOWN_ESSENTIAL_PREFIXES)

    // Default dialer
    try {
      val telecom = context.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
      telecom?.defaultDialerPackage?.let { set.add(it) }
    } catch (_: Throwable) {
    }

    // Default SMS app
    try {
      val smsIntent = Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:"))
      resolveDefaultPackage(pm, smsIntent)?.let { set.add(it) }
    } catch (_: Throwable) {
    }

    // Default home launcher
    try {
      val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
      resolveDefaultPackage(pm, homeIntent)?.let { set.add(it) }
    } catch (_: Throwable) {
    }

    // Default settings app
    try {
      resolveDefaultPackage(pm, Intent(Settings.ACTION_SETTINGS))?.let { set.add(it) }
    } catch (_: Throwable) {
    }

    // Default clock/alarm app
    try {
      resolveDefaultPackage(pm, Intent(AlarmClock.ACTION_SHOW_ALARMS))?.let { set.add(it) }
    } catch (_: Throwable) {
    }

    return set
  }

  private fun resolveDefaultPackage(pm: PackageManager, intent: Intent): String? {
    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      pm.resolveActivity(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
    } else {
      @Suppress("DEPRECATION")
      pm.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }
    return info?.activityInfo?.packageName
  }

  private fun isEssentialPackage(
    packageName: String,
    label: String,
    essentialPackages: Set<String>
  ): Boolean {
    if (packageName in essentialPackages) return true
    val lowerPkg = packageName.lowercase(Locale.US)
    if (ESSENTIAL_KEYWORDS.any { lowerPkg.contains(it) }) return true
    if (lowerPkg.contains(".upi") || lowerPkg.endsWith("upi")) return true
    val lowerLabel = label.lowercase(Locale.US)
    return lowerLabel == "phone" ||
      lowerLabel == "settings" ||
      lowerLabel == "messages" ||
      lowerLabel == "clock" ||
      lowerLabel == "emergency" ||
      lowerLabel == "contacts"
  }
}
