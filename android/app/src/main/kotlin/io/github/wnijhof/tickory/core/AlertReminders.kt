package io.github.wnijhof.tickory.core

import java.time.LocalDateTime

/**
 * Losse herinneringen op het toestel (SPEC 5r). De app plant ze zoals notities: een "taak" `alert_<id>` zonder datum met per keer een
 * herinnering van het type "absolute". Anders dan bij notities rekent de app de keren uit bij elke planronde (ReminderLogic.replan),
 * vanuit de regel die bij de laatste verversing is bewaard: zo blijft ook een herinnering van elk uur doorgaan als het toestel dagen
 * geen verbinding heeft, en komt de volgende keer vanzelf na elk alarm.
 *
 * Een herinnering-id is `alert_<id>_<JJJJMMDDHHMM>` voor de keer zelf en met een "a" erachter voor de vooraankondiging; het tijdstip
 * in de id is altijd dat van de keer (ook bij de vooraankondiging), zodat de pop-up weet over welke keer het gaat. Met een id van 40
 * tekens blijft dat binnen de 64 van [Ids.isSafeId].
 */
object AlertReminders {
    const val PREFIX = "alert_"

    /** Zoveel keren per herinnering vooruit plannen, en niet verder dan zoveel dagen (een planronde volgt op elk alarm). */
    const val MAX_AHEAD = 12
    const val DAYS_AHEAD = 31L

    /** De keuzes bij sluimeren (gelijk aan ALERT_SNOOZE_CHOICES in shared/alerts.js): 5-45 minuten, 1, 2, 3 en 6 uur, en een dag. */
    val SNOOZE_CHOICES = listOf(5, 10, 15, 30, 45, 60, 120, 180, 360, 1440)

    fun isAlert(taskId: String?): Boolean = taskId != null && taskId.startsWith(PREFIX)

    fun alertId(taskId: String): String = taskId.removePrefix(PREFIX)

    fun taskIdFor(alertId: String): String = PREFIX + alertId

    fun reminderIdFor(alertId: String, floating: String, advance: Boolean): String =
        PREFIX + alertId + "_" + floating.filter(Char::isDigit) + (if (advance) "a" else "")

    /** Is dit de vooraankondiging (en niet de keer zelf)? */
    fun isAdvance(reminderId: String): Boolean = isAlert(reminderId) && reminderId.endsWith("a")

    /** De keer waar een herinnering-id bij hoort, zwevend ("2026-12-08T09:00"), of null. */
    fun occurrenceOf(reminderId: String): String? {
        val digits = reminderId.removeSuffix("a").substringAfterLast('_')
        if (digits.length != 12 || !digits.all(Char::isDigit)) return null
        val floating = "${digits.substring(0, 4)}-${digits.substring(4, 6)}-${digits.substring(6, 8)}T${digits.substring(8, 10)}:${digits.substring(10, 12)}"
        return floating.takeIf { AlertRules.clockMinutes(it) != null }
    }

    /**
     * De keren van alle herinneringen die nog lopen, van een uur geleden (wat net gemist is, komt nog) tot [DAYS_AHEAD] dagen vooruit,
     * als "taken" en herinneringen voor de Planner. Een vooraankondiging valt [AlertInfo.advance] minuten vóór haar keer.
     */
    fun expand(alerts: List<AlertInfo>, now: LocalDateTime): Pair<List<TaskInfo>, List<ReminderInfo>> {
        val tasks = ArrayList<TaskInfo>()
        val reminders = ArrayList<ReminderInfo>()
        val from = AlertRules.fromLocal(now.minusHours(1))
        val to = AlertRules.fromLocal(now.plusDays(DAYS_AHEAD))
        val fromMin = AlertRules.clockMinutes(from) ?: return tasks to reminders
        val toMin = AlertRules.clockMinutes(to) ?: return tasks to reminders
        for (a in alerts) {
            if (a.deleted || a.done || !Ids.isSafeId(reminderIdFor(a.id, "2000-01-01T00:00", true))) continue
            val taskId = taskIdFor(a.id)
            val own = ArrayList<ReminderInfo>()
            for (at in AlertRules.times(a, from, to, MAX_AHEAD)) own.add(ReminderInfo(reminderIdFor(a.id, at, false), taskId, "absolute", null, at))
            val advance = a.advance
            if (advance != null && advance > 0) {
                // de keren waarvan de vooraankondiging in het venster valt
                val keren = AlertRules.times(a, AlertRules.fromClockMinutes(fromMin + advance), AlertRules.fromClockMinutes(toMin + advance), MAX_AHEAD)
                for (at in keren) {
                    val pre = AlertRules.advanceAt(at, advance) ?: continue
                    own.add(ReminderInfo(reminderIdFor(a.id, at, true), taskId, "absolute", null, pre))
                }
            }
            if (own.isEmpty()) continue
            tasks.add(TaskInfo(taskId, SyncParser.cleanTitle(a.headline()), due = null))
            reminders.addAll(own)
        }
        return tasks to reminders
    }

    // ---------- teksten (gelijk aan describeRepeat in shared/alerts.js; bewaakt met alert-vectors.json) ----------

