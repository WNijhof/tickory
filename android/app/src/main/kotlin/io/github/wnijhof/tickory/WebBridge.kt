package io.github.wnijhof.tickory

import android.content.Context
import android.os.PowerManager
import android.webkit.JavascriptInterface
import io.github.wnijhof.tickory.core.Json
import io.github.wnijhof.tickory.geo.GeoEngine
import io.github.wnijhof.tickory.reminders.AlarmScheduler
import io.github.wnijhof.tickory.reminders.Background
import io.github.wnijhof.tickory.reminders.AlertAlarm
import io.github.wnijhof.tickory.reminders.Notifications
import io.github.wnijhof.tickory.store.Prefs
import io.github.wnijhof.tickory.sync.Session
import io.github.wnijhof.tickory.sync.SyncScheduler
import io.github.wnijhof.tickory.update.AppUpdater

/**
 * De brug tussen de web-app en Android: in de pagina bereikbaar als `window.TickoryAndroid`.
 *
 * Elke methode kijkt eerst of de pagina die nu geladen is bij de ingestelde server hoort. Zo niet, dan gebeurt er
 * niets. Alle parameters en uitkomsten zijn tekst. De methoden worden door de WebView op een eigen draad aangeroepen,
 * niet op de hoofddraad; wat een scherm nodig heeft, gaat via [MainActivity.runOnUiThread].
 */
class WebBridge(private val activity: MainActivity) {
    private val app: Context = activity.applicationContext

    /** Het sessietoken van de ingelogde gebruiker, of "" bij afmelden. */
    @JavascriptInterface
    fun setSession(token: String?) {
        if (!activity.isTrustedPage()) return
        Session.set(app, token ?: "")
    }

    /** Taken of herinneringen zijn gewijzigd: meteen verversen (en een halve minuut later nog eens, voor de zekerheid). */
    @JavascriptInterface
    fun remindersChanged() {
        if (!activity.isTrustedPage()) return
        if (Session.isActive(app)) SyncScheduler.refreshNow(app, followUp = true)
    }

    /** Wat in de widgets staat (taken, projecten, volgorde) is gewijzigd: de gegevens opnieuw ophalen en de widgets verversen. */
    @JavascriptInterface
    fun widgetsChanged() {
        if (!activity.isTrustedPage()) return
        if (Session.isActive(app)) SyncScheduler.refreshNow(app, followUp = true)
    }

    /** JSON: {"notifications":bool,"exactAlarms":bool,"batteryOptimized":bool,"appVersion":"…"} */
    @JavascriptInterface
    fun notificationStatus(): String {
        if (!activity.isTrustedPage()) return "{}"
        val power = app.getSystemService(PowerManager::class.java)
        return Json.stringify(
            mapOf(
                "notifications" to Notifications.enabled(app),
                "exactAlarms" to AlarmScheduler.canScheduleExact(app),
                // true = Android mag de app op de achtergrond afremmen om de batterij te sparen
                "batteryOptimized" to (power != null && !power.isIgnoringBatteryOptimizations(app.packageName)),
                // dringende herinneringen: gekozen op dit toestel, en of ze door Niet storen heen mogen
                "urgent" to Prefs(app).urgentReminders,
                "urgentBypassDnd" to Notifications.urgentBypassesDnd(app),
                // losse herinneringen (zie AlertAlarm): pop-up en blijven herhalen (keuzes op dit toestel), en wat Android toestaat
                "alertPopup" to Prefs(app).alertPopup,
                "alertInsistent" to Prefs(app).alertInsistent,
                "alertFullScreen" to AlertAlarm.canUseFullScreen(app),
                "alertOverlay" to AlertAlarm.canDrawOverlays(app),
                "appVersion" to BuildConfig.VERSION_NAME,
            ),
        )
    }

