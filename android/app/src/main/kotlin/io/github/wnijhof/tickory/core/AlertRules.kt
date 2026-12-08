package io.github.wnijhof.tickory.core

import java.time.DateTimeException
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.YearMonth

/**
 * Een herhaling van een losse herinnering (SPEC 5r): elk uur, elke dag, week, maand of jaar, elke zoveelste; op gekozen weekdagen
 * (ISO, 1 = maandag), op gekozen datums van de maand, of de n-de weekdag van de maand ([nth] 1-4, of -1 voor de laatste).
 */
data class AlertRule(
    val freq: String,
    val interval: Int = 1,
    val byWeekday: List<Int>? = null,
    val byMonthday: List<Int>? = null,
    val nth: Int? = null,
)

/**
 * Een losse herinnering zoals de app hem van de server krijgt (tabel alerts). [repeat] null is eenmalig; [repeatBroken] een regel die
 * de app niet kent of die niet klopt: dan gaat er niets af (zoals op de server). [labels] zijn de namen, voor in de pop-up.
 */
data class AlertInfo(
    val id: String,
    val title: String,
    val description: String,
    val at: String,
    val repeat: AlertRule? = null,
    val repeatBroken: Boolean = false,
    val until: String? = null,
    val advance: Int? = null,
    val skipUntil: String? = null,
    val done: Boolean = false,
    val deleted: Boolean = false,
    val labels: List<String> = emptyList(),
) {
    val isRepeating: Boolean get() = repeat != null || repeatBroken

    /** De kop van de melding: de titel, of anders de eerste regel van de beschrijving (zoals alertHeadline in shared/alerts.js). */
    fun headline(): String = title.trim().ifEmpty { description.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty() }
}

/**
 * Het rekenwerk van shared/alerts.js, precies nagedaan: dezelfde keren voor dezelfde regel (bewaakt met de gevallen in
 * android/app/src/test/resources/alert-vectors.json, die ook de web-app haalt). Alles op de kloktijd: een zwevend tijdstip
 * ('YYYY-MM-DDTHH:MM') wordt een aantal minuten sinds 1970 alsof het UTC is; tijdzones en zomertijd komen pas bij het inplannen
 * (Planner.toEpochMs). Zuivere Kotlin, geen Android.
 */
object AlertRules {
    val FREQS = listOf("hourly", "daily", "weekly", "monthly", "yearly")
    private val NTH = setOf(1, 2, 3, 4, -1)
    private const val MAX_INTERVAL = 999
    const val MAX_ADVANCE = 60 * 24 * 7
    private const val DAY_MIN = 1440L
    private const val GUARD = 5000
    private const val MIN_YEAR = 2000
    private const val MAX_YEAR = 2200
    private val FLOATING = Regex("^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})$")
    private val DAY = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")

    // ---------- lezen ----------

    /** Een herinnering uit het sync-antwoord (of uit alert-vectors.json), of null als hij onbruikbaar is (geen id, geen tijdstip). */
    fun fromJson(o: Map<String, Any?>, labelNames: Map<String, String> = emptyMap()): AlertInfo? {
        val id = o.text("id")?.takeIf { Ids.isSafeId(it) } ?: "vector-alert"
        val at = o.text("at") ?: return null
        val raw = o["repeat"]
        val rule = if (raw == null) null else parseRule(Json.asObject(raw))
        return AlertInfo(
            id = id,
            title = o.text("title").orEmpty(),
            description = o.text("description").orEmpty(),
            at = at,
            repeat = rule,
            repeatBroken = raw != null && rule == null,
            until = o.text("until"),
            advance = o.whole("advance")?.takeIf { it in 1..MAX_ADVANCE.toLong() }?.toInt(),
            skipUntil = o.text("skip_until"),
            done = o.text("done_at") != null,
            deleted = o.flag("is_deleted"),
            labels = (o.list("labels") ?: emptyList()).mapNotNull { labelNames[it as? String] },
        )
    }

    private fun ints(value: Any?): List<Int>? {
        val list = Json.asList(value) ?: return null
        return list.map {
            when (it) {
                is Long -> if (it in -1_000_000L..1_000_000L) it.toInt() else return null
                is Double -> if (it % 1.0 == 0.0 && kotlin.math.abs(it) < 1_000_000) it.toInt() else return null
                else -> return null
            }
        }
    }

    private fun dayList(v: List<Int>?, min: Int, max: Int): Boolean =
        v != null && v.isNotEmpty() && v.size <= max - min + 1 && v.all { it in min..max } && v.toSet().size == v.size

