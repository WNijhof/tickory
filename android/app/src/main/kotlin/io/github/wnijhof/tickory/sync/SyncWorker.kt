package io.github.wnijhof.tickory.sync

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.work.Worker
import androidx.work.WorkerParameters
import io.github.wnijhof.tickory.R
import io.github.wnijhof.tickory.core.ApiClient
import io.github.wnijhof.tickory.core.FetchResult
import io.github.wnijhof.tickory.core.LocalNetwork
import io.github.wnijhof.tickory.core.ServerAddress
import io.github.wnijhof.tickory.geo.GeoEngine
import io.github.wnijhof.tickory.inbox.InboxNotifier
import io.github.wnijhof.tickory.store.Prefs
import io.github.wnijhof.tickory.store.TokenVault
import io.github.wnijhof.tickory.store.WidgetStore
import io.github.wnijhof.tickory.widget.ProductivityWidgetProvider
import io.github.wnijhof.tickory.widget.WidgetUpdater
import io.github.wnijhof.tickory.reminders.Notifications
import io.github.wnijhof.tickory.reminders.ReminderEngine
import io.github.wnijhof.tickory.update.AppUpdater

/**
 * Eén verversing: eerst wat er nog aan "Voltooien" wacht alsnog versturen (uit een melding en uit een widget) en de taken uit
 * het kleine venster "Taak toevoegen", dan de taken, projecten en herinneringen ophalen, de alarmen bijwerken en de widgets
 * opnieuw tekenen. Lukt het ophalen niet,
 * dan blijft het bestaande plan en de bestaande inhoud van de widgets staan.
 *
 * Daarna, gelukt of niet, kijken of de server een nieuwere versie heeft dan de app (AppUpdater): dan werkt de app zichzelf stil bij.
 * Juist een app die niet meer goed met de server praat, moet dat kunnen.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val result = sync()
        AppUpdater.maybeUpdate(applicationContext) // hooguit eens per half uur; gooit nooit
        return result
    }

    private fun sync(): Result {
        val app = applicationContext
        val prefs = Prefs(app)
        val origin = prefs.serverOrigin
        val token = if (prefs.sessionExpired) null else TokenVault.load(app)
        if (origin == null || token == null) return Result.success() // niet (meer) aangemeld: niets te doen
        if (prefs.cleartextToInternet) return Result.success() // onversleuteld naar een server op internet: het token gaat niet over de lijn

        if (!flushCompletes(app)) return failed(app, prefs, origin)

        val client = ApiClient(origin, 10_000, 20_000, Session.userAgent)

        // Na een nieuwe aanmelding weten we nog niet van wie de gegevens op het toestel zijn. Eerst vaststellen (zodat een
        // wachtrij van een andere gebruiker nooit onder dit account wordt verstuurd), dan pas de wachtrij versturen.
        var fetched: FetchResult? = null
        if (WidgetStore.isUnverified(app)) {
            fetched = client.fetchSnapshot(token)
            if (fetched is FetchResult.Ok) apply(app, fetched)
        }
        val completed = WidgetSync.flush(app, client, token) // afgevinkt in een widget
        if (completed == WidgetSync.Outcome.OFFLINE) return failed(app, prefs, origin)
        if (completed == WidgetSync.Outcome.UNAUTHORIZED) {
            ReminderEngine.replan(app)
            return Result.success()
        }
        // de notities uit het kleine venster "Notitie toevoegen" (zelfde aanmelding, zelfde controle van wie ze zijn)
        when (QuickNoteSync.flush(app, client, token)) {
            QuickNoteSync.Outcome.OFFLINE -> return failed(app, prefs, origin)
            QuickNoteSync.Outcome.UNAUTHORIZED -> {
                ReminderEngine.replan(app)
                return Result.success()
            }
            QuickNoteSync.Outcome.SENT -> fetched = null // er is iets veranderd op de server: opnieuw ophalen
            QuickNoteSync.Outcome.NOTHING -> Unit
        }
        // de taken uit het kleine venster "Taak toevoegen" (zelfde aanmelding, zelfde controle van wie ze zijn)
        when (QuickAddSync.flush(app, client, token)) {
            QuickAddSync.Outcome.OFFLINE -> return failed(app, prefs, origin)
            QuickAddSync.Outcome.UNAUTHORIZED -> {
                ReminderEngine.replan(app)
                return Result.success()
            }
            QuickAddSync.Outcome.SENT -> {
                fetched = null // er is iets veranderd op de server: opnieuw ophalen
                if (QuickAddSync.hasMore(app, token)) SyncScheduler.more(app) // de rest van een lange lijst over een halve minuut
            }
            QuickAddSync.Outcome.NOTHING -> when {
                completed == WidgetSync.Outcome.SENT -> fetched = null
                fetched is FetchResult.Ok -> {
                    refreshStats(app, client, token)
                    return Result.success() // net al opgehaald en verwerkt
                }
            }
        }

        return when (val result = fetched ?: client.fetchSnapshot(token)) {
            is FetchResult.Ok -> {
                apply(app, result)
                refreshStats(app, client, token)
                Result.success()
            }
            is FetchResult.Unauthorized -> {
                Session.markExpired(app)
                ReminderEngine.replan(app) // de alarmen die er staan blijven; alleen bijwerken wat vanzelf verloopt
                Result.success()
            }
            is FetchResult.Failed -> failed(app, prefs, origin)
        }
    }

    /** De statistieken voor de widget Productiviteit, alleen als zo'n widget er is; mislukt het, dan blijft de oude inhoud staan. */
    private fun refreshStats(app: Context, client: ApiClient, token: String) {
        if (!ProductivityWidgetProvider.isPlaced(app)) return
        val stats = client.fetchProductivity(token, java.time.ZoneId.systemDefault().id) ?: return
        if (WidgetStore.acceptStats(app, stats)) WidgetUpdater.updateAll(app)
    }

    /** De verse gegevens: de alarmen worden opnieuw gepland en de widgets krijgen hun nieuwe inhoud. */
    private fun apply(app: Context, result: FetchResult.Ok) {
        ReminderEngine.onSynced(app, result.snapshot)
        try {
            GeoEngine.refresh(app) // nieuwe plaatsen of herinneringen op een plek: de locatiecontrole past zich aan
        } catch (e: RuntimeException) {
            android.util.Log.w("TickoryGeo", "locatiecontrole bijwerken mislukt: ${e.javaClass.simpleName}")
        }
        result.widget?.let { WidgetStore.accept(app, it) }
        WidgetUpdater.updateAll(app)
        InboxNotifier.apply(app, result.inbox) // meldingen bij samenwerken: nieuwe tonen, gelezen weghalen
    }

    /**
     * Verstuurt wat nog afgevinkt moest worden.
     *
     * @return false als de server niet bereikbaar was (dan heeft ophalen ook geen zin)
     */
    private fun flushCompletes(app: Context): Boolean {
        val (pending, expired) = ReminderEngine.pendingCompletes(app)
        for (old in expired) {
            Completer.note(app, old.reminder, R.string.complete_failed)
            ReminderEngine.completeSettled(app, old.reminder.reminderId)
        }
        for (item in pending) {
            when (Completer.attempt(app, item.reminder, quick = false)) {
                Completer.Outcome.DONE, Completer.Outcome.SETTLED -> ReminderEngine.completeSettled(app, item.reminder.reminderId)
                Completer.Outcome.RETRY -> return false
            }
        }
        return true
    }

    /** Geen verbinding met de server. Het plan van de vorige keer blijft gelden; we schuiven alleen het venster op. */
    private fun failed(app: Context, prefs: Prefs, origin: String): Result {
        ReminderEngine.replan(app)
        WidgetUpdater.updateAll(app) // geen nieuwe gegevens, maar een nieuwe dag of een afgevinkte taak moet wel zichtbaar worden
        noteIfLocalServerBlocked(app, prefs, origin)
        // Het kwartierwerk komt vanzelf terug; een eenmalige verversing proberen we nog een paar keer, met oplopende pauzes.
        val periodic = inputData.getBoolean(KEY_PERIODIC, false)
        return if (!periodic && runAttemptCount < MAX_RETRIES) Result.retry() else Result.success()
    }

    /**
     * Android 17 en nieuwer: zonder de toestemming "Apparaten in de buurt" is een server op het thuisnetwerk niet te
     * bereiken. Blijkt het adres (nu) naar het thuisnetwerk te wijzen, dan onthouden we dat; de app vraagt de
     * toestemming de eerstvolgende keer dat hij open gaat.
     */
    private fun noteIfLocalServerBlocked(app: Context, prefs: Prefs, origin: String) {
        if (Build.VERSION.SDK_INT < API_LOCAL_NETWORK || prefs.serverIsLocal) return
        if (ContextCompat.checkSelfPermission(app, PERMISSION_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) return
        val host = (ServerAddress.parse(origin) as? ServerAddress.Result.Ok)?.host ?: return
        if (LocalNetwork.hostLooksLocal(host) || LocalNetwork.resolvesToLocal(host)) prefs.serverIsLocal = true
    }

    companion object {
        const val KEY_PERIODIC = "periodic"
        private const val MAX_RETRIES = 4

        /** Android 17. Als getal, omdat de naam van de constante per SDK-uitgave nog verschilt. */
        const val API_LOCAL_NETWORK = 37
        const val PERMISSION_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
    }
}
