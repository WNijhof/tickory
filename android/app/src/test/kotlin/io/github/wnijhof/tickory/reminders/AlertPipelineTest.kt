package io.github.wnijhof.tickory.reminders

import android.app.AlarmManager
import android.app.AlertDialog
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.media.AudioAttributes
import android.os.PowerManager
import android.view.View
import android.widget.Button
import android.widget.GridLayout
import android.widget.TextView
import io.github.wnijhof.tickory.R
import io.github.wnijhof.tickory.core.AlertInfo
import io.github.wnijhof.tickory.core.AlertRule
import io.github.wnijhof.tickory.core.FakeServer
import io.github.wnijhof.tickory.core.FakeServer.Response
import io.github.wnijhof.tickory.core.Json
import io.github.wnijhof.tickory.core.SyncSnapshot
import io.github.wnijhof.tickory.core.list
import io.github.wnijhof.tickory.core.obj
import io.github.wnijhof.tickory.core.text
import io.github.wnijhof.tickory.store.ReminderStore
import io.github.wnijhof.tickory.widget.WidgetTestBase
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.shadows.ShadowAlarmManager
import org.robolectric.shadows.ShadowAlertDialog
import org.robolectric.shadows.ShadowLooper
import org.robolectric.shadows.ShadowPopupMenu
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowSettings
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.Executor

/**
 * Losse herinneringen op een nagebootst Android (Robolectric), zoals in een herinneringen-app: een wekkeralarm, de melding die het
 * scherm aanzet en niet weg te vegen is, de pop-up met Sluiten en Sluimeren, en Meer (Volgende overslaan, Verwijderen) via de server.
 * Wat hier niet onder valt: of een echt toestel het scherm aanzet en de pop-up over het vergrendelscherm toont.
 */
@Suppress("DEPRECATION") // Robolectric biedt de velden van een gepland alarm nog alleen op deze manier aan
class AlertPipelineTest : WidgetTestBase() {
    private val alarms get() = shadowOf(app.getSystemService(AlarmManager::class.java))
    private val notifications get() = shadowOf(app.getSystemService(NotificationManager::class.java))
    private val originalCommandExecutor = AlertPopupActivity.commandExecutor
    private val minute = 60_000L

    private fun at(local: String): Long = LocalDateTime.parse(local).atZone(ZoneId.of("Europe/Amsterdam")).toInstant().toEpochMilli()

    private val hourly = AlertInfo("al-hourly1", "Water drinken", "Een groot glas", "2026-11-13T10:00", AlertRule("hourly"), labels = listOf("gezondheid"))
    private val dentist = AlertInfo("al-dentist", "Tandarts", "", "2026-11-13T10:00", advance = 15)
    private val firstId = "alert_al-hourly1_202611131000"

    @Before
    fun setUp() {
        now = at("2026-11-13T09:00")
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        AlertPopupActivity.commandExecutor = Executor { it.run() }
    }

    @After
    fun tearDown() {
        AlertPopupActivity.commandExecutor = originalCommandExecutor
        ShadowSettings.setCanDrawOverlays(false)
    }

    private fun sync(vararg alerts: AlertInfo) = ReminderEngine.onSynced(app, SyncSnapshot(emptyList(), emptyList(), emptyList(), alerts.toList()))

    private fun fireAlarms() {
        for (alarm in alarms.scheduledAlarms.toList()) {
            if (alarm.triggerAtMs <= AppClock.now()) AlarmReceiver().onReceive(app, shadowOf(alarm.operation).savedIntent)
        }
    }

    private fun fireAt(local: String) {
        now = at(local)
        fireAlarms()
    }

    private fun popupFor(reminderId: String): ActivityController<AlertPopupActivity> {
        val content = notifications.getNotification(reminderId, 1)!!.contentIntent
        return Robolectric.buildActivity(AlertPopupActivity::class.java, shadowOf(content).savedIntent).setup()
    }

    private fun AlertPopupActivity.text(id: Int): String? = findViewById<TextView>(id).takeIf { it.visibility == View.VISIBLE }?.text?.toString()

    @Test
    fun `een wekkeralarm op de minuut, ook in de diepste slaapstand`() {
        sync(hourly)
        val next = app.getSystemService(AlarmManager::class.java).nextAlarmClock
        assertNotNull("een wekker (setAlarmClock), zoals een herinneringen-app", next)
        assertEquals(at("2026-11-13T10:00"), next!!.triggerTime)
        val alarm = alarms.scheduledAlarms.minBy { it.triggerAtMs }
        assertEquals(AlarmManager.RTC_WAKEUP, alarm.type)
        assertEquals("tickory://alarm/reminder/$firstId", shadowOf(alarm.operation).savedIntent.dataString)
        assertEquals(0, notifications.size())
    }

