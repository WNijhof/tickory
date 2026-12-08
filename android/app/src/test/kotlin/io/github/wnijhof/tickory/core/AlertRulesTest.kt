package io.github.wnijhof.tickory.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Het rekenwerk van losse herinneringen op Android doet precies wat shared/alerts.js doet: dezelfde keren voor dezelfde regel,
 * dezelfde teksten. alert-vectors.json is met de hand nagerekend (shared/alerts.test.js eist dezelfde uitkomsten); alert-random.json
 * komt uit scripts/alert-vectors.ts (500 willekeurige regels, uitgerekend door de web-app).
 */
class AlertRulesTest {
    private fun resource(name: String): Map<String, Any?> = Json.parseObject(javaClass.classLoader!!.getResource(name)!!.readText())!!
    private val vectors = resource("alert-vectors.json")
    private val random = resource("alert-random.json")

    private fun alertOf(o: Map<String, Any?>): AlertInfo = AlertRules.fromJson(o)!!

    private fun check(cases: List<Map<String, Any?>>, defaultMax: Int): Int {
        val wrong = ArrayList<String>()
        for (c in cases) {
            val alert = alertOf(Json.asObject(c["alert"])!!)
            val max = c.whole("max")?.toInt() ?: defaultMax
            val want = c.list("expect")!!.map { it as String }
            val got = AlertRules.times(alert, c.text("from")!!, "2200-12-31T23:59", max)
            if (got != want) wrong.add("${c.text("name") ?: Json.stringify(c["alert"])} vanaf ${c.text("from")}:\n  verwacht $want\n  gekregen $got")
        }
        assertTrue("${wrong.size} van ${cases.size} verschillen met de web-app:\n" + wrong.take(15).joinToString("\n"), wrong.isEmpty())
        return cases.size
    }

    @Test
    fun `de nagerekende gevallen - precies dezelfde keren als de web-app`() {
        val cases = vectors.list("cases")!!.map { Json.asObject(it)!! }
        assertTrue(check(cases, 50) >= 25)
    }

    @Test
    fun `500 willekeurige regels uit de web-app - precies dezelfde keren`() {
        val cases = random.list("cases")!!.map { Json.asObject(it)!! }
        assertEquals(500, check(cases, 6))
    }

    @Test
    fun `de herhaling en een duur in woorden - dezelfde teksten als de web-app`() {
        for (d in vectors.list("descriptions")!!.map { Json.asObject(it)!! }) {
            val alert = alertOf(Json.asObject(d["alert"])!!)
            assertEquals(Json.stringify(d["alert"]), d.text("nl"), AlertReminders.describe(alert, Lang.NL))
            assertEquals(Json.stringify(d["alert"]), d.text("en"), AlertReminders.describe(alert, Lang.EN))
        }
        for (d in vectors.list("durations")!!.map { Json.asObject(it)!! }) {
            val minutes = d.whole("minutes")!!.toInt()
            assertEquals(d.text("nl"), AlertReminders.duration(minutes, Lang.NL))
            assertEquals(d.text("en"), AlertReminders.duration(minutes, Lang.EN))
        }
        assertEquals(listOf(5, 10, 15, 30, 45, 60, 120, 180, 360, 1440), AlertReminders.SNOOZE_CHOICES)
    }

    private fun rule(json: String): AlertRule? = AlertRules.parseRule(Json.parseObject(json))

    @Test
    fun `een regel - alleen wat de server ook goedkeurt`() {
        assertEquals(AlertRule("daily"), rule("""{"freq":"daily"}"""))
        assertEquals(AlertRule("weekly", 2, listOf(2, 4)), rule("""{"freq":"weekly","interval":2,"byweekday":[2,4]}"""))
        assertEquals(AlertRule("monthly", 1, listOf(2), null, -1), rule("""{"freq":"monthly","nth":-1,"byweekday":[2]}"""))
        assertEquals(AlertRule("monthly", 1, null, listOf(1, 31)), rule("""{"freq":"monthly","bymonthday":[1,31]}"""))
        assertEquals(AlertRule("hourly", 3, listOf(1, 2, 3, 4, 5)), rule("""{"freq":"hourly","interval":3.0,"byweekday":[1,2,3,4,5]}"""))
        for (bad in listOf(
            """{"freq":"minutely"}""", """{"freq":"daily","interval":0}""", """{"freq":"daily","interval":1000}""",
            """{"freq":"daily","interval":1.5}""", """{"freq":"daily","byweekday":[1]}""", """{"freq":"weekly","byweekday":[]}""",
            """{"freq":"weekly","byweekday":[8]}""", """{"freq":"weekly","byweekday":[1,1]}""", """{"freq":"weekly","bymonthday":[1]}""",
            """{"freq":"monthly","nth":2}""", """{"freq":"monthly","nth":5,"byweekday":[1]}""", """{"freq":"monthly","byweekday":[1]}""",
            """{"freq":"monthly","nth":1,"byweekday":[1,2]}""", """{"freq":"monthly","nth":1,"byweekday":[1],"bymonthday":[3]}""",
            """{"freq":"monthly","bymonthday":[32]}""", """{"freq":"yearly","nth":1}""", """{"freq":"daily","kleur":"rood"}""", """{}""",
        )) {
            assertNull(bad, rule(bad))
        }
    }

