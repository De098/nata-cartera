package io.github.de098.cartera

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Sirve SOLO los archivos de cacheDir/envio/ (las tarjetas que se envían a otro móvil con el menú de compartir),
 * solo para leer y con el permiso de un momento que da [MainActivity]. exported=false: nadie más puede pedir nada.
 * Rutas: content://«paquete».envio/«archivo».
 */
class ProveedorEnvio : ContentProvider() {
    companion object {
        private const val CARPETA = "envio"

        fun carpeta(c: Context): File = File(c.cacheDir, CARPETA).apply { mkdirs() }

        fun uri(paquete: String, nombre: String): Uri = Uri.Builder().scheme("content").authority("$paquete.envio").appendPath(nombre).build()

        /** Nombre de archivo legible a partir del de la tarjeta: sin barras ni caracteres raros. */
        fun nombreSeguro(nombre: String, vacio: String = "tarjeta"): String {
            val s = nombre.replace(Regex("[^\\p{L}\\p{N} _.-]"), "").trim().trim('.').take(40).trim()
            return (if (s.isEmpty()) vacio else s) + ".cartera.zip"
        }

        /** Crea el .zip de esa tarjeta (borrando los envíos viejos) y devuelve su archivo, o null si no existe. */
        fun crear(c: Context, id: String): File? {
            Nucleo.iniciar(c)
            val t = Tarjetas.leer(id) ?: return null
            val dir = carpeta(c)
            dir.listFiles()?.forEach { it.delete() }
            val f = File(dir, nombreSeguro(t.optString("nombre")))
            f.outputStream().use { if (!Copia.exportarUna(id, it)) return null }
            return f
        }

        /** Crea el .zip del viaje entero (nombre del archivo: el del viaje) o devuelve null si no existe o no tiene varios billetes. */
        fun crearViaje(c: Context, vid: String): File? {
            Nucleo.iniciar(c)
            val a = Viajes.de(setOf(vid))
            if (a.length() == 0) return null
            val dir = carpeta(c)
            dir.listFiles()?.forEach { it.delete() }
            val f = File(dir, nombreSeguro(a.getJSONObject(0).optString("nombre"), "viaje"))
            val ok = f.outputStream().use { Copia.exportarViaje(vid, it) }
            if (!ok) { f.delete(); return null }
            return f
        }
    }

    override fun onCreate(): Boolean = true

    private fun archivo(u: Uri): File? {
        val p = u.pathSegments
        if (p.size != 1) return null
        val n = p[0]
        if (n.contains('/') || n.contains("..")) return null
        val dir = carpeta(context ?: return null).canonicalFile
        val f = File(dir, n).canonicalFile
        return if (f.parentFile == dir && f.isFile) f else null
    }

    override fun getType(u: Uri): String = "application/zip"

    override fun openFile(u: Uri, modo: String): ParcelFileDescriptor {
        if (modo != "r") throw SecurityException("Solo lectura")
        val f = archivo(u) ?: throw FileNotFoundException()
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    // WhatsApp, Telegram y compañía preguntan el nombre y el tamaño antes de enviar
    override fun query(u: Uri, columnas: Array<out String>?, sel: String?, args: Array<out String>?, orden: String?): Cursor? {
        val f = archivo(u) ?: return null
        val cols = columnas?.filter { it == OpenableColumns.DISPLAY_NAME || it == OpenableColumns.SIZE }?.toTypedArray()
            ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(cols, 1).apply {
            addRow(cols.map { if (it == OpenableColumns.SIZE) f.length() else f.name })
        }
    }

    override fun insert(u: Uri, v: ContentValues?): Uri? = null
    override fun update(u: Uri, v: ContentValues?, s: String?, a: Array<out String>?): Int = 0
    override fun delete(u: Uri, s: String?, a: Array<out String>?): Int = 0
}
