package io.github.wnijhof.tickory.core

import io.github.wnijhof.tickory.core.FakeServer.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * Losse herinneringen op het toestel (SPEC 5r): van regel naar alarmen (AlertReminders.expand via ReminderLogic.replan), het inlezen
 * uit het sync-antwoord, bewaren op het toestel, en dat ze ook zonder verbinding blijven doorlopen.
 */
class AlertRemindersTest {
    private val amsterdam = ZoneId.of("Europe/Amsterdam")
    private val minute = 60_000L
    private val hour = 60 * minute

    private fun ms(local: String): Long = LocalDateTime.parse(local).atZone(amsterdam).toInstant().toEpochMilli()

    private val hourly = AlertInfo("al-hourly1", "Water drinken", "Een groot glas", "2026-12-08T09:00", AlertRule("hourly"))
    private val once = AlertInfo("al-once0001", "Tandarts", "", "2026-12-08T14:30", advance = 15)

    private fun state(vararg alerts: AlertInfo, tasks: List<TaskInfo> = emptyList(), reminders: List<ReminderInfo> = emptyList()) =
        ReminderLogic.onSynced(ReminderState(), SyncSnapshot(tasks, reminders, emptyList(), alerts.toList())).first

    @Test
    fun `id's - de keer zit erin, met een a voor de vooraankondiging, en blijven binnen 64 tekens`() {
        val id = AlertReminders.reminderIdFor("al-once0001", "2026-12-08T14:30", false)
        assertEquals("alert_al-once0001_202612081430", id)
        assertEquals("alert_al-once0001_202612081430a", AlertReminders.reminderIdFor("al-once0001", "2026-12-08T14:30", true))
        assertEquals("2026-12-08T14:30", AlertReminders.occurrenceOf(id))
        assertEquals("2026-12-08T14:30", AlertReminders.occurrenceOf(id + "a"))
        assertTrue(AlertReminders.isAdvance(id + "a"))
        assertFalse(AlertReminders.isAdvance(id))
        assertNull(AlertReminders.occurrenceOf("alert_x_202602301430"))
        assertTrue(AlertReminders.isAlert("alert_x"))
        assertFalse(AlertReminders.isAlert("note_x"))
        assertFalse(AlertReminders.isAlert(null))
        assertEquals("al-once0001", AlertReminders.alertId(AlertReminders.taskIdFor("al-once0001")))
        // een id van de server tot 44 tekens past (de herinnering-id blijft binnen de 64 van Ids.isSafeId); langer slaat de app over
        val longest = AlertReminders.reminderIdFor("x".repeat(44), "2026-12-08T14:30", true)
        assertTrue(Ids.isSafeId(longest))
        assertEquals(64, longest.length)
        assertFalse(Ids.isSafeId(AlertReminders.reminderIdFor("x".repeat(45), "2026-12-08T14:30", true)))
    }

    @Test
    fun `elk uur - de keren tot een maand vooruit, hooguit twaalf, en een gemiste van het laatste uur`() {
        val (tasks, reminders) = AlertReminders.expand(listOf(hourly), LocalDateTime.parse("2026-12-08T11:30"))
        assertEquals(listOf(TaskInfo("alert_al-hourly1", "Water drinken", null)), tasks)
        assertEquals(AlertReminders.MAX_AHEAD, reminders.size)
        assertEquals("2026-12-08T11:00", reminders.first().due)
        assertEquals("2026-12-08T22:00", reminders.last().due)
        assertTrue(reminders.all { it.type == "absolute" && it.taskId == "alert_al-hourly1" })
    }

    @Test
    fun `eenmalig met een vooraankondiging - twee alarmen, de vooraankondiging een kwartier eerder`() {
        val (_, reminders) = AlertReminders.expand(listOf(once), LocalDateTime.parse("2026-12-08T10:00"))
        assertEquals(
            listOf(
                ReminderInfo("alert_al-once0001_202612081430", "alert_al-once0001", "absolute", null, "2026-12-08T14:30"),
                ReminderInfo("alert_al-once0001_202612081430a", "alert_al-once0001", "absolute", null, "2026-12-08T14:15"),
            ),
            reminders,
        )
        // om 15:20 is de vooraankondiging (14:15) meer dan een uur geleden; de keer zelf (14:30) valt nog in het laatste uur
        val later = AlertReminders.expand(listOf(once), LocalDateTime.parse("2026-12-08T15:20")).second
        assertEquals(listOf("alert_al-once0001_202612081430"), later.map { it.id })
        assertTrue(AlertReminders.expand(listOf(once), LocalDateTime.parse("2026-12-08T16:00")).second.isEmpty())
    }

