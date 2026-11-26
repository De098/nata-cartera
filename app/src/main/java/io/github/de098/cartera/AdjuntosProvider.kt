package io.github.de098.cartera

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Deja que otra app (el lector de PDF, la galería) abra un adjunto, solo para leer y solo con el permiso de un
 * momento que da [MainActivity] al pedírselo. Rutas: content://«paquete».adjuntos/«id de la tarjeta»/«archivo».
 * No es público (exported=false): nadie más puede pedir nada por su cuenta.
 */
class AdjuntosProvider : ContentProvider() {
    companion object {
        fun uri(paquete: String, id: String, f: String): Uri = Uri.parse("content://$paquete.adjuntos/$id/$f")
    }

    override fun onCreate(): Boolean = true

    private fun archivo(u: Uri): File? {
        val p = u.pathSegments
        if (p.size != 2) return null
        context?.let { Nucleo.iniciar(it) }
        return Adjuntos.archivo(p[0], p[1])
    }

    override fun getType(u: Uri): String? = u.lastPathSegment?.let { Adjuntos.mime(it) }

    override fun openFile(u: Uri, modo: String): ParcelFileDescriptor {
        if (modo != "r") throw SecurityException("Solo lectura")
        val f = archivo(u) ?: throw FileNotFoundException()
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    // algunos lectores preguntan el nombre y el tamaño antes de abrir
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