    /** De regel als die precies zo klopt als alertRepeatCheck op de server eist, anders null. */
    fun parseRule(o: Map<String, Any?>?): AlertRule? {
        if (o == null) return null
        if (o.keys.any { it !in setOf("freq", "interval", "byweekday", "bymonthday", "nth") }) return null
        val freq = o.text("freq")?.takeIf { it in FREQS } ?: return null
        val interval = if (o.containsKey("interval")) (o.whole("interval")?.takeIf { it in 1..MAX_INTERVAL.toLong() }?.toInt() ?: return null) else 1
        val days = if (o.containsKey("byweekday")) (ints(o["byweekday"])?.takeIf { dayList(it, 1, 7) } ?: return null) else null
        val dates = if (o.containsKey("bymonthday")) (ints(o["bymonthday"])?.takeIf { dayList(it, 1, 31) } ?: return null) else null
        val nth = if (o.containsKey("nth")) (o.whole("nth")?.toInt()?.takeIf { it in NTH } ?: return null) else null
        if (days != null && freq !in setOf("hourly", "weekly", "monthly")) return null
        if (dates != null && freq != "monthly") return null
        if (freq == "monthly") {
            if (nth != null && (days == null || days.size != 1)) return null
            if (nth == null && days != null) return null
            if (nth != null && dates != null) return null
        } else if (nth != null) {
            return null
        }
        return AlertRule(freq, interval, days, dates, nth)
    }

    // ---------- kloktijd ----------

    /** Zwevend tijdstip naar minuten op de klok (een bestaande datum in 2000-2200), of null. */
    fun clockMinutes(floating: String?): Long? {
        val m = FLOATING.matchEntire(floating ?: return null) ?: return null
        val (y, mo, d, h, mi) = m.destructured
        val year = y.toInt()
        if (year < MIN_YEAR || year > MAX_YEAR || h.toInt() > 23 || mi.toInt() > 59) return null
        val date = try {
            LocalDate.of(year, mo.toInt(), d.toInt())
        } catch (_: DateTimeException) {
            return null
        }
        return date.toEpochDay() * DAY_MIN + h.toInt() * 60 + mi.toInt()
    }

    fun fromClockMinutes(min: Long): String {
        val day = LocalDate.ofEpochDay(Math.floorDiv(min, DAY_MIN))
        val rest = Math.floorMod(min, DAY_MIN)
        return "%04d-%02d-%02dT%02d:%02d".format(java.util.Locale.ROOT, day.year, day.monthValue, day.dayOfMonth, rest / 60, rest % 60)
    }

    fun toLocal(floating: String?): LocalDateTime? {
        val min = clockMinutes(floating) ?: return null
        return LocalDate.ofEpochDay(Math.floorDiv(min, DAY_MIN)).atStartOfDay().plusMinutes(Math.floorMod(min, DAY_MIN))
    }

    fun fromLocal(at: LocalDateTime): String = fromClockMinutes(at.toLocalDate().toEpochDay() * DAY_MIN + at.hour * 60 + at.minute)

    private fun weekdayOf(dayNum: Long): Int = (Math.floorMod(dayNum + 3, 7L) + 1).toInt()
    private fun daysIn(y: Int, mo: Int): Int = YearMonth.of(y, mo).lengthOfMonth()
    private fun dayNumber(y: Int, mo: Int, d: Int): Long = LocalDate.of(y, mo, d).toEpochDay()

    private fun nthWeekday(y: Int, mo: Int, wd: Int, nth: Int): Int {
        if (nth == -1) {
            val last = daysIn(y, mo)
            val back = Math.floorMod(weekdayOf(dayNumber(y, mo, last)) - wd + 7, 7)
            return last - back
        }
        val first = Math.floorMod(wd - weekdayOf(dayNumber(y, mo, 1)) + 7, 7) + 1
        return first + (nth - 1) * 7
    }

    private fun ceilDiv(a: Long, b: Long): Long = if (a <= 0) 0 else (a + b - 1) / b

