package io.github.wnijhof.tickory.reminders

import android.app.AlertDialog
import android.app.DatePickerDialog
import android.app.KeyguardManager
import android.app.TimePickerDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.text.format.DateFormat
import android.text.method.ScrollingMovementMethod
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.GridLayout
import android.widget.ImageButton
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.isVisible
import io.github.wnijhof.tickory.MainActivity
import io.github.wnijhof.tickory.R
import io.github.wnijhof.tickory.core.AlertInfo
import io.github.wnijhof.tickory.core.AlertReminders
import io.github.wnijhof.tickory.core.AlertRules
import io.github.wnijhof.tickory.core.ApiClient
import io.github.wnijhof.tickory.core.BatchResult
import io.github.wnijhof.tickory.core.CommandStatus
import io.github.wnijhof.tickory.core.DueText
import io.github.wnijhof.tickory.core.Lang
import io.github.wnijhof.tickory.core.PlannedReminder
import io.github.wnijhof.tickory.core.SyncCommand
import io.github.wnijhof.tickory.core.WidgetQueue
import io.github.wnijhof.tickory.store.Prefs
import io.github.wnijhof.tickory.store.TokenVault
import io.github.wnijhof.tickory.sync.Session
import io.github.wnijhof.tickory.sync.SyncScheduler
import java.lang.ref.WeakReference
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.Executor

/**
 * De pop-up van een losse herinnering (SPEC 5r), zoals in een herinneringen-app: komt over alles heen, ook over het
 * vergrendelscherm, en zet het scherm aan. Een kaart met wat er is (titel, wanneer, beschrijving, herhaling en de volgende keer, labels)
 * en twee grote knoppen:
 *
 * - **Sluiten**: de melding weg (op dit toestel); een herhaling komt de volgende keer gewoon terug;
 * - **Sluimeren**: de standaardduur uit je instellingen, de vaste keuzes (5 minuten tot een dag) of een eigen tijd; dan komt hij terug.
 *
 * Bovenaan Delen en Meer: Bewerken (de app bij deze herinnering), en bij een herhaling Volgende overslaan en Afronden; Verwijderen.
 * Die laatste gaan naar de server (alert_update, alert_delete) en gelden dus op al je apparaten. Delen en Bewerken vragen eerst om
 * het toestel te ontgrendelen.
 *
 * Gaan er meer tegelijk af, dan staat de nieuwste bovenop ("1 van 2"); na Sluiten of Sluimeren komt de volgende. Terug of ernaast
 * tikken sluit hem niet: de melding blijft staan tot je kiest. Alleen de app zelf opent hem (exported="false").
 */
class AlertPopupActivity : ComponentActivity() {
    private val queue = ArrayList<PlannedReminder>()
    private val handler = Handler(Looper.getMainLooper())
    private var busy = false

    private lateinit var header: TextView
    private lateinit var counter: TextView
    private lateinit var titleView: TextView
    private lateinit var whenView: TextView
    private lateinit var descriptionView: TextView
    private lateinit var repeatView: TextView
    private lateinit var nextView: TextView
    private lateinit var labelsView: TextView
    private lateinit var statusView: TextView
    private lateinit var actions: View
    private lateinit var snoozePanel: View

    private val lang: Lang get() = Lang.of(getString(R.string.language_code))
    private val use24Hour: Boolean get() = DateFormat.is24HourFormat(this)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        showOverLockScreen()
        val first = AlertAlarm.reminderFrom(intent)
        if (first == null) {
            finish()
            return
        }
        queue.add(first)
        setContentView(R.layout.activity_alert_popup)
        header = findViewById(R.id.alert_header)
        counter = findViewById(R.id.alert_counter)
        titleView = findViewById(R.id.alert_title_text)
        whenView = findViewById(R.id.alert_when)
        descriptionView = findViewById(R.id.alert_description)
        repeatView = findViewById(R.id.alert_repeat)
        nextView = findViewById(R.id.alert_next)
        labelsView = findViewById(R.id.alert_labels)
        statusView = findViewById(R.id.alert_status)
        actions = findViewById(R.id.alert_actions)
        snoozePanel = findViewById(R.id.alert_snooze_panel)
        descriptionView.movementMethod = ScrollingMovementMethod()

