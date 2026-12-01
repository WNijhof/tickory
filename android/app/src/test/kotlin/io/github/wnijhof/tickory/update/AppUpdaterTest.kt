package io.github.wnijhof.tickory.update

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import androidx.test.core.app.ApplicationProvider
import io.github.wnijhof.tickory.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Het stille bijwerken (AppUpdater): wat het manifest belooft, de uitkomst van Android, en dat een debug-build zich niet bijwerkt. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "nl")
class AppUpdaterTest {
    private val app: Application = ApplicationProvider.getApplicationContext()
    private val notifications get() = shadowOf(app.getSystemService(NotificationManager::class.java))

    @Before
    fun setUp() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test
    fun `het manifest vraagt de rechten om zichzelf bij te werken, en de ontvanger is alleen voor de app zelf`() {
        @Suppress("DEPRECATION")
        val info = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS or PackageManager.GET_RECEIVERS)
        val asked = info.requestedPermissions!!.toSet()
        assertTrue(Manifest.permission.REQUEST_INSTALL_PACKAGES in asked)
        assertTrue("android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" in asked)
        val receiver = info.receivers!!.single { it.name == InstallResultReceiver::class.java.name }
        assertFalse(receiver.exported)
    }

    @Test
    fun `Android wil een tik - een melding die het installatiescherm van Android opent`() {
        val confirm = Intent("android.content.pm.action.CONFIRM_INSTALL").setPackage("com.android.packageinstaller")
        val result = Intent(app, InstallResultReceiver::class.java).setAction(AppUpdater.ACTION_RESULT)
            .putExtra(AppUpdater.EXTRA_VERSION, "0.13.4")
            .putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_PENDING_USER_ACTION)
            .putExtra(Intent.EXTRA_INTENT, confirm)
        InstallResultReceiver().onReceive(app, result)
        val shown = notifications.allNotifications.single()
        assertEquals("Tickory bijwerken naar 0.13.4", shown.extras.getString("android.title"))
        assertEquals(AppUpdater.CHANNEL_ID, shown.channelId)
        val opened = shadowOf(shown.contentIntent).savedIntent
        assertEquals("android.content.pm.action.CONFIRM_INSTALL", opened.action)
        assertTrue(opened.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)

        // gelukt: de melding weg
        InstallResultReceiver().onReceive(app, Intent(result).putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_SUCCESS))
        assertTrue(notifications.allNotifications.isEmpty())
    }

    @Test
    fun `mislukt of een vreemde intentie - geen melding`() {
        val failed = Intent(app, InstallResultReceiver::class.java).setAction(AppUpdater.ACTION_RESULT)
            .putExtra(AppUpdater.EXTRA_VERSION, "0.13.4")
            .putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE_CONFLICT)
        InstallResultReceiver().onReceive(app, failed)
        InstallResultReceiver().onReceive(app, Intent("iets.anders").putExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_PENDING_USER_ACTION))
        assertTrue(notifications.allNotifications.isEmpty())
    }

    @Test
    fun `een debug-build werkt zichzelf niet bij`() {
        assertTrue(BuildConfig.DEBUG)
        assertTrue("standaard aan", BuildConfig.SELF_UPDATE)
        assertFalse(AppUpdater.enabled)
        AppUpdater.maybeUpdate(app) // doet niets en gooit niet
        assertTrue(app.packageManager.packageInstaller.mySessions.isEmpty())
    }
}