    @Test
    fun `afgaan - melding als alarm, niet weg te vegen, Sluimeren en Sluiten, scherm aan`() {
        sync(hourly)
        val power = app.getSystemService(PowerManager::class.java)
        shadowOf(power).setIsInteractive(false) // het scherm staat uit
        fireAt("2026-11-13T10:00")

        val n = notifications.getNotification(firstId, 1)
        assertNotNull(n)
        assertEquals(AlertAlarm.CHANNEL_ID, n.channelId)
        assertEquals(Notification.CATEGORY_ALARM, n.category)
        assertEquals("Water drinken", n.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Herinnering · vandaag 10:00\nEen groot glas", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertTrue("niet weg te vegen", n.flags and Notification.FLAG_NO_CLEAR != 0)
        assertFalse("geluid één keer (standaard)", n.flags and Notification.FLAG_INSISTENT != 0)
        assertEquals(Notification.VISIBILITY_PUBLIC, n.visibility)
        assertEquals(listOf("SLUIMEREN", "SLUITEN"), n.actions.map { it.title.toString() })
        assertEquals(AlertPopupActivity::class.java.name, shadowOf(n.contentIntent).savedIntent.component?.className)
        if (AlertAlarm.canUseFullScreen(app)) assertNotNull("schermvullend: de pop-up over het vergrendelscherm", n.fullScreenIntent)
        assertEquals("alert_al-hourly1", n.extras.getString(Notifications.EXTRA_TASK_ID))

        val wake = ShadowPowerManager.getLatestWakeLock()
        assertNotNull("het scherm gaat aan", wake)
        assertTrue(wake.isHeld)

        val channel = app.getSystemService(NotificationManager::class.java).getNotificationChannel(AlertAlarm.CHANNEL_ID)
        assertEquals("Herinneringen (pop-up)", channel.name.toString())
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.importance)
        assertEquals(AudioAttributes.USAGE_ALARM, channel.audioAttributes.usage)
        assertArrayEquals(AlertAlarm.VIBRATION, channel.vibrationPattern)
        assertEquals(Notification.VISIBILITY_PUBLIC, channel.lockscreenVisibility)

        // de volgende keer staat al klaar, zonder verversing
        assertEquals(at("2026-11-13T11:00"), app.getSystemService(AlarmManager::class.java).nextAlarmClock!!.triggerTime)
    }

    @Test
    fun `met Weergeven over andere apps komt de pop-up meteen naar voren, ook als je de telefoon gebruikt`() {
        sync(hourly)
        fireAt("2026-11-13T10:00")
        assertNull("zonder die toestemming: alleen de melding (schermvullend of bovenaan)", shadowOf(app).nextStartedActivity)

        ShadowSettings.setCanDrawOverlays(true)
        fireAt("2026-11-13T11:00")
        val started = shadowOf(app).nextStartedActivity
        assertEquals(AlertPopupActivity::class.java.name, started.component?.className)
        assertEquals("alert_al-hourly1_202611131100", started.getStringExtra(AlertAlarm.EXTRA_REMINDER_ID))
    }

    @Test
    fun `Sluiten in de melding - weg, en de volgende keer komt gewoon`() {
        sync(hourly)
        fireAt("2026-11-13T10:00")
        val dismiss = shadowOf(notifications.getNotification(firstId, 1).actions[1].actionIntent)
        assertTrue(dismiss.isBroadcast)
        ActionReceiver().onReceive(app, dismiss.savedIntent)
        assertNull(notifications.getNotification(firstId, 1))
        fireAt("2026-11-13T11:00")
        assertNotNull(notifications.getNotification("alert_al-hourly1_202611131100", 1))
    }