    @Test
    fun `klaar, verwijderd, voorbij de einddatum of een kapotte regel - geen alarmen`() {
        val now = LocalDateTime.parse("2026-12-08T10:00")
        for (a in listOf(
            hourly.copy(done = true), hourly.copy(deleted = true), hourly.copy(until = "2026-12-07"),
            hourly.copy(repeat = null, repeatBroken = true), once.copy(at = "2026-11-01T09:00"),
        )) {
            assertTrue(a.toString(), AlertReminders.expand(listOf(a), now).second.isEmpty())
            assertTrue(a.toString(), AlertReminders.expand(listOf(a), now).first.isEmpty())
        }
    }

    @Test
    fun `planronde - een alarm per keer, afgaan op tijd, en na het alarm staat de volgende klaar (ook zonder verversing)`() {
        val start = ReminderLogic.replan(state(hourly), ms("2026-12-08T08:30"), amsterdam)
        assertTrue(start.fireNow.isEmpty())
        assertEquals("alert_al-hourly1_202612080900", start.schedule.first().reminderId)
        assertEquals(ms("2026-12-08T09:00"), start.schedule.first().triggerAtMs)
        assertEquals("Water drinken", start.schedule.first().title)

        // het alarm van 09:00 gaat af
        val fired = ReminderLogic.replan(start.state, ms("2026-12-08T09:00"), amsterdam)
        assertEquals(listOf("alert_al-hourly1_202612080900"), fired.fireNow.map { it.reminderId })
        assertEquals("alert_al-hourly1_202612081000", fired.schedule.first().reminderId)

        // nog een planronde op hetzelfde moment: niet nog een keer
        val again = ReminderLogic.replan(fired.state, ms("2026-12-08T09:00") + 5_000, amsterdam)
        assertTrue(again.fireNow.isEmpty())

        // een dag later, nog steeds geen verbinding gehad: gewoon door (de gemiste van een dag geleden komen niet meer)
        val nextDay = ReminderLogic.replan(again.state, ms("2026-12-09T15:00"), amsterdam)
        assertEquals(listOf("alert_al-hourly1_202612091500"), nextDay.fireNow.map { it.reminderId })
        assertEquals("alert_al-hourly1_202612091600", nextDay.schedule.first().reminderId)
    }

    @Test
    fun `toestel stond uit - van een gemiste herinnering alleen de nieuwste melding`() {
        val withAdvance = hourly.copy(advance = 20)
        val st = ReminderLogic.replan(state(withAdvance, once), ms("2026-12-08T07:00"), amsterdam).state
        // het toestel gaat om 09:50 weer aan: de keer van 09:00 en de vooraankondiging van 10:00 (09:40) zijn gemist; de nieuwste komt
        val back = ReminderLogic.replan(st, ms("2026-12-08T09:50"), amsterdam)
        assertEquals(listOf("alert_al-hourly1_202612081000a"), back.fireNow.map { it.reminderId })
        // om 14:40: de vooraankondiging (14:15) en de keer zelf (14:30) van de tandarts gemist: alleen de keer zelf
        val dentist = ReminderLogic.replan(st, ms("2026-12-08T14:40"), amsterdam)
        assertEquals(listOf("alert_al-hourly1_202612081500a", "alert_al-once0001_202612081430"), dentist.fireNow.map { it.reminderId }.sorted())
        // en wat niet getoond is, komt ook later niet meer
        assertTrue(ReminderLogic.replan(back.state, ms("2026-12-08T09:55"), amsterdam).fireNow.isEmpty())
        // alleen een vooraankondiging gemist: die komt wel
        val pre = ReminderLogic.replan(st, ms("2026-12-08T14:16"), amsterdam)
        assertTrue(pre.fireNow.map { it.reminderId }.contains("alert_al-once0001_202612081430a"))
    }

