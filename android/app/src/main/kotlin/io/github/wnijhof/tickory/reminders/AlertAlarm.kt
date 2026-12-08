package io.github.wnijhof.tickory.reminders

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.format.DateFormat
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import io.github.wnijhof.tickory.R
import io.github.wnijhof.tickory.core.AlertReminders
import io.github.wnijhof.tickory.core.DueText
import io.github.wnijhof.tickory.core.Lang
import io.github.wnijhof.tickory.core.PlannedReminder
import io.github.wnijhof.tickory.store.Prefs
import java.time.ZoneId

/**
 * De melding van een losse herinnering (SPEC 5r), zoals in een herinneringen-app:
 *
 * - het scherm gaat aan, ook als het toestel vergrendeld is (een korte wakelock die het scherm aanzet);
 * - de pop-up (AlertPopupActivity) komt schermvullend in beeld, ook over het vergrendelscherm; gebruik je de telefoon, dan komt hij
 *   als zwevende melding bovenaan, of met "Weergeven over andere apps" toegestaan meteen als pop-up over wat je aan het doen bent;
 * - een eigen kanaal met het wekkergeluid (als alarm, dus ook hoorbaar als het toestel op stil staat), een vast trilpatroon en
 *   "Niet storen" doorbreken (als je dat voor het kanaal toestaat);
 * - de melding is niet weg te vegen: Sluiten of Sluimeren (zoals in een herinneringen-app); met "Blijven herhalen" klinkt het geluid tot je reageert.
 *
 * Afgaan verandert niets op de server; Sluiten en Sluimeren gelden alleen op dit toestel.
 */
object AlertAlarm {
    const val CHANNEL_ID = "alerts"

    const val ACTION_DISMISS = "io.github.wnijhof.tickory.action.ALERT_DISMISS"
    const val ACTION_POPUP = "io.github.wnijhof.tickory.action.ALERT_POPUP"
    const val ACTION_SNOOZE_CHOOSER = "io.github.wnijhof.tickory.action.ALERT_SNOOZE"

    const val EXTRA_REMINDER_ID = "io.github.wnijhof.tickory.extra.ALERT_REMINDER_ID"
    const val EXTRA_TASK_ID = Notifications.EXTRA_TASK_ID
    const val EXTRA_TITLE = "io.github.wnijhof.tickory.extra.ALERT_TITLE"
    const val EXTRA_TRIGGER_AT = "io.github.wnijhof.tickory.extra.ALERT_TRIGGER_AT"

    /** Alle meldingen delen dit nummer met die van taken (Notifications); de herinnering-id is het label. */
    private const val NOTIFICATION_ID = 1

    /** Het trilpatroon: drie lange stoten, een pauze, en nog eens drie (in milliseconden: wachten, trillen, wachten, ...). */
    val VIBRATION = longArrayOf(0, 600, 200, 600, 200, 600, 400, 600, 200, 600, 200, 600)

