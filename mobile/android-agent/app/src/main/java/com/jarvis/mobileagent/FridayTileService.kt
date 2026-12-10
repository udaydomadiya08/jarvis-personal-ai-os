package com.jarvis.mobileagent

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Quick Settings Panel shortcut tile to toggle SUNDAY & FRIDAY Voice Wake ON/OFF.
 * Only this tile or the in-app Voice button disables the wake service; swiping Recents will auto-revive it.
 */
class FridayTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        syncTile()
    }

    override fun onClick() {
        super.onClick()
        val next = !FridayWakeService.isEnabled(this)
        FridayWakeService.setEnabled(this, next)
        syncTile()
    }

    private fun syncTile() {
        val tile = qsTile ?: return
        val active = FridayWakeService.isEnabled(this)
        tile.state = if (active) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.label = if (active) "SUNDAY: ON" else "SUNDAY: OFF"
        tile.updateTile()
    }
}