    @Test
    fun `zomertijd - de kloktijd blijft gelijk`() {
        val daily = AlertInfo("al-daily01", "Ochtend", "", "2027-03-27T09:00", AlertRule("daily"))
        val plan = ReminderLogic.replan(state(daily), ms("2027-03-27T10:00"), amsterdam)
        val sunday = plan.schedule.first { it.reminderId.endsWith("202703280900") }
        assertEquals(Instant.parse("2027-03-28T07:00:00Z").toEpochMilli(), sunday.triggerAtMs) // 09:00 zomertijd = 07:00 UTC
    }

    @Test
    fun `verversing - een herinnering die op een ander apparaat klaar is of weg, verdwijnt met haar uitstel`() {
        val planned = ReminderLogic.replan(state(hourly), ms("2026-12-08T09:00"), amsterdam)
        val fired = planned.fireNow.single()
        val (snoozedState, _) = ReminderLogic.snooze(planned.state, fired, ms("2026-12-08T09:01"), 10 * minute)
        assertEquals(setOf("alert_al-hourly1"), snoozedState.snapshot.activeTaskIds())

        val (afterDone, dropped) = ReminderLogic.onSynced(snoozedState, SyncSnapshot(emptyList(), emptyList(), emptyList(), listOf(hourly.copy(done = true))))
        assertEquals(setOf(fired.reminderId), dropped)
        assertTrue(afterDone.snapshot.alerts.isEmpty())
        val outcome = ReminderLogic.replan(afterDone, ms("2026-12-08T09:30"), amsterdam)
        assertTrue(outcome.schedule.isEmpty())
        assertEquals(planned.state.scheduled.keys, outcome.cancel)
    }

    @Test
    fun `sluimeren - de melding komt terug op het gekozen moment`() {
        val planned = ReminderLogic.replan(state(once), ms("2026-12-08T14:30"), amsterdam)
        val fired = planned.fireNow.single { !AlertReminders.isAdvance(it.reminderId) }
        val (snoozed, s) = ReminderLogic.snooze(planned.state, fired, ms("2026-12-08T14:31"), 45 * minute)
        assertEquals(ms("2026-12-08T15:16"), s.fireAtMs)
        val back = ReminderLogic.replan(snoozed, ms("2026-12-08T15:16"), amsterdam)
        assertEquals(listOf(fired.reminderId), back.snoozeFireNow.map { it.reminderId })
    }

    @Test
    fun `met taken samen - lokaal afvinken laat plaatsen en herinneringen staan`() {
        val place = PlaceInfo("pl-0001", "Thuis", 52.0, 5.0, 100)
        val start = ReminderLogic.onSynced(
            ReminderState(),
            SyncSnapshot(
                listOf(TaskInfo("task-0001", "Bellen", "2026-12-08T15:00"), TaskInfo("task-0002", "Brood", null)),
                listOf(
                    ReminderInfo("rem-00001", "task-0001", "relative", 0, null),
                    ReminderInfo("rem-00002", "task-0002", GeoReminders.TYPE, null, null, placeId = "pl-0001", trigger = "enter"),
                ),
                listOf(place),
                listOf(hourly),
            ),
        ).first
        val (after, _) = ReminderLogic.completedLocally(start, setOf("task-0001"))
        assertEquals(listOf(place), after.snapshot.places)
        assertEquals(listOf(hourly), after.snapshot.alerts)
        assertTrue(after.snapshot.tasks.first { it.id == "task-0001" }.checked)
    }

    @Test
    fun `bewaren op het toestel - heen en terug precies gelijk`() {
        val all = listOf(
            hourly.copy(labels = listOf("gezondheid", "thuis"), until = "2027-01-31", skipUntil = "2026-12-08T12:01"),
            once,
            AlertInfo("al-weekly1", "", "Vuilnis buiten", "2026-12-01T19:00", AlertRule("weekly", 2, listOf(1, 4))),
            AlertInfo("al-month01", "Huur", "", "2026-12-01T09:00", AlertRule("monthly", 1, listOf(5), null, -1)),
            AlertInfo("al-month02", "Facturen", "", "2026-12-01T09:00", AlertRule("monthly", 3, null, listOf(1, 15))),
            AlertInfo("al-broken1", "?", "", "2026-12-01T09:00", null, repeatBroken = true),
        )
        val st = state(*all.toTypedArray())
        val restored = StateCodec.decode(StateCodec.encode(st))
        assertEquals(all, restored.snapshot.alerts)
        assertEquals(st, restored)
    }