    private val DAYS_NL = listOf("ma", "di", "wo", "do", "vr", "za", "zo")
    private val DAYS_EN = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
    private val DAYS_LONG_NL = listOf("maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag")
    private val DAYS_LONG_EN = listOf("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
    private val MONTHS_NL = listOf("januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december")
    private val MONTHS_EN = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")

    private fun ordinal(n: Int, lang: Lang): String {
        if (lang == Lang.NL) return "${n}e"
        val suffix = if (n % 100 in 11..13) "th" else when (n % 10) { 1 -> "st"; 2 -> "nd"; 3 -> "rd"; else -> "th" }
        return "$n$suffix"
    }

    private fun joinAnd(items: List<String>, lang: Lang): String =
        if (items.size <= 1) items.joinToString("") else items.dropLast(1).joinToString(", ") + (if (lang == Lang.NL) " en " else " and ") + items.last()

    private fun days(list: List<Int>, lang: Lang): String {
        val sorted = list.sorted()
        if (sorted == listOf(1, 2, 3, 4, 5)) return if (lang == Lang.NL) "op werkdagen" else "on weekdays"
        if (sorted == listOf(6, 7)) return if (lang == Lang.NL) "in het weekend" else "on weekends"
        val names = sorted.map { (if (lang == Lang.NL) DAYS_NL else DAYS_EN)[it - 1] }
        return (if (lang == Lang.NL) "op " else "on ") + names.joinToString(", ")
    }

    /** "Elke 2 weken op di, do", "Every month on the second Tuesday", "Eenmalig"; een regel die niet klopt: "Herhaalt". */
    fun describe(alert: AlertInfo, lang: Lang): String = if (alert.repeatBroken) base(lang) else describe(alert.repeat, alert.at, lang)

    /** Zoals hierboven, voor een regel en een begin [at] (voor de dag van de maand en van het jaar). */
    fun describe(rule: AlertRule?, at: String, lang: Lang): String {
        val nl = lang == Lang.NL
        if (rule == null) return if (nl) "Eenmalig" else "Once"
        val n = rule.interval
        val start = AlertRules.toLocal(at)
        return when (rule.freq) {
            "hourly" -> {
                val base = if (nl) (if (n == 1) "Elk uur" else "Elke $n uur") else (if (n == 1) "Every hour" else "Every $n hours")
                if (rule.byWeekday != null) "$base, ${days(rule.byWeekday, lang)}" else base
            }
            "daily" -> if (nl) (if (n == 1) "Elke dag" else "Elke $n dagen") else (if (n == 1) "Every day" else "Every $n days")
            "weekly" -> {
                val base = if (nl) (if (n == 1) "Elke week" else "Elke $n weken") else (if (n == 1) "Every week" else "Every $n weeks")
                if (rule.byWeekday != null) "$base ${days(rule.byWeekday, lang)}" else base
            }
            "monthly" -> {
                val base = if (nl) (if (n == 1) "Elke maand" else "Elke $n maanden") else (if (n == 1) "Every month" else "Every $n months")
                when {
                    rule.nth != null -> {
                        val which = if (nl) listOf("eerste", "tweede", "derde", "vierde") else listOf("first", "second", "third", "fourth")
                        val word = if (rule.nth == -1) (if (nl) "laatste" else "last") else which[rule.nth - 1]
                        val day = (if (nl) DAYS_LONG_NL else DAYS_LONG_EN)[rule.byWeekday!![0] - 1]
                        if (nl) "$base op de $word $day" else "$base on the $word $day"
                    }
                    rule.byMonthday != null -> (if (nl) "$base op de " else "$base on the ") + joinAnd(rule.byMonthday.sorted().map { ordinal(it, lang) }, lang)
                    start != null -> (if (nl) "$base op de " else "$base on the ") + ordinal(start.dayOfMonth, lang)
                    else -> base
                }
            }
            "yearly" -> {
                val base = if (nl) (if (n == 1) "Elk jaar" else "Elke $n jaar") else (if (n == 1) "Every year" else "Every $n years")
                if (start == null) base else if (nl) "$base op ${start.dayOfMonth} ${MONTHS_NL[start.monthValue - 1]}" else "$base on ${MONTHS_EN[start.monthValue - 1]} ${start.dayOfMonth}"
            }
            else -> base(lang)
        }
    }

    private fun base(lang: Lang) = if (lang == Lang.NL) "Herhaalt" else "Repeats"

    /** "5 minuten", "1 uur", "2 dagen": de duur van een vooraankondiging of sluimertijd. */
    fun duration(minutes: Int, lang: Lang): String {
        val nl = lang == Lang.NL
        return when {
            minutes % 1440 == 0 -> { val d = minutes / 1440; if (nl) (if (d == 1) "1 dag" else "$d dagen") else (if (d == 1) "1 day" else "$d days") }
            minutes % 60 == 0 -> { val h = minutes / 60; if (nl) "$h uur" else (if (h == 1) "1 hour" else "$h hours") }
            else -> if (nl) (if (minutes == 1) "1 minuut" else "$minutes minuten") else (if (minutes == 1) "1 minute" else "$minutes minutes")
        }
    }
}
