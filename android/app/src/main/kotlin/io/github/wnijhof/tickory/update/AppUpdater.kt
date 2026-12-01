package io.github.wnijhof.tickory.update

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import io.github.wnijhof.tickory.BuildConfig
import io.github.wnijhof.tickory.R
import io.github.wnijhof.tickory.core.ApiClient
import io.github.wnijhof.tickory.core.AppUpdate
import io.github.wnijhof.tickory.core.DownloadResult
import io.github.wnijhof.tickory.reminders.AppClock
import io.github.wnijhof.tickory.store.Prefs
import io.github.wnijhof.tickory.store.TokenVault
import io.github.wnijhof.tickory.sync.Session
import java.io.File
import java.security.MessageDigest

/**
 * De app werkt zichzelf stil bij naar de versie van de server, zodat niemand op een oudere (niet goed werkende) app blijft hangen.
 *
 * Na de verversing op de achtergrond (SyncWorker) vraagt de app hooguit eens per half uur welke versie de server heeft. Is die nieuwer,
 * dan haalt hij de APK van die versie bij de eigen server (GET /api/v1/app/android: de server haalt hem bij de GitHub-release, de
 * telefoon praat zelf niet met GitHub), kijkt of het echt Tickory is in precies die versie en met dezelfde handtekening, en installeert
 * hem met de PackageInstaller van Android. Alleen als de app niet in beeld is: Android stopt de app tijdens het bijwerken.
 *
 * Stil (zonder vraag) kan dat vanaf Android 12, met UPDATE_PACKAGES_WITHOUT_USER_ACTION en een app die zichzelf bijwerkt. Op een
 * oudere Android, of als Android toch iets wil vragen (de eerste keer "Apps van deze bron toestaan"), komt er één melding: tik erop om
 * bij te werken. Gaat het niet (een build van F-Droid of een zelfgebouwde app heeft een andere handtekening), dan blijft het bij de
 * melding in de app zelf (Instellingen, een nieuwere app), zoals voorheen.
 */
object AppUpdater {
    private const val TAG = "TickoryUpdate"
    const val CHANNEL_ID = "updates"
    private const val NOTIFICATION_ID = 3000
    const val ACTION_RESULT = "io.github.wnijhof.tickory.action.INSTALL_RESULT"
    const val EXTRA_VERSION = "io.github.wnijhof.tickory.extra.UPDATE_VERSION"
    const val DOWNLOAD_PATH = "/api/v1/app/android"

    /** Kan deze build zichzelf bijwerken? Niet bij het ontwikkelen (debug) en niet als het bij het bouwen is uitgezet (F-Droid). */
    val enabled: Boolean get() = BuildConfig.SELF_UPDATE && !BuildConfig.DEBUG

    /** Na de verversing op de achtergrond: kijken en zo nodig bijwerken. Gooit nooit; een fout is hooguit een regel in het log. */
    fun maybeUpdate(context: Context) {
        try {
            run(context.applicationContext)
        } catch (e: Exception) {
            Log.w(TAG, "bijwerken mislukt: ${e.javaClass.simpleName}")
        }
    }

    private fun run(app: Context) {
        if (!enabled || !Session.isActive(app)) return
        val prefs = Prefs(app)
        if (prefs.cleartextToInternet) return
        val origin = prefs.serverOrigin ?: return
        val store = UpdateStore(app)
        var state = store.state
        val now = AppClock.now()
        cleanup(app)
        if (!AppUpdate.shouldCheck(state, now)) return
        state = state.copy(checkedAt = now)
        store.state = state
        val token = TokenVault.load(app) ?: return
        val client = ApiClient(origin, 10_000, 60_000, Session.userAgent)
        val target = AppUpdate.target(client.serverVersion(token), BuildConfig.VERSION_NAME) ?: return
        if (!AppUpdate.mayAttempt(state, target, now)) return
        if (inUse(app)) {
            store.state = state.copy(checkedAt = 0) // de volgende verversing opnieuw proberen, niet pas over een half uur
            return
        }
        val file = File(File(app.cacheDir, "update"), "tickory-$target.apk")
        when (client.downloadTo(token, DOWNLOAD_PATH, file, AppUpdate.MAX_APK_BYTES)) {
            is DownloadResult.Ok -> Unit
            else -> { // de server geeft hem (nog) niet: UPDATE_CHECK=0, nog niet bij de release, geen verbinding
                store.state = AppUpdate.failed(state, target, now)
                return
            }
        }
        try {
            when (check(app, file, target)) {
                Check.OK -> Unit
                Check.OTHER_SIGNER -> {
                    Log.i(TAG, "de app van de server heeft een andere handtekening: niet bijwerken naar $target")
                    store.state = state.copy(skipVersion = target)
                    return
                }
                Check.WRONG -> {
                    store.state = AppUpdate.failed(state, target, now)
                    return
                }
            }
            if (inUse(app)) { // intussen geopend
                store.state = state.copy(checkedAt = 0)
                return
            }
            // telt als poging: lukt het, dan draait straks de nieuwe versie; wacht Android op een tik, dan niet elk kwartier opnieuw
            store.state = AppUpdate.failed(state, target, now)
            install(app, file, target)
        } finally {
            file.delete()
        }
    }

