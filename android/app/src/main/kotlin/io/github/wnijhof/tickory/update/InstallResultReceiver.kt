package io.github.wnijhof.tickory.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

/**
 * De uitkomst van het bijwerken (zie AppUpdater). Alleen voor de app zelf (exported="false"): Android stuurt hem via de
 * PendingIntent die de app bij het installeren meegaf.
 *
 * - Gelukt: dan draait hier al bijna de nieuwe versie (Android stopt deze); MY_PACKAGE_REPLACED zet alles weer klaar.
 * - Android wil een tik: één melding "Tickory bijwerken"; tikken opent het scherm van Android om te installeren. Vroeg je er zelf
 *   om ("Nu bijwerken") met de app in beeld, dan meteen dat scherm.
 * - Mislukt: alleen een regel in het log; AppUpdater probeert het later opnieuw (steeds minder vaak).
 */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AppUpdater.ACTION_RESULT) return
        val version = intent.getStringExtra(AppUpdater.EXTRA_VERSION) ?: return
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
                } ?: return
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                val shown = AppUpdater.requestedNow(context, version) && try {
                    context.startActivity(confirm)
                    true
                } catch (e: RuntimeException) { // de app staat niet (meer) in beeld: Android laat geen scherm openen
                    false
                }
                if (!shown) AppUpdater.askToInstall(context, version, confirm)
            }
            PackageInstaller.STATUS_SUCCESS -> AppUpdater.updated(context)
            else -> Log.w("TickoryUpdate", "bijwerken naar $version mislukt ($status): ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
        }
    }
}