    /** Zo lang houdt de app het scherm aan na het afgaan; daarna neemt de pop-up het over (of gaat het scherm weer uit). */
    private const val WAKE_MS = 6_000L

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL_ID, context.getString(R.string.alert_channel), NotificationManager.IMPORTANCE_HIGH)
        channel.description = context.getString(R.string.alert_channel_description)
        channel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        channel.enableVibration(true)
        channel.vibrationPattern = VIBRATION
        channel.setBypassDnd(true)
        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        channel.setSound(sound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        manager.createNotificationChannel(channel)
    }

    /** Mag de app een schermvullende melding tonen? Vanaf Android 14 een aparte toestemming (Instellingen > Apps > Speciale toegang). */
    fun canUseFullScreen(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return true
        return context.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() == true
    }

    /** Mag de app over andere apps heen een pop-up tonen ("Weergeven over andere apps")? */
    fun canDrawOverlays(context: Context): Boolean = Settings.canDrawOverlays(context)

    /** Hoort deze herinnering bij een losse herinnering? */
    fun handles(reminder: PlannedReminder): Boolean = AlertReminders.isAlert(reminder.taskId)

    /**
     * Toont de melding en (tenzij [quiet]) zet het scherm aan en brengt de pop-up in beeld.
     *
     * @param quiet zonder geluid, scherm of pop-up: voor het bijwerken van een melding die er al stond
     */
    fun show(context: Context, reminder: PlannedReminder, quiet: Boolean = false) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            // zonder meldingen kan de pop-up toch: met "Weergeven over andere apps" zelf openen
            if (!quiet) {
                wakeScreen(context)
                if (Prefs(context).alertPopup && canDrawOverlays(context)) openPopup(context, reminder)
            }
            return
        }
        ensureChannel(context)
        val prefs = Prefs(context)
        val popup = popupIntent(context, reminder, ACTION_POPUP)
        val title = reminder.title.ifBlank { context.getString(R.string.alert_header) }
        val text = bodyText(context, reminder)
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_reminder)
            .setColor(ContextCompat.getColor(context, R.color.notification_accent))
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setWhen(reminder.triggerAtMs)
            .setShowWhen(true)
            .setAutoCancel(false)
            .setOnlyAlertOnce(quiet)
            .setSilent(quiet)
            .setVibrate(VIBRATION)
            .setContentIntent(popup)
            .addExtras(Bundle().apply { putString(EXTRA_TASK_ID, reminder.taskId) })
            .addAction(0, context.getString(R.string.alert_snooze).uppercase(), popupIntent(context, reminder, ACTION_SNOOZE_CHOOSER))
            .addAction(0, context.getString(R.string.alert_dismiss).uppercase(), dismissIntent(context, reminder))
        if (!quiet && prefs.alertPopup && canUseFullScreen(context)) builder.setFullScreenIntent(popup, true)
        val notification = builder.build()
        // niet weg te vegen (alleen Sluiten of Sluimeren), en met "Blijven herhalen" klinkt het geluid tot je reageert
        notification.flags = notification.flags or Notification.FLAG_NO_CLEAR
        if (prefs.alertInsistent && !quiet) notification.flags = notification.flags or Notification.FLAG_INSISTENT
        try {
            NotificationManagerCompat.from(context).notify(reminder.reminderId, NOTIFICATION_ID, notification)
        } catch (_: SecurityException) {
            // de toestemming is tussen de controle en het tonen ingetrokken
        }
        if (quiet) return
        wakeScreen(context)
        // Gebruik je de telefoon, dan opent Android een schermvullende melding niet maar laat hij hem bovenaan zweven. Met
        // "Weergeven over andere apps" mag de app de pop-up zelf openen, ook boven een andere app.
        if (prefs.alertPopup && canDrawOverlays(context)) openPopup(context, reminder)
    }

    /** De melding weg (Sluiten, of na Sluimeren of een keuze in de pop-up). */
    fun cancel(context: Context, reminderId: String) {
        NotificationManagerCompat.from(context).cancel(reminderId, NOTIFICATION_ID)
    }

    /** "Herinnering · vandaag 09:00" of de beschrijving; bij een vooraankondiging "Over 15 minuten · 09:00". */
    fun bodyText(context: Context, reminder: PlannedReminder): String {
        val lang = Lang.of(context.getString(R.string.language_code))
        val occurrence = AlertReminders.occurrenceOf(reminder.reminderId)
        val whenText = occurrence?.let { DueText.format(it, AppClock.now(), ZoneId.systemDefault(), lang, DateFormat.is24HourFormat(context)) }
        val alert = ReminderEngine.alertFor(context, AlertReminders.alertId(reminder.taskId))
        val description = alert?.description?.trim().orEmpty()
        val head = if (AlertReminders.isAdvance(reminder.reminderId)) context.getString(R.string.alert_header_advance) else context.getString(R.string.alert_header)
        val line = if (whenText != null) "$head · $whenText" else head
        return if (description.isNotEmpty()) "$line\n$description" else line
    }

    /**
     * Zet het scherm aan, ook als het toestel vergrendeld en uit is, zoals een wekker. Een wakelock die het scherm aanzet is officieel
     * verouderd, maar het is de enige manier die op alle versies werkt; de schermvullende pop-up houdt het daarna zelf aan.
     */
    @Suppress("DEPRECATION")
    fun wakeScreen(context: Context) {
        try {
            val power = context.getSystemService(PowerManager::class.java) ?: return
            if (power.isInteractive) return
            val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE
            power.newWakeLock(flags, "tickory:alert").acquire(WAKE_MS)
        } catch (e: RuntimeException) {
            Log.w("TickoryAlert", "scherm aanzetten mislukt: ${e.javaClass.simpleName}")
        }
    }

    private fun openPopup(context: Context, reminder: PlannedReminder) {
        try {
            context.startActivity(popupStart(context, reminder, ACTION_POPUP))
        } catch (e: RuntimeException) {
            Log.w("TickoryAlert", "pop-up openen mislukt: ${e.javaClass.simpleName}")
        }
    }

    /** De intentie die de pop-up opent ([action] ACTION_POPUP) of meteen de keuze voor sluimeren (ACTION_SNOOZE_CHOOSER). */
    fun popupStart(context: Context, reminder: PlannedReminder, action: String): Intent =
        Intent(context, AlertPopupActivity::class.java)
            .setAction(action)
            .setData(Uri.Builder().scheme("tickory").authority("alert").appendPath(action.substringAfterLast('.')).appendPath(reminder.reminderId).build())
            .putExtra(EXTRA_REMINDER_ID, reminder.reminderId)
            .putExtra(EXTRA_TASK_ID, reminder.taskId)
            .putExtra(EXTRA_TITLE, reminder.title)
            .putExtra(EXTRA_TRIGGER_AT, reminder.triggerAtMs)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    private fun popupIntent(context: Context, reminder: PlannedReminder, action: String): PendingIntent =
        PendingIntent.getActivity(context, 0, popupStart(context, reminder, action), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun dismissIntent(context: Context, reminder: PlannedReminder): PendingIntent {
        val intent = Intent(context, ActionReceiver::class.java)
            .setAction(ACTION_DISMISS)
            .setData(Uri.Builder().scheme("tickory").authority("alert-dismiss").appendPath(reminder.reminderId).build())
            .putExtra(EXTRA_REMINDER_ID, reminder.reminderId)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    /** De herinnering waar een intentie van de melding of de pop-up bij hoort, of null als de gegevens niet kloppen. */
    fun reminderFrom(intent: Intent): PlannedReminder? {
        val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID)?.takeIf { AlertReminders.isAlert(it) && io.github.wnijhof.tickory.core.Ids.isSafeId(it) } ?: return null
        val taskId = intent.getStringExtra(EXTRA_TASK_ID)?.takeIf { AlertReminders.isAlert(it) && io.github.wnijhof.tickory.core.Ids.isSafeId(it) } ?: return null
        val at = intent.getLongExtra(EXTRA_TRIGGER_AT, -1L).takeIf { it >= 0 } ?: return null
        return PlannedReminder(reminderId, taskId, intent.getStringExtra(EXTRA_TITLE) ?: "", at)
    }
}