    /** Staat er een scherm van de app in beeld (de app zelf, Taak toevoegen, een venster van een widget)? Dan niet bijwerken. */
    private fun inUse(app: Context): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
    }

    private enum class Check { OK, OTHER_SIGNER, WRONG }

    /** Is het bestand Tickory, precies in de versie van de server, en met dezelfde handtekening als deze app? */
    private fun check(app: Context, file: File, target: String): Check {
        val pm = app.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
        val archive: PackageInfo
        val installed: PackageInfo
        if (Build.VERSION.SDK_INT >= 33) {
            val of = PackageManager.PackageInfoFlags.of(flags.toLong())
            archive = pm.getPackageArchiveInfo(file.path, of) ?: return Check.WRONG
            installed = pm.getPackageInfo(app.packageName, of)
        } else {
            @Suppress("DEPRECATION")
            archive = pm.getPackageArchiveInfo(file.path, flags) ?: return Check.WRONG
            @Suppress("DEPRECATION")
            installed = pm.getPackageInfo(app.packageName, flags)
        }
        if (archive.packageName != app.packageName || archive.versionName != target) return Check.WRONG
        if (versionCode(archive) != AppUpdate.versionCode(target) || versionCode(archive) <= versionCode(installed)) return Check.WRONG
        val theirs = signers(archive)
        if (theirs.isEmpty()) return Check.WRONG
        return if (theirs == signers(installed)) Check.OK else Check.OTHER_SIGNER
    }

    private fun versionCode(info: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()

    /** De handtekeningen als SHA-256, om te vergelijken. */
    private fun signers(info: PackageInfo): Set<String> {
        val raw = if (Build.VERSION.SDK_INT >= 28) {
            info.signingInfo?.apkContentsSigners?.toList()
        } else {
            @Suppress("DEPRECATION") info.signatures?.toList()
        } ?: return emptySet()
        val digest = MessageDigest.getInstance("SHA-256")
        return raw.mapTo(HashSet()) { s -> digest.digest(s.toByteArray()).joinToString("") { "%02x".format(it) } }
    }

    /** Het bestand aan Android geven. De uitkomst komt bij [InstallResultReceiver]. */
    private fun install(app: Context, file: File, target: String) {
        val installer = app.packageManager.packageInstaller
        // een vorige poging die nog op een tik wachtte, eerst opruimen
        for (old in installer.mySessions) {
            try {
                installer.abandonSession(old.sessionId)
            } catch (e: SecurityException) {
                Log.w(TAG, "oude sessie opruimen mislukt")
            }
        }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(app.packageName)
            setSize(file.length())
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val sessionId = installer.createSession(params)
        try {
            installer.openSession(sessionId).use { session ->
                session.openWrite("tickory.apk", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val intent = Intent(app, InstallResultReceiver::class.java).setAction(ACTION_RESULT).putExtra(EXTRA_VERSION, target)
                // Android vult de uitkomst in de intentie in, dus veranderlijk (expliciet: alleen onze eigen ontvanger)
                val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val pending = PendingIntent.getBroadcast(app, sessionId, intent, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
                Log.i(TAG, "bijwerken naar $target")
                session.commit(pending.intentSender)
            }
        } catch (e: Exception) {
            installer.abandonSession(sessionId)
            throw e
        }
    }

    /** Achtergebleven bestanden van een vorige poging weg (die zijn na het overzetten naar Android niet meer nodig). */
    private fun cleanup(app: Context) {
        File(app.cacheDir, "update").listFiles()?.forEach { it.delete() }
    }

    /** Android wil een tik voordat het bijwerkt (Android 11 en ouder, of de eerste keer "Apps van deze bron toestaan"). */
    fun askToInstall(context: Context, version: String, confirm: Intent) {
        val app = context.applicationContext
        if (!NotificationManagerCompat.from(app).areNotificationsEnabled()) return
        val manager = app.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, app.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_DEFAULT)
        channel.description = app.getString(R.string.channel_updates_description)
        manager.createNotificationChannel(channel)
        val open = PendingIntent.getActivity(app, NOTIFICATION_ID, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(app, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setContentTitle(app.getString(R.string.update_ready_title, version))
            .setContentText(app.getString(R.string.update_ready_text))
            .setStyle(NotificationCompat.BigTextStyle().bigText(app.getString(R.string.update_ready_text)))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .build()
        try {
            NotificationManagerCompat.from(app).notify(NOTIFICATION_ID, notification)
        } catch (e: SecurityException) {
            Log.w(TAG, "melding tonen mislukt")
        }
    }

    /** De melding weghalen (bijgewerkt). */
    fun clearNotice(context: Context) {
        NotificationManagerCompat.from(context.applicationContext).cancel(NOTIFICATION_ID)
    }
}

/** Wat de app onthoudt over bijwerken (zie AppUpdate.State). Privé-opslag van de app, los van de rest. */
class UpdateStore(context: Context) {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences("tickory_update", Context.MODE_PRIVATE)

    var state: AppUpdate.State
        get() = AppUpdate.State(
            checkedAt = prefs.getLong("checked_at", 0),
            attemptVersion = prefs.getString("attempt_version", null),
            attemptAt = prefs.getLong("attempt_at", 0),
            attempts = prefs.getInt("attempts", 0),
            skipVersion = prefs.getString("skip_version", null),
        )
        set(value) = prefs.edit {
            putLong("checked_at", value.checkedAt)
            putString("attempt_version", value.attemptVersion)
            putLong("attempt_at", value.attemptAt)
            putInt("attempts", value.attempts)
            putString("skip_version", value.skipVersion)
        }
}