    @Test
    fun `de pop-up - wat, wanneer, herhaling, volgende keer en labels, en Sluiten`() {
        sync(hourly)
        fireAt("2026-11-13T10:00")
        val controller = popupFor(firstId)
        val popup = controller.get()
        assertEquals("Herinnering", popup.text(R.id.alert_header))
        assertEquals("Water drinken", popup.text(R.id.alert_title_text))
        assertEquals("Gepland om vandaag 10:00", popup.text(R.id.alert_when))
        assertEquals("Een groot glas", popup.text(R.id.alert_description))
        assertEquals("Herhalen: Elk uur", popup.text(R.id.alert_repeat))
        assertEquals("Volgende keer: vandaag 11:00", popup.text(R.id.alert_next))
        assertEquals("Labels: gezondheid", popup.text(R.id.alert_labels))
        assertNull("maar één", popup.text(R.id.alert_counter))
        assertEquals(View.GONE, popup.findViewById<View>(R.id.alert_snooze_panel).visibility)

        popup.findViewById<Button>(R.id.alert_dismiss_button).performClick()
        assertNull(notifications.getNotification(firstId, 1))
        assertTrue(popup.isFinishing)
    }

    @Test
    fun `sluimeren in de pop-up - de standaardduur en negen andere keuzes, en hij komt terug`() {
        sync(hourly)
        fireAt("2026-11-13T10:00")
        val popup = popupFor(firstId).get()
        popup.findViewById<Button>(R.id.alert_snooze_button).performClick()
        assertEquals(View.VISIBLE, popup.findViewById<View>(R.id.alert_snooze_panel).visibility)
        assertEquals(View.GONE, popup.findViewById<View>(R.id.alert_actions).visibility)
        assertEquals("10 minuten (standaard)", popup.findViewById<Button>(R.id.alert_snooze_default).text.toString())
        val grid = popup.findViewById<GridLayout>(R.id.alert_snooze_grid)
        val choices = (0 until grid.childCount).map { (grid.getChildAt(it) as Button).text.toString() }
        assertEquals(listOf("5 minuten", "15 minuten", "30 minuten", "45 minuten", "1 uur", "2 uur", "3 uur", "6 uur", "1 dag"), choices)

        now = at("2026-11-13T10:01")
        (grid.getChildAt(choices.indexOf("45 minuten")) as Button).performClick()
        assertNull(notifications.getNotification(firstId, 1))
        assertTrue(popup.isFinishing)
        val snooze = alarms.scheduledAlarms.single { shadowOf(it.operation).savedIntent.dataString == "tickory://alarm/snooze/$firstId" }
        assertEquals(at("2026-11-13T10:46"), snooze.triggerAtMs)

        // om 10:46 komt dezelfde melding terug (en om 11:00 gewoon de volgende keer)
        fireAt("2026-11-13T10:46")
        assertNotNull(notifications.getNotification(firstId, 1))
    }

    @Test
    fun `terug sluit eerst de keuzes, dan de pop-up, maar de melding blijft`() {
        sync(hourly)
        fireAt("2026-11-13T10:00")
        val intent = Intent(shadowOf(notifications.getNotification(firstId, 1).actions[0].actionIntent).savedIntent)
        assertEquals(AlertAlarm.ACTION_SNOOZE_CHOOSER, intent.action)
        val popup = Robolectric.buildActivity(AlertPopupActivity::class.java, intent).setup().get()
        assertEquals("SLUIMEREN in de melding opent meteen de keuzes", View.VISIBLE, popup.findViewById<View>(R.id.alert_snooze_panel).visibility)
        popup.onBackPressedDispatcher.onBackPressed()
        assertEquals(View.GONE, popup.findViewById<View>(R.id.alert_snooze_panel).visibility)
        assertFalse(popup.isFinishing)
        popup.onBackPressedDispatcher.onBackPressed()
        assertTrue(popup.isFinishing)
        assertNotNull(notifications.getNotification(firstId, 1))
    }