    @Test
    fun `uit het sync-antwoord - alleen eigen, levende herinneringen, met labelnamen`() {
        val body = """
            {"me":{"id":"user-anna"},"tasks":[],"reminders":[],
             "labels":[{"id":"lab-1","name":"gezondheid"},{"id":"lab-2","name":"weg","is_deleted":true}],
             "alerts":[
               {"id":"al-1","owner_id":"user-anna","title":"Pillen","description":"Twee","at":"2026-12-08T08:00","repeat":{"freq":"daily"},
                "until":null,"advance":10,"skip_until":null,"done_at":null,"labels":["lab-1","lab-2","lab-x"],"is_deleted":false},
               {"id":"al-2","owner_id":"user-bram","title":"Niet van mij","at":"2026-12-08T08:00"},
               {"id":"al-3","owner_id":"user-anna","title":"Klaar","at":"2026-12-08T08:00","done_at":"2026-12-07T10:00:00.000Z"},
               {"id":"al-4","owner_id":"user-anna","title":"Weg","at":"2026-12-08T08:00","is_deleted":true},
               {"id":"al 5","owner_id":"user-anna","title":"Rare id","at":"2026-12-08T08:00"},
               {"id":"al-6","owner_id":"user-anna","title":"Kapot","at":"2026-12-08T08:00","repeat":{"freq":"secondly"}},
               {"id":"al-7","owner_id":"user-anna","title":"Geen tijd"}
             ]}
        """.trimIndent()
        val snapshot = SyncParser.parseSnapshot(body)!!
        val trimmed = snapshot.trimmed()
        assertEquals(listOf("al-1", "al-6"), trimmed.alerts.map { it.id })
        val pills = trimmed.alerts.first()
        assertEquals(AlertInfo("al-1", "Pillen", "Twee", "2026-12-08T08:00", AlertRule("daily"), advance = 10, labels = listOf("gezondheid")), pills)
        assertTrue(trimmed.alerts[1].repeatBroken)
        assertEquals(setOf("alert_al-1", "alert_al-6"), trimmed.activeTaskIds())
        // een oudere server zonder herinneringen: gewoon geen
        assertTrue(SyncParser.parseSnapshot("""{"tasks":[],"reminders":[]}""")!!.alerts.isEmpty())
    }

    @Test
    fun `ophalen - een server zonder losse herinneringen weigert alerts, dan hetzelfde zonder, en de rest blijft`() {
        FakeServer { request ->
            val types = Json.parseObject(request.body)!!.list("resource_types")!!
            if (types.contains("alerts")) Response(400, """{"error_code":"INVALID_REQUEST","error":"onbekend resourcetype \"alerts\""}""")
            else Response(200, """{"sync_token":"9","me":{"id":"user-anna"},"tasks":[],"reminders":[],"projects":[],"places":[],"notifications":[],"notes":[]}""")
        }.use { server ->
            val result = ApiClient(server.origin, 5_000, 5_000).fetchSnapshot("tky_test")
            assertTrue("$result", result is FetchResult.Ok)
            assertEquals(2, server.requests.size)
            val second = Json.parseObject(server.requests[1].body)!!.list("resource_types")!!
            assertTrue(second.containsAll(listOf("places", "notifications", "settings", "comments", "notes", "filters")))
            assertFalse(second.contains("alerts"))
        }
    }

    @Test
    fun `een tik op de melding opent de herinnering in de app`() {
        assertEquals("alert=al-1", DeepLink.task("alert_al-1"))
        assertEquals("view=alerts", DeepLink.view(DeepLink.VIEW_ALERTS))
        assertEquals("task=t-1", DeepLink.task("t-1"))
    }
}
