package io.github.de098.cartera

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Botón «Cartera» de los ajustes rápidos (la persiana de arriba). Al pulsarlo abre la app con el código de la
 * tarjeta fijada más alta (la primera de la lista, igual que el widget Favoritas) a pantalla completa, o el inicio
 * si no hay ninguna fijada. Usa el mismo extra [MainActivity.EXTRA_ID] que los avisos, el widget y los accesos directos.
 */
class Rapido : TileService() {

    override fun onStartListening() {
        val t = qsTile ?: return
        t.label = getString(R.string.qs_nombre)
        t.state = Tile.STATE_INACTIVE
        t.updateTile()
    }

    override fun onClick() {
        val id = try { Nucleo.iniciar(this); Widgets.listaFavoritas().firstOrNull()?.id } catch (_: Exception) { null }
        val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (id != null) i.putExtra(MainActivity.EXTRA_ID, id)
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT >= 34)
            startActivityAndCollapse(PendingIntent.getActivity(this, 9400, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        else startActivityAndCollapse(i)
    }
}