    @Test
    fun `vooraankondiging - een kwartier eerder, met hoe lang nog`() {
        sync(dentist)
        fireAt("2026-11-13T09:45")
        val id = "alert_al-dentist_202611131000a"
        val n = notifications.getNotification(id, 1)
        assertEquals("Vooraankondiging · vandaag 10:00", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        val popup = popupFor(id).get()
        assertEquals("Vooraankondiging · over 15 minuten", popup.text(R.id.alert_header))
        assertEquals("Gepland om vandaag 10:00", popup.text(R.id.alert_when))
        assertNull("eenmalig: geen herhaling", popup.text(R.id.alert_repeat))
        assertNull(popup.text(R.id.alert_next))
    }

    @Test
    fun `twee tegelijk - de nieuwste bovenop, na Sluiten de andere`() {
        sync(hourly, dentist)
        fireAt("2026-11-13T10:00")
        val controller = popupFor(firstId)
        controller.newIntent(Intent(shadowOf(notifications.getNotification("alert_al-dentist_202611131000", 1).contentIntent).savedIntent))
        val popup = controller.get()
        assertEquals("Tandarts", popup.text(R.id.alert_title_text))
        assertEquals("1 van 2", popup.text(R.id.alert_counter))
        popup.findViewById<Button>(R.id.alert_dismiss_button).performClick()
        assertFalse(popup.isFinishing)
        assertEquals("Water drinken", popup.text(R.id.alert_title_text))
        assertNull(popup.text(R.id.alert_counter))
        AlertPopupActivity.closeFor(firstId) // Sluiten in de melding
        assertTrue(popup.isFinishing)
    }

    /** Een server die elk commando goedkeurt en ze bewaart. */
    private fun server(): FakeServer = FakeServer { request ->
        val commands = Json.parseObject(request.body)?.list("commands").orEmpty().mapNotNull { Json.asObject(it)?.text("uuid") }
        Response(200, """{"sync_status":{${commands.joinToString(",") { "\"$it\":\"ok\"" }}}}""")
    }

    private fun commandsSent(server: FakeServer): List<Map<String, Any?>> = server.requests.flatMap { r ->
        Json.parseObject(r.body)?.list("commands").orEmpty().mapNotNull { Json.asObject(it) }
    }

    private fun chooseMore(popup: AlertPopupActivity, title: String) {
        popup.findViewById<View>(R.id.alert_more).performClick()
        val menu = ShadowPopupMenu.getLatestPopupMenu()
        val item = (0 until menu.menu.size()).map { menu.menu.getItem(it) }.single { it.title.toString() == title }
        shadowOf(menu).onMenuItemClickListener.onMenuItemClick(item)
        ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        ShadowLooper.idleMainLooper() // de knoppen van een dialoog werken via een bericht aan de hoofddraad
    }

    @Test
    fun `Meer - Volgende overslaan gaat naar de server en de keer van 11 uur komt niet`() {
        server().use { server ->
            signIn(server.origin)
            sync(hourly)
            fireAt("2026-11-13T10:00")
            val popup = popupFor(firstId).get()
            popup.findViewById<View>(R.id.alert_more).performClick()
            val menu = ShadowPopupMenu.getLatestPopupMenu()
            assertEquals(listOf("Bewerken", "Volgende overslaan", "Afronden (niet meer herhalen)", "Verwijderen"), (0 until menu.menu.size()).map { menu.menu.getItem(it).title.toString() })

            chooseMore(popup, "Volgende overslaan")
            val command = commandsSent(server).single()
            assertEquals("alert_update", command.text("type"))
            assertEquals(mapOf("id" to "al-hourly1", "skip_until" to "2026-11-13T11:01"), command.obj("args"))
            assertTrue(popup.isFinishing)
            assertNull(notifications.getNotification(firstId, 1))
            assertEquals("2026-11-13T11:01", ReminderStore.load(app).snapshot.alerts.single().skipUntil)
            assertEquals(at("2026-11-13T12:00"), app.getSystemService(AlarmManager::class.java).nextAlarmClock!!.triggerTime)
        }
    }

    @Test
    fun `Meer - Verwijderen gaat naar de server, en dan geen alarmen meer`() {
        server().use { server ->
            signIn(server.origin)
            sync(hourly)
            fireAt("2026-11-13T10:00")
            val popup = popupFor(firstId).get()
            chooseMore(popup, "Verwijderen")
            val command = commandsSent(server).single()
            assertEquals("alert_delete", command.text("type"))
            assertEquals(mapOf("id" to "al-hourly1"), command.obj("args"))
            assertTrue(popup.isFinishing)
            assertTrue(ReminderStore.load(app).snapshot.alerts.isEmpty())
            assertNull(app.getSystemService(AlarmManager::class.java).nextAlarmClock)
            assertEquals(0, notifications.size())
        }
    }

    @Test
    fun `Meer - geen verbinding, dan blijft de pop-up met de reden`() {
        FakeServer { Response(503, """{"error_code":"UNAVAILABLE","error":"even niet"}""") }.use { server ->
            signIn(server.origin)
            sync(hourly)
            fireAt("2026-11-13T10:00")
            val popup = popupFor(firstId).get()
            chooseMore(popup, "Afronden (niet meer herhalen)")
            assertFalse(popup.isFinishing)
            assertTrue(popup.text(R.id.alert_status)!!.startsWith("Niet gelukt"))
            assertNotNull(notifications.getNotification(firstId, 1))
            assertEquals(1, ReminderStore.load(app).snapshot.alerts.size)
        }
    }
}