    /** De eerste keer van de regel op of na [from] (minuten), vanaf het begin [start]; null als er binnen de zoekgrens geen is. */
    private fun firstFrom(start: Long, rule: AlertRule?, from: Long): Long? {
        val f = maxOf(start, from)
        if (rule == null) return if (start >= from) start else null
        val n = rule.interval.coerceAtLeast(1).toLong()
        val tod = Math.floorMod(start, DAY_MIN)
        val startDay = Math.floorDiv(start, DAY_MIN)
        val s = LocalDate.ofEpochDay(startDay)
        when (rule.freq) {
            "hourly", "daily" -> {
                val step = (if (rule.freq == "hourly") 60L else DAY_MIN) * n
                var k = ceilDiv(f - start, step)
                val days = if (rule.freq == "hourly") rule.byWeekday?.toSet() else null
                repeat(GUARD) {
                    val t = start + k * step
                    if (days == null || weekdayOf(Math.floorDiv(t, DAY_MIN)) in days) return t
                    k++
                }
                return null
            }
            "weekly" -> {
                val wanted = rule.byWeekday?.toSet()
                if (wanted == null) {
                    val step = 7 * DAY_MIN * n
                    return start + ceilDiv(f - start, step) * step
                }
                val firstMonday = startDay - (weekdayOf(startDay) - 1)
                var day = Math.floorDiv(f, DAY_MIN)
                if (day * DAY_MIN + tod < f) day += 1
                var i = 0
                while (i < GUARD) {
                    val week = Math.floorDiv(day - firstMonday, 7L)
                    if (week % n != 0L) {
                        // spring naar de eerste week die meedoet (elke n-de week, geteld vanaf de week van het begin)
                        day = firstMonday + (week + n - (week % n)) * 7 - 1
                    } else if (weekdayOf(day) in wanted) {
                        return day * DAY_MIN + tod
                    }
                    i++
                    day++
                }
                return null
            }
            "monthly", "yearly" -> {
                val months = if (rule.freq == "yearly") 12 * n else n
                val base = s.year * 12L + (s.monthValue - 1)
                val fd = LocalDate.ofEpochDay(Math.floorDiv(f, DAY_MIN))
                var k = maxOf(0L, Math.floorDiv((fd.year * 12L + (fd.monthValue - 1)) - base, months) - 1)
                repeat(GUARD) {
                    val idx = base + k * months
                    val y = Math.floorDiv(idx, 12L).toInt()
                    val mo = Math.floorMod(idx, 12L).toInt() + 1
                    if (y > MAX_YEAR + 1) return null
                    val candidates = when {
                        rule.freq == "yearly" || (rule.byMonthday == null && rule.nth == null) -> listOf(minOf(s.dayOfMonth, daysIn(y, mo)))
                        rule.byMonthday != null -> rule.byMonthday.sorted().filter { it <= daysIn(y, mo) }
                        else -> listOf(nthWeekday(y, mo, rule.byWeekday!![0], rule.nth!!))
                    }
                    for (d in candidates) {
                        val t = dayNumber(y, mo, d) * DAY_MIN + tod
                        if (t >= f) return t
                    }
                    k++
                }
                return null
            }
            else -> return null
        }
    }

    private fun untilMinutes(until: String?): Long? {
        val m = DAY.matchEntire(until ?: return null) ?: return null
        val (y, mo, d) = m.destructured
        if (y.toInt() < MIN_YEAR || y.toInt() > MAX_YEAR) return null
        val date = try {
            LocalDate.of(y.toInt(), mo.toInt(), d.toInt())
        } catch (_: DateTimeException) {
            return null
        }
        return (date.toEpochDay() + 1) * DAY_MIN - 1 // tot en met die dag
    }

    // ---------- de keren ----------

    /** De eerste keer op of na [from] (zwevend), met overslaan en de einddatum erbij; null als er geen meer is. Klaar telt hier niet. */
    fun nextAt(alert: AlertInfo, from: String): String? {
        if (alert.repeatBroken) return null
        val start = clockMinutes(alert.at) ?: return null
        val f = clockMinutes(from) ?: return null
        val skip = clockMinutes(alert.skipUntil)
        val t = firstFrom(start, alert.repeat, if (skip != null) maxOf(f, skip) else f) ?: return null
        if (alert.repeat != null) {
            val end = untilMinutes(alert.until)
            if (end != null && t > end) return null
        }
        return fromClockMinutes(t)
    }

    /** De keren vanaf [from] tot en met [to] (zwevend), hooguit [max]. */
    fun times(alert: AlertInfo, from: String, to: String, max: Int = 50): List<String> {
        val end = clockMinutes(to) ?: return emptyList()
        val out = ArrayList<String>()
        var next: String? = from
        while (out.size < max && next != null) {
            val at = nextAt(alert, next) ?: break
            val m = clockMinutes(at)!!
            if (m > end) break
            out.add(at)
            next = fromClockMinutes(m + 1)
        }
        return out
    }

    /** De keer na [at] (zwevend), of null: voor "Volgende overslaan". */
    fun after(alert: AlertInfo, at: String): String? = clockMinutes(at)?.let { nextAt(alert, fromClockMinutes(it + 1)) }

    /** Het moment van de vooraankondiging bij een keer: [advance] minuten eerder. */
    fun advanceAt(at: String, advance: Int): String? = if (advance <= 0) null else clockMinutes(at)?.let { fromClockMinutes(it - advance) }
}
