package io.github.wnijhof.tickory.core

import io.github.wnijhof.tickory.core.FakeServer.Response
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** De regels voor het stille bijwerken naar de versie van de server (AppUpdate) en het vragen naar die versie (ApiClient). */
class AppUpdateTest {
    @Test
    fun `bijwerken naar de versie van de server, alleen als die nieuwer is dan de app`() {
        assertEquals("0.13.4", AppUpdate.target("0.13.4", "0.13.3"))
        assertEquals("0.14.0", AppUpdate.target("v0.14.0", "0.13.3"))
        assertEquals("0.10.0", AppUpdate.target("0.10.0", "0.9.12")) // als getallen, niet als tekst
        assertNull("zelfde versie", AppUpdate.target("0.13.3", "0.13.3"))
        assertNull("een oudere server: niet terug", AppUpdate.target("0.13.2", "0.13.3"))
        for (bad in listOf(null, "", "nachtelijk", "1.2", "1.2.3.4")) assertNull(bad, AppUpdate.target(bad, "0.13.3"))
        assertNull("een onleesbare eigen versie: niets doen", AppUpdate.target("0.13.4", "0.13.3-dev"))
    }

    @Test
    fun `de versiecode zoals build gradle hem uitrekent`() {
        assertEquals(1304L, AppUpdate.versionCode("0.13.4"))
        assertEquals(10203L, AppUpdate.versionCode("v1.2.3"))
        assertNull("past niet", AppUpdate.versionCode("1.100.0"))
        assertNull(AppUpdate.versionCode("x"))
    }

    @Test
    fun `hooguit eens per half uur vragen, ook na een verzette klok`() {
        val now = 1_800_000_000_000L
        assertTrue(AppUpdate.shouldCheck(AppUpdate.State(), now))
        assertFalse(AppUpdate.shouldCheck(AppUpdate.State(checkedAt = now - AppUpdate.CHECK_EVERY_MS + 1), now))
        assertTrue(AppUpdate.shouldCheck(AppUpdate.State(checkedAt = now - AppUpdate.CHECK_EVERY_MS), now))
        assertTrue("klok teruggezet", AppUpdate.shouldCheck(AppUpdate.State(checkedAt = now + 60_000), now))
    }

    @Test
    fun `na een mislukte poging steeds langer wachten, en een andere handtekening nooit opnieuw`() {
        val now = 1_800_000_000_000L
        val hour = 3_600_000L
        var state = AppUpdate.State()
        assertTrue(AppUpdate.mayAttempt(state, "0.13.4", now))
        state = AppUpdate.failed(state, "0.13.4", now)
        assertEquals(1, state.attempts)
        assertFalse(AppUpdate.mayAttempt(state, "0.13.4", now + 29 * 60_000))
        assertTrue(AppUpdate.mayAttempt(state, "0.13.4", now + 30 * 60_000))
        state = AppUpdate.failed(state, "0.13.4", now)
        assertFalse(AppUpdate.mayAttempt(state, "0.13.4", now + hour))
        assertTrue(AppUpdate.mayAttempt(state, "0.13.4", now + 2 * hour))
        repeat(5) { state = AppUpdate.failed(state, "0.13.4", now) }
        assertFalse(AppUpdate.mayAttempt(state, "0.13.4", now + 23 * hour))
        assertTrue("nooit langer dan een dag", AppUpdate.mayAttempt(state, "0.13.4", now + 24 * hour))
        assertTrue("een nieuwere versie op de server: meteen", AppUpdate.mayAttempt(state, "0.13.5", now))
        assertEquals("een nieuwe versie telt opnieuw", 1, AppUpdate.failed(state, "0.13.5", now).attempts)
        assertFalse(AppUpdate.mayAttempt(AppUpdate.State(skipVersion = "0.13.4"), "0.13.4", now))
        assertTrue(AppUpdate.mayAttempt(AppUpdate.State(skipVersion = "0.13.4"), "0.13.5", now))
    }

    @Test
    fun `de versie van de server vragen, met de aanmelding`() {
        FakeServer { Response(200, """{"version":"0.13.4","latest":null,"update_available":false,"checked_at":null,"enabled":false}""") }.use { server ->
            assertEquals("0.13.4", ApiClient(server.origin, 5_000, 5_000, "Tickory-Test/1").serverVersion("token-123"))
            val request = server.requests.single()
            assertEquals("GET", request.method)
            assertEquals("/api/v1/version", request.path)
            assertEquals("Bearer token-123", request.headers["authorization"])
        }
        for (reply in listOf(Response(401, """{"error_code":"UNAUTHORIZED"}"""), Response(200, """{"version":"nachtelijk"}"""), Response(200, "<html>"), Response(404, ""))) {
            FakeServer { reply }.use { server -> assertNull(reply.body, ApiClient(server.origin, 5_000, 5_000).serverVersion("t")) }
        }
    }
}
