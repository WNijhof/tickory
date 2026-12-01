package io.github.wnijhof.tickory.core

/**
 * De regels voor het stille bijwerken van de app naar de versie van de server (zie update/AppUpdater.kt): naar welke versie, hoe vaak
 * kijken, en wanneer na een mislukte poging opnieuw. Zonder Android, zodat het met gewone tests is na te kijken.
 *
 * De app volgt de server, niet de nieuwste release: een app die ouder is dan de server kan dingen verkeerd doen (een nieuwe soort
 * gegevens niet kennen), en de server geeft precies de APK van zijn eigen versie door.
 */
object AppUpdate {
    private val VERSION = Regex("^v?(\\d{1,4})\\.(\\d{1,4})\\.(\\d{1,4})$")

    /** Zo vaak hooguit vragen welke versie de server heeft (de verversing op de achtergrond loopt elk kwartier). */
    const val CHECK_EVERY_MS = 30 * 60 * 1000L

    /** Na een mislukte poging (geen APK, Android weigerde, wacht op een tik) steeds langer wachten: een half uur, 2, 6 en 24 uur. */
    private val BACKOFF_MS = longArrayOf(30 * 60 * 1000L, 2 * 3_600_000L, 6 * 3_600_000L, 24 * 3_600_000L)

    /** Het grootste bestand dat de app als update aanneemt (de APK is een paar MB). */
    const val MAX_APK_BYTES = 100L * 1024 * 1024

    private fun parts(version: String?): List<Int>? = VERSION.matchEntire(version?.trim() ?: return null)?.groupValues?.drop(1)?.map { it.toInt() }

    /** Is dit een versie als "1.2.3" (een "v" ervoor mag)? */
    fun isVersion(version: String?): Boolean = parts(version) != null

    /** Negatief als [a] ouder is dan [b], 0 als gelijk, positief als nieuwer. Onleesbaar telt als 0.0.0 (zoals shared/version.js). */
    fun compare(a: String?, b: String?): Int {
        val x = parts(a) ?: listOf(0, 0, 0)
        val y = parts(b) ?: listOf(0, 0, 0)
        for (i in 0..2) if (x[i] != y[i]) return x[i] - y[i]
        return 0
    }

    /** De versiecode bij een versie, zoals build.gradle.kts hem uitrekent (0.13.4 = 1304); null als hij niet past. */
    fun versionCode(version: String): Long? {
        val (major, minor, patch) = parts(version) ?: return null
        if (minor > 99 || patch > 99) return null
        return major * 10_000L + minor * 100L + patch
    }

    /** Naar deze versie bijwerken: die van de server, als die nieuwer is dan de app. Anders null. */
    fun target(serverVersion: String?, appVersion: String): String? {
        val server = serverVersion?.trim()?.removePrefix("v") ?: return null
        if (!isVersion(server) || !isVersion(appVersion)) return null
        return if (compare(server, appVersion) > 0) server else null
    }

    /**
     * Wat de app onthoudt (UpdateStore).
     *
     * @property checkedAt wanneer de app de server voor het laatst naar zijn versie vroeg
     * @property attemptVersion de versie van de laatste poging, en [attemptAt] / [attempts] voor het wachten daarna
     * @property skipVersion een versie die nooit gaat lukken (andere handtekening: de app komt van F-Droid of is zelf gebouwd)
     */
    data class State(
        val checkedAt: Long = 0,
        val attemptVersion: String? = null,
        val attemptAt: Long = 0,
        val attempts: Int = 0,
        val skipVersion: String? = null,
    )

    /** Tijd om de server weer te vragen? Ook als de klok is teruggezet. */
    fun shouldCheck(state: State, now: Long): Boolean = now < state.checkedAt || now - state.checkedAt >= CHECK_EVERY_MS

    fun backoffMs(attempts: Int): Long = BACKOFF_MS[(attempts - 1).coerceIn(0, BACKOFF_MS.size - 1)]

    /** Mag de app nu een poging doen voor [target]? */
    fun mayAttempt(state: State, target: String, now: Long): Boolean {
        if (target == state.skipVersion) return false
        if (target != state.attemptVersion || state.attempts <= 0) return true
        return now < state.attemptAt || now - state.attemptAt >= backoffMs(state.attempts)
    }

    /** Een poging voor [version] die niet (meteen) lukte. */
    fun failed(state: State, version: String, now: Long): State =
        state.copy(attemptVersion = version, attemptAt = now, attempts = if (state.attemptVersion == version) state.attempts + 1 else 1)

    /** Lijkt het antwoord op GET /api/v1/version? Dan de versie van de server, anders null. */
    fun serverVersion(body: String?): String? = Json.parseObject(body)?.text("version")?.takeIf { isVersion(it) }
}