        findViewById<Button>(R.id.alert_dismiss_button).setOnClickListener { dismissCurrent() }
        findViewById<Button>(R.id.alert_snooze_button).setOnClickListener { showSnooze(true) }
        findViewById<Button>(R.id.alert_snooze_back).setOnClickListener { showSnooze(false) }
        findViewById<Button>(R.id.alert_snooze_custom).setOnClickListener { pickCustomTime() }
        findViewById<ImageButton>(R.id.alert_share).setOnClickListener { afterUnlock { share() } }
        findViewById<ImageButton>(R.id.alert_more).setOnClickListener { showMore(it) }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // terug sluit eerst de keuzes voor sluimeren; daarna gaat de pop-up weg, maar de melding blijft staan
                if (snoozePanel.isVisible) showSnooze(false) else finish()
            }
        })
        setFinishOnTouchOutside(false)
        buildSnoozeChoices()
        render()
        if (intent?.action == AlertAlarm.ACTION_SNOOZE_CHOOSER) showSnooze(true)
        current = WeakReference(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val reminder = AlertAlarm.reminderFrom(intent) ?: return
        // de nieuwste bovenop: die ging net af
        queue.removeAll { it.reminderId == reminder.reminderId }
        queue.add(0, reminder)
        showOverLockScreen()
        render()
        showSnooze(intent.action == AlertAlarm.ACTION_SNOOZE_CHOOSER)
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        if (current?.get() === this) current = null
        super.onDestroy()
    }

    /** Over het vergrendelscherm, scherm aan, en een minuut aan houden (daarna mag het weer uit, zoals normaal). */
    @Suppress("DEPRECATION")
    private fun showOverLockScreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        handler.removeCallbacksAndMessages(KEEP_ON_TOKEN)
        handler.postAtTime({ window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }, KEEP_ON_TOKEN, android.os.SystemClock.uptimeMillis() + KEEP_ON_MS)
    }

    private fun currentReminder(): PlannedReminder? = queue.firstOrNull()

    private fun alertOf(reminder: PlannedReminder): AlertInfo? = ReminderEngine.alertFor(this, AlertReminders.alertId(reminder.taskId))

    private fun render() {
        val reminder = currentReminder() ?: return finish()
        val alert = alertOf(reminder)
        val isAdvance = AlertReminders.isAdvance(reminder.reminderId)
        val occurrence = AlertReminders.occurrenceOf(reminder.reminderId)

        header.text = if (isAdvance && alert?.advance != null) {
            getString(R.string.alert_header_advance_in, AlertReminders.duration(alert.advance, lang))
        } else if (isAdvance) {
            getString(R.string.alert_header_advance)
        } else {
            getString(R.string.alert_header)
        }
        counter.isVisible = queue.size > 1
        counter.text = getString(R.string.alert_counter, 1, queue.size)

        val title = alert?.headline()?.takeIf { it.isNotBlank() } ?: reminder.title.ifBlank { getString(R.string.alert_header) }
        titleView.text = title
        val whenText = occurrence?.let { format(it) }
        whenView.isVisible = whenText != null
        whenView.text = whenText?.let { getString(R.string.alert_scheduled, it) }

        val description = alert?.description?.trim().orEmpty().takeIf { it.isNotEmpty() && it != title }
        descriptionView.isVisible = description != null
        descriptionView.text = description
        descriptionView.scrollTo(0, 0)

        val repeating = alert?.isRepeating == true
        repeatView.isVisible = repeating
        if (alert != null && repeating) {
            val until = alert.until?.let { DueText.format(it, AppClock.now(), ZoneId.systemDefault(), lang) }
            val rule = AlertReminders.describe(alert, lang)
            repeatView.text = getString(R.string.alert_repeat, if (until != null) "$rule, ${getString(R.string.alert_until, until)}" else rule)
        }
        // de keer na deze (bij een vooraankondiging staat "deze" hierboven bij Gepland om), of dat dit de laatste was
        nextView.isVisible = repeating && occurrence != null
        if (alert != null && repeating && occurrence != null) {
            nextView.text = AlertRules.after(alert, occurrence)?.let { getString(R.string.alert_next, format(it)) } ?: getString(R.string.alert_last_time)
        }
        val labels = alert?.labels.orEmpty().filter { it.isNotBlank() }
        labelsView.isVisible = labels.isNotEmpty()
        labelsView.text = getString(R.string.alert_labels, labels.joinToString(", "))
        status(null)
    }

    private fun format(floating: String): String =
        DueText.format(floating, AppClock.now(), ZoneId.systemDefault(), lang, use24Hour) ?: floating

    private fun status(text: String?) {
        statusView.isVisible = text != null
        statusView.text = text
    }

    // ---------- Sluiten en Sluimeren ----------

    private fun dismissCurrent() {
        val reminder = currentReminder() ?: return finish()
        AlertAlarm.cancel(applicationContext, reminder.reminderId)
        buzz()
        next(reminder.reminderId)
    }

    /** Deze is afgehandeld: de volgende in de rij, of klaar. */
    private fun next(reminderId: String) {
        queue.removeAll { it.reminderId == reminderId }
        if (queue.isEmpty()) {
            finish()
        } else {
            showSnooze(false)
            render()
        }
    }

    private fun showSnooze(open: Boolean) {
        snoozePanel.isVisible = open
        actions.isVisible = !open
        if (open) findViewById<Button>(R.id.alert_snooze_default).requestFocus()
    }

    private fun buildSnoozeChoices() {
        val standard = ReminderEngine.snoozeMinutes(this)
        val defaultButton = findViewById<Button>(R.id.alert_snooze_default)
        defaultButton.text = getString(R.string.alert_snooze_default, AlertReminders.duration(standard, lang))
        defaultButton.setOnClickListener { snoozeFor(standard * 60_000L) }
        val grid = findViewById<GridLayout>(R.id.alert_snooze_grid)
        grid.removeAllViews()
        val height = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, 52f, resources.displayMetrics).toInt()
        val margin = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, 4f, resources.displayMetrics).toInt()
        for (minutes in AlertReminders.SNOOZE_CHOICES.filter { it != standard }) {
            val button = Button(this, null, 0, 0)
            button.setBackgroundResource(R.drawable.alert_button)
            button.stateListAnimator = null
            button.isAllCaps = false
            button.gravity = Gravity.CENTER
            button.setTextColor(getColor(R.color.text))
            button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            button.text = AlertReminders.duration(minutes, lang)
            button.setOnClickListener { snoozeFor(minutes * 60_000L) }
            val params = GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED), GridLayout.spec(GridLayout.UNDEFINED, 1f))
            params.width = 0
            params.height = height
            params.setMargins(margin, margin, margin, margin)
            grid.addView(button, params)
        }
    }

    private fun snoozeFor(delayMs: Long) {
        val reminder = currentReminder() ?: return finish()
        if (delayMs <= 0) {
            status(getString(R.string.alert_time_past))
            return
        }
        ReminderEngine.snooze(applicationContext, reminder, delayMs)
        val at = Instant.ofEpochMilli(AppClock.now() + delayMs).atZone(ZoneId.systemDefault()).toLocalDateTime()
        Toast.makeText(applicationContext, getString(R.string.alert_snoozed_until, format(AlertRules.fromLocal(at))), Toast.LENGTH_SHORT).show()
        next(reminder.reminderId)
    }

    /** Een eigen tijd: eerst de dag, dan de tijd. */
    private fun pickCustomTime() {
        val start = Instant.ofEpochMilli(AppClock.now()).atZone(ZoneId.systemDefault()).toLocalDateTime().plusMinutes(ReminderEngine.snoozeMinutes(this).toLong())
        DatePickerDialog(this, { _, year, month, day ->
            TimePickerDialog(this, { _, hour, minute ->
                val chosen = LocalDateTime.of(year, month + 1, day, hour, minute)
                val atMs = chosen.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                snoozeFor(atMs - AppClock.now())
            }, start.hour, start.minute, use24Hour).show()
        }, start.year, start.monthValue - 1, start.dayOfMonth).apply { datePicker.minDate = AppClock.now() - 1000 }.show()
    }

    private fun buzz() {
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                getSystemService(VibratorManager::class.java)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Vibrator::class.java)
            }
            vibrator?.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: RuntimeException) {
            // trillen is een extraatje
        }
    }

    // ---------- Delen, Meer ----------

    /** Eerst ontgrendelen als het toestel vergrendeld is (voor Delen en Bewerken), dan [action]. */
    private fun afterUnlock(action: () -> Unit) {
        val keyguard = getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) return action()
        keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = action()
        })
    }

    private fun share() {
        val reminder = currentReminder() ?: return
        val alert = alertOf(reminder)
        val title = alert?.headline()?.takeIf { it.isNotBlank() } ?: reminder.title
        val text = listOfNotNull(
            title,
            AlertReminders.occurrenceOf(reminder.reminderId)?.let { format(it) },
            alert?.description?.trim()?.takeIf { it.isNotEmpty() && it != title },
        ).joinToString("\n")
        val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, text)
        try {
            startActivity(Intent.createChooser(send, getString(R.string.alert_share)))
        } catch (_: ActivityNotFoundException) {
            // geen app om mee te delen
        }
    }

    private fun showMore(anchor: View) {
        val reminder = currentReminder() ?: return
        val alert = alertOf(reminder)
        val menu = PopupMenu(this, anchor)
        menu.menu.add(0, MENU_EDIT, 0, R.string.alert_edit)
        val skipTarget = alert?.takeIf { it.isRepeating }?.let { skipTarget(it, reminder) }
        if (skipTarget != null) menu.menu.add(0, MENU_SKIP, 1, R.string.alert_skip_next)
        if (alert?.isRepeating == true) menu.menu.add(0, MENU_COMPLETE, 2, R.string.alert_complete)
        if (alert != null) menu.menu.add(0, MENU_DELETE, 3, R.string.alert_delete)
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                MENU_EDIT -> afterUnlock { edit(reminder) }
                MENU_SKIP -> if (alert != null && skipTarget != null) confirmSkip(reminder, alert, skipTarget)
                MENU_COMPLETE -> if (alert != null) confirmComplete(reminder, alert)
                MENU_DELETE -> if (alert != null) confirmDelete(reminder, alert)
            }
            true
        }
        menu.show()
    }

    /** De app bij deze herinnering; de melding is daarmee gezien. */
    private fun edit(reminder: PlannedReminder) {
        val open = Intent(this, MainActivity::class.java)
            .setAction(Notifications.ACTION_OPEN_TASK)
            .setData(Uri.Builder().scheme("tickory").authority("task").appendPath(reminder.taskId).build())
            .putExtra(Notifications.EXTRA_TASK_ID, reminder.taskId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        AlertAlarm.cancel(applicationContext, reminder.reminderId)
        startActivity(open)
        next(reminder.reminderId)
    }

    /**
     * Welke keer "Volgende overslaan" overslaat: bij de keer zelf de keer daarna, bij een vooraankondiging de keer waar die bij hoort
     * (die is nog niet geweest). Null als er geen meer komt.
     */
    private fun skipTarget(alert: AlertInfo, reminder: PlannedReminder): String? {
        val occurrence = AlertReminders.occurrenceOf(reminder.reminderId) ?: return null
        return if (AlertReminders.isAdvance(reminder.reminderId)) AlertRules.nextAt(alert, occurrence) else AlertRules.after(alert, occurrence)
    }

    private fun confirmSkip(reminder: PlannedReminder, alert: AlertInfo, target: String) {
        val skipUntil = AlertRules.clockMinutes(target)?.let { AlertRules.fromClockMinutes(it + 1) } ?: return
        confirm(getString(R.string.alert_skip_confirm, format(target))) {
            val command = SyncCommand("alert_update", WidgetQueue.newUuid(), mapOf("id" to alert.id, "skip_until" to skipUntil))
            send(reminder, command, { it.copy(skipUntil = skipUntil) }) { updated ->
                updated?.let { AlertRules.nextAt(it, skipUntil) }?.let { getString(R.string.alert_skipped, format(it)) } ?: getString(R.string.alert_done)
            }
        }
    }

    private fun confirmComplete(reminder: PlannedReminder, alert: AlertInfo) {
        confirm(getString(R.string.alert_complete_confirm)) {
            val command = SyncCommand("alert_update", WidgetQueue.newUuid(), mapOf("id" to alert.id, "done_at" to Instant.ofEpochMilli(AppClock.now()).toString()))
            send(reminder, command, { it.copy(done = true) }) { getString(R.string.alert_done) }
        }
    }

    private fun confirmDelete(reminder: PlannedReminder, alert: AlertInfo) {
        confirm(getString(R.string.alert_delete_confirm)) {
            val command = SyncCommand("alert_delete", WidgetQueue.newUuid(), mapOf("id" to alert.id))
            send(reminder, command, { null }) { getString(R.string.alert_deleted) }
        }
    }

    private fun confirm(question: String, action: () -> Unit) {
        AlertDialog.Builder(this)
            .setMessage(question)
            .setPositiveButton(android.R.string.ok) { _, _ -> action() }
            .setNegativeButton(R.string.alert_cancel, null)
            .show()
    }

    /**
     * Stuurt [command] naar de server; gelukt, dan meteen zo plannen ([change], ook voor de andere keren van deze herinnering), de
     * melding weg en de volgende. Niet gelukt (geen verbinding): de pop-up blijft, met de reden.
     */
    private fun send(reminder: PlannedReminder, command: SyncCommand, change: (AlertInfo) -> AlertInfo?, done: (AlertInfo?) -> String) {
        if (busy) return
        val app = applicationContext
        if (!Session.isActive(app)) {
            status(getString(R.string.alert_signed_out))
            return
        }
        busy = true
        status(getString(R.string.alert_working))
        val alertId = AlertReminders.alertId(reminder.taskId)
        commandExecutor.execute {
            val ok = try {
                sendNow(app, command)
            } catch (_: RuntimeException) {
                false
            }
            var updated: AlertInfo? = null
            if (ok) {
                ReminderEngine.onAlertChanged(app, alertId) { change(it).also { result -> updated = result } }
                SyncScheduler.refreshNow(app)
            }
            runOnUiThread {
                busy = false
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (!ok) {
                    status(getString(R.string.alert_failed))
                    return@runOnUiThread
                }
                AlertAlarm.cancel(app, reminder.reminderId)
                Toast.makeText(app, done(updated), Toast.LENGTH_SHORT).show()
                // ook andere meldingen van dezelfde herinnering in de rij zijn afgehandeld als hij niet meer loopt
                if (updated == null) queue.removeAll { it.taskId == reminder.taskId && it.reminderId != reminder.reminderId }
                next(reminder.reminderId)
            }
        }
    }

    companion object {
        private const val MENU_EDIT = 1
        private const val MENU_SKIP = 2
        private const val MENU_COMPLETE = 3
        private const val MENU_DELETE = 4
        private const val KEEP_ON_MS = 60_000L
        private val KEEP_ON_TOKEN = Any()

        /** Waar de server-opdrachten draaien (tests: meteen). */
        @Volatile
        var commandExecutor: Executor = Executor { Background.executor.execute(it) }

        @Volatile
        private var current: WeakReference<AlertPopupActivity>? = null

        /** De melding is ergens anders gesloten (de knop Sluiten in de melding): uit de pop-up halen. */
        fun closeFor(reminderId: String) {
            val activity = current?.get() ?: return
            activity.runOnUiThread {
                if (activity.queue.any { it.reminderId == reminderId }) activity.next(reminderId)
            }
        }

        /** Stuurt één opdracht naar de server. true als hij is aangenomen. */
        internal fun sendNow(context: Context, command: SyncCommand): Boolean {
            val origin = Prefs(context).serverOrigin ?: return false
            val token = TokenVault.load(context) ?: return false
            val result = ApiClient(origin, 6_000, 10_000, Session.userAgent).sendCommands(token, listOf(command))
            return result is BatchResult.Done && result.statuses[command.uuid] is CommandStatus.Ok
        }
    }
}