    @Test
    fun `een kapotte regel gaat nooit af, en een herinnering zonder tijdstip wordt overgeslagen`() {
        val broken = AlertRules.fromJson(mapOf("id" to "a1", "at" to "2026-12-08T09:00", "repeat" to mapOf("freq" to "minutely")))!!
        assertTrue(broken.repeatBroken)
        assertTrue(broken.isRepeating)
        assertNull(AlertRules.nextAt(broken, "2026-12-01T00:00"))
        assertNull(AlertRules.fromJson(mapOf("id" to "a2", "title" to "zonder tijd")))
        assertNull(AlertRules.nextAt(AlertInfo("a3", "", "", "2026-02-30T09:00"), "2026-01-01T00:00"))
    }

    @Test
    fun `klokminuten heen en terug, en ongeldige tijdstippen`() {
        for (s in listOf("2000-01-01T00:00", "2024-02-29T23:59", "2026-12-08T09:30", "2200-12-31T23:59")) {
            assertEquals(s, AlertRules.fromClockMinutes(AlertRules.clockMinutes(s)!!))
        }
        for (bad in listOf(null, "", "2026-12-08", "2026-12-08T24:00", "2026-12-08T09:60", "2026-02-29T09:00", "1999-12-31T23:59", "2201-01-01T00:00", "2026-12-08T09:00:00")) {
            assertNull(bad, AlertRules.clockMinutes(bad))
        }
        assertEquals(AlertRules.clockMinutes("2026-12-08T09:00")!! - 15, AlertRules.clockMinutes(AlertRules.advanceAt("2026-12-08T09:00", 15)))
        assertNull(AlertRules.advanceAt("2026-12-08T09:00", 0))
    }

    @Test
    fun `overslaan, einddatum en de keer erna`() {
        val daily = AlertInfo("a", "Pillen", "", "2026-12-01T08:00", AlertRule("daily"))
        assertEquals("2026-12-09T08:00", AlertRules.nextAt(daily, "2026-12-08T08:01"))
        assertEquals("2026-12-08T08:00", AlertRules.nextAt(daily, "2026-12-08T08:00"))
        assertEquals("2026-12-11T08:00", AlertRules.nextAt(daily.copy(skipUntil = "2026-12-10T08:01"), "2026-12-08T00:00"))
        assertNull(AlertRules.nextAt(daily.copy(until = "2026-12-08"), "2026-12-08T08:01"))
        assertEquals("2026-12-08T08:00", AlertRules.nextAt(daily.copy(until = "2026-12-08"), "2026-12-08T07:00"))
        assertEquals("2026-12-09T08:00", AlertRules.after(daily, "2026-12-08T08:00"))
        // een einddatum geldt alleen bij een herhaling
        assertEquals("2026-12-10T09:00", AlertRules.nextAt(AlertInfo("b", "", "", "2026-12-10T09:00", until = "2026-12-01"), "2026-12-08T00:00"))
        // klaar telt hier niet mee (dat beslist de planner)
        assertNotNull(AlertRules.nextAt(daily.copy(done = true), "2026-12-08T00:00"))
    }

    @Test
    fun `de kop - titel, anders de eerste regel van de beschrijving`() {
        assertEquals("Bellen", AlertInfo("a", "  Bellen ", "x", "2026-12-08T09:00").headline())
        assertEquals("Eerste regel", AlertInfo("a", " ", "\n  Eerste regel \nTweede", "2026-12-08T09:00").headline())
        assertEquals("", AlertInfo("a", "", "", "2026-12-08T09:00").headline())
        assertFalse(AlertInfo("a", "", "", "2026-12-08T09:00").isRepeating)
    }
}
