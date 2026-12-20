package io.github.wnijhof.tickory.update

import io.github.wnijhof.tickory.core.AppUpdate

/**
 * Het stukje JavaScript dat de uitkomst van "Nu bijwerken" aan de web-app doorgeeft: het voorval `tickory-app-update` met
 * `detail` { state, version, server }. Er komen alleen bekende woorden en versienummers als "1.2.3" in; al het andere wordt null,
 * zodat er nooit iets van buiten in het script belandt.
 */
object AppUpdateScript {
    private val STATES = setOf(
        AppUpdater.LATEST, AppUpdater.INSTALLING, AppUpdater.NO_APK, AppUpdater.OTHER_SIGNER,
        AppUpdater.DISABLED, AppUpdater.OFFLINE, AppUpdater.FAILED,
    )

    private fun version(v: String?): String = v?.trim()?.removePrefix("v")?.takeIf { AppUpdate.isVersion(it) }?.let { "'$it'" } ?: "null"

    fun event(result: AppUpdater.NowResult): String {
        val state = result.state.takeIf { it in STATES } ?: AppUpdater.FAILED
        return "window.dispatchEvent(new CustomEvent('tickory-app-update',{detail:{state:'$state',version:${version(result.version)},server:${version(result.server)}}}));"
    }
}