    /** Vraagt de toestemming voor meldingen (Android 13 en nieuwer) en opent zo nodig het scherm voor exacte alarmen. */
    @JavascriptInterface
    fun requestNotificationPermission() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.requestNotificationPermission() }
    }

    /** Dringende herinneringen aan of uit op dit toestel (zie Prefs.urgentReminders). */
    @JavascriptInterface
    fun setUrgentReminders(on: Boolean) {
        if (!activity.isTrustedPage()) return
        Prefs(app).urgentReminders = on
        if (on) Notifications.ensureUrgentChannel(app)
    }

    /** De instellingen van het kanaal Dringende herinneringen, waar je "Niet storen negeren" aanzet. */
    @JavascriptInterface
    fun openUrgentSettings() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.openUrgentSettings() }
    }

    /** Losse herinneringen als pop-up over het scherm (zie Prefs.alertPopup). */
    @JavascriptInterface
    fun setAlertPopup(on: Boolean) {
        if (!activity.isTrustedPage()) return
        Prefs(app).alertPopup = on
    }

    /** Het geluid van een losse herinnering blijft herhalen tot je reageert (zie Prefs.alertInsistent). */
    @JavascriptInterface
    fun setAlertInsistent(on: Boolean) {
        if (!activity.isTrustedPage()) return
        Prefs(app).alertInsistent = on
    }

    /** Waar je de schermvullende pop-up toestaat (Android 14 en nieuwer), "Weergeven over andere apps", of het kanaal van de pop-ups. */
    @JavascriptInterface
    fun openAlertSettings(which: String?) {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread {
            when (which) {
                "fullscreen" -> activity.openFullScreenSettings()
                "overlay" -> activity.openOverlaySettings()
                else -> activity.openAlertChannelSettings()
            }
        }
    }

    @JavascriptInterface
    fun openNotificationSettings() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.openNotificationSettings() }
    }

    @JavascriptInterface
    fun openBatterySettings() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.openBatterySettings() }
    }

    /** Is er een spraakherkenner op dit toestel? Zo niet, dan toont de web-app geen microfoonknop. */
    @JavascriptInterface
    fun voiceAvailable(): Boolean = activity.isTrustedPage() && activity.hasSpeechRecognizer()

    /** Opent het spraakscherm van Android; de herkende tekst komt als gebeurtenis `tickory-voice` terug in de pagina. */
    @JavascriptInterface
    fun startVoiceInput(language: String?) {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.startVoiceInput(language) }
    }

    /** Een bijlage ophalen en openen in een andere app (de app haalt het bestand zelf op, met het token). */
    @JavascriptInterface
    fun openAttachment(id: String?, name: String?, mime: String?) {
        if (!activity.isTrustedPage() || id == null) return
        activity.runOnUiThread { activity.transferAttachment(id, name, mime, save = false) }
    }

    /** Tekst (bijvoorbeeld een export van je taken) als bestand opslaan op een plek naar keuze. */
    @JavascriptInterface
    fun saveText(name: String?, mime: String?, text: String?) {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.saveText(name, mime, text) }
    }

    /** Een binair bestand van de web-app (een zip van de export, als base64) opslaan op een plek naar keuze. */
    @JavascriptInterface
    fun saveBase64(name: String?, mime: String?, base64: String?) {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.saveBase64(name, mime, base64) }
    }

    /** Een bijlage ophalen en opslaan op een plek naar keuze. */
    @JavascriptInterface
    fun saveAttachment(id: String?, name: String?, mime: String?) {
        if (!activity.isTrustedPage() || id == null) return
        activity.runOnUiThread { activity.transferAttachment(id, name, mime, save = true) }
    }

    /**
     * JSON met wat de locatiecontrole nu doet (aan, toestemmingen, laatste controle, afstand tot je plaatsen). Bevat nooit
     * de coördinaten van het toestel.
     */
    @JavascriptInterface
    fun locationStatus(): String {
        if (!activity.isTrustedPage()) return "{}"
        return Json.stringify(GeoEngine.status(app))
    }

    /** Zet de locatiecontrole aan, met uitleg en de nodige toestemmingen. Alleen na een tik van de gebruiker aanroepen. */
    @JavascriptInterface
    fun requestLocationPermission() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.requestLocationPermission() }
    }

    /** Zet de locatiecontrole zonder verdere vragen aan of uit (uit stopt alles direct). */
    @JavascriptInterface
    fun setLocationEnabled(enabled: Boolean) {
        if (!activity.isTrustedPage()) return
        Background.executor.execute {
            GeoEngine.setEnabled(app, enabled)
            if (enabled) GeoEngine.refresh(app)
            activity.runOnUiThread { activity.notifyPageOfStatusChange() }
        }
    }

    /** "Controleer nu": één verse plaatsbepaling, daarna staat de uitkomst in [locationStatus]. */
    @JavascriptInterface
    fun checkLocationNow() {
        if (!activity.isTrustedPage()) return
        Background.executor.execute {
            GeoEngine.tick(app, forceActive = true)
            activity.runOnUiThread { activity.notifyPageOfStatusChange() }
        }
    }

    @JavascriptInterface
    fun openLocationSettings() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.openLocationSettings() }
    }

    /** Eén keer de positie van het toestel, als gebeurtenis `tickory-position` in de pagina. */
    @JavascriptInterface
    fun requestCurrentPosition() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.requestCurrentPosition() }
    }

    /**
     * Inloggen of koppelen via SSO: opent het begin van de poging (een adres op de eigen server) in de browser van het toestel.
     * De app opent niets anders dan dat startadres (zie SignInLink); terug komt de browser via tickory://oidc.
     */
    @JavascriptInterface
    fun openSignIn(url: String?) {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.openSignIn(url) }
    }

    /**
     * "Nu bijwerken" in Instellingen: meteen bij de server kijken of er een nieuwere app is en die installeren (zie AppUpdater.updateNow).
     * De uitkomst komt als voorval `tickory-app-update` in de pagina; bij "installing" sluit Android de app vlak daarna.
     */
    @JavascriptInterface
    fun updateAppNow() {
        if (!activity.isTrustedPage()) return
        Background.executor.execute {
            val result = AppUpdater.updateNow(app) { installing -> activity.runOnUiThread { activity.notifyAppUpdate(installing) } }
            if (result.state != AppUpdater.INSTALLING) activity.runOnUiThread { activity.notifyAppUpdate(result) }
        }
    }

    /** Terug naar het instelscherm, na bevestiging in een dialoog van Android. */
    @JavascriptInterface
    fun changeServer() {
        if (!activity.isTrustedPage()) return
        activity.runOnUiThread { activity.confirmChangeServer() }
    }

    companion object {
        const val NAME = "TickoryAndroid"
    }
}
