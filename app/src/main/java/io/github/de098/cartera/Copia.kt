package io.github.de098.cartera

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.OutputStream
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

/**
 * Copia de seguridad en un solo .zip: copia.json (qué app y qué versión del formato), tarjetas/«id».json, los
 * adjuntos en adjuntos/«id»/«archivo» y ajustes.json. Importar AÑADE: no borra nada; lo que tenga el mismo id se
 * sustituye. Si le llega un archivo de otra app (Catima, pases de Wallet, CSV…) lo detecta y lo importa igual: ver [Importar].
 */
object Copia {
    private const val APP = "io.github.de098.cartera"
    private val TARJETA = Regex("tarjetas/([0-9a-f]{6,32})\\.json")
    private val ADJUNTO = Regex("adjuntos/([0-9a-f]{6,32})/([a-z0-9]{4,32}\\.(?:png|jpg|webp|gif|pdf))")

    fun nombreArchivo(): String = "cartera-copia-${LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd"))}.zip"

    private fun texto(z: ZipOutputStream, nombre: String, t: String) {
        z.putNextEntry(ZipEntry(nombre)); z.write(t.toByteArray(Charsets.UTF_8)); z.closeEntry()
    }

    /** Todo lo que lleva la copia, generado una sola vez: lo usan tanto el .zip normal como el cifrado. */
    private fun entradasCopia(): List<EntradaZip> {
        val l = ArrayList<EntradaZip>()
        fun txt(nombre: String, t: String) { val b = t.toByteArray(Charsets.UTF_8); l.add(EntradaZip(nombre) { ByteArrayInputStream(b) }) }
        txt("copia.json", JSONObject().put("app", APP).put("formato", 1)
            .put("fecha", LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"))).toString(1))
        txt("ajustes.json", Nucleo.ajustes().toString(1))
        txt("viajes.json", Viajes.todos().toString(1))
        Nucleo.tarjetas.listFiles()?.sortedBy { it.name }?.forEach { f ->
            if (f.isFile && f.name.endsWith(".json") && !f.name.startsWith(".")) txt("tarjetas/${f.name}", f.readText())
        }
        Nucleo.adjuntos.listFiles()?.sortedBy { it.name }?.forEach { d ->
            if (!d.isDirectory || !Nucleo.ID.matches(d.name)) return@forEach
            d.listFiles()?.sortedBy { it.name }?.forEach { f ->
                if (f.isFile && Nucleo.ADJUNTO.matches(f.name)) l.add(EntradaZip("adjuntos/${d.name}/${f.name}") { f.inputStream() })
            }
        }
        return l
    }

    /**
     * Escribe la copia en la salida que dé el sistema (el selector de «Guardar como»). Con [clave] va cifrada (.zip con
     * AES-256 de WinZip, ver [ZipAes]); [cache] es donde se dejan los temporales de ese caso.
     */
    @Synchronized
    fun exportar(salida: OutputStream, clave: String?, cache: File) {
        val entradas = entradasCopia()
        if (clave.isNullOrEmpty()) {
            ZipOutputStream(salida).use { z ->
                for (e in entradas) {
                    z.putNextEntry(ZipEntry(e.nombre))
                    e.abrir().use { it.copyTo(z) }
                    z.closeEntry()
                }
            }
        } else {
            salida.use { ZipAes.escribir(entradas, clave, it, cache) }
        }
    }

    /**
     * Una sola tarjeta (con sus adjuntos) en un .zip del mismo formato que la copia, pero sin ajustes.json y con
     * "una": true en copia.json. Sirve para enviarla a otro móvil.
     */
    @Synchronized
    fun exportarUna(id: String, salida: OutputStream): Boolean {
        val j = Tarjetas.leer(id) ?: return false
        ZipOutputStream(salida).use { z ->
            texto(z, "copia.json", JSONObject().put("app", APP).put("formato", 1).put("una", true)
                .put("fecha", LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"))).toString(1))
            texto(z, "tarjetas/$id.json", j.toString(1))
            // su viaje (solo el nombre): el otro móvil lo crea si no lo tiene
            j.optString("viaje").takeIf { it.isNotEmpty() }?.let { texto(z, "viajes.json", Viajes.de(setOf(it)).toString(1)) }
            File(Nucleo.adjuntos, id).listFiles()?.sortedBy { it.name }?.forEach { f ->
                if (f.isFile && Nucleo.ADJUNTO.matches(f.name)) {
                    z.putNextEntry(ZipEntry("adjuntos/$id/${f.name}"))
                    f.inputStream().use { it.copyTo(z) }
                    z.closeEntry()
                }
            }
        }
        return true
    }

    /**
     * El viaje entero: todos sus billetes (también los archivados, porque «entero» es entero y en el otro móvil se
     * conservan archivados) con sus adjuntos, y viajes.json solo con ese viaje. Mismo formato que [exportarUna]
     * (con "una": true, que ya significa «envío suelto»), así el otro móvil lo importa con el mismo flujo.
     * Devuelve false si el viaje no existe o tiene menos de dos billetes.
     */
    @Synchronized
    fun exportarViaje(vid: String, salida: OutputStream): Boolean {
        val tarjetas = Tarjetas.todas().filter { it.optString("viaje") == vid }.sortedBy { it.optString("id") }
        if (tarjetas.size < 2 || !Viajes.existe(vid)) return false
        ZipOutputStream(salida).use { z ->
            texto(z, "copia.json", JSONObject().put("app", APP).put("formato", 1).put("una", true)
                .put("fecha", LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"))).toString(1))
            texto(z, "viajes.json", Viajes.de(setOf(vid)).toString(1))
            for (j in tarjetas) {
                val id = j.optString("id")
                texto(z, "tarjetas/$id.json", j.toString(1))
                File(Nucleo.adjuntos, id).listFiles()?.sortedBy { it.name }?.forEach { f ->
                    if (f.isFile && Nucleo.ADJUNTO.matches(f.name)) {
                        z.putNextEntry(ZipEntry("adjuntos/$id/${f.name}"))
                        f.inputStream().use { it.copyTo(z) }
                        z.closeEntry()
                    }
                }
            }
        }
        return true
    }

    /** Importa lo que sea (copia de Cartera o de otra app): el formato se detecta por el contenido, ver [Importar]. */
    fun importar(archivo: File): Resultado = Importar.archivo(archivo)

    /** Una copia de Cartera (ya abierta): añade sus tarjetas y adjuntos. */
    @Synchronized
    fun importarCartera(z: ZipFile): Resultado {
        val cab = z.getEntry("copia.json")?.let {
            try { JSONObject(z.getInputStream(it).bufferedReader(Charsets.UTF_8).readText()) } catch (_: Exception) { null }
        }
        if (cab == null || cab.optString("app") != APP) return Resultado(Importar.noReconozco())
        if (cab.optInt("formato") > 1) return Resultado(Nucleo.s(R.string.err_copia_nueva))

        var tarjetas = 0
        var nombreUna = ""
        var conFechas = false
        // los viajes antes que las tarjetas: al guardarse, cada tarjeta comprueba que su viaje exista (copias viejas: no hay viajes.json)
        val viajes = z.getEntry("viajes.json")?.let {
            try { JSONArray(z.getInputStream(it).bufferedReader(Charsets.UTF_8).readText()) } catch (_: Exception) { null }
        }
        Viajes.unir(viajes)
        // primero los adjuntos (las tarjetas los comprueban al guardarse)
        for (e in z.entries()) {
            val m = ADJUNTO.matchEntire(e.name) ?: continue
            val destino = File(File(Nucleo.adjuntos, m.groupValues[1]), m.groupValues[2])
            destino.parentFile?.mkdirs()
            // entero en un archivo provisional y luego a su sitio: con el disco lleno no se estropea el que ya había
            val tmp = File(destino.parentFile, "." + destino.name + ".tmp")
            try {
                z.getInputStream(e).use { i -> tmp.outputStream().use { o -> i.copyTo(o) } }
                if (!tmp.renameTo(destino)) throw java.io.IOException("no se pudo guardar ${destino.name}")
            } finally { tmp.delete() }
        }
        for (e in z.entries()) {
            val m = TARJETA.matchEntire(e.name) ?: continue
            val j = try { JSONObject(z.getInputStream(e).bufferedReader(Charsets.UTF_8).readText()) } catch (_: Exception) { continue }
            if (j.optString("id") != m.groupValues[1] || j.optString("nombre").isEmpty()) continue
            // se pasa por guardar() para comprobar todo; conserva «archivada», «uso» y demás, que guardar() no toma de fuera
            try {
                Viajes.unir(viajes)   // por si guardar() quitó algún viaje que aún no tenía tramos
                val id = Tarjetas.guardar(j)
                Tarjetas.completarImportada(id, j)
                tarjetas++
                nombreUna = j.optString("nombre")
                if (j.optString("caduca").isNotEmpty() || j.optString("evento").isNotEmpty()) conFechas = true
            } catch (_: Exception) { /* una tarjeta mala no estropea el resto */ }
        }
        // una tarjeta enviada desde otro móvil: mensaje propio (no se tocan los ajustes, esta copia no los lleva)
        if (tarjetas == 1 && cab.optBoolean("una"))
            return Resultado(Nucleo.s(R.string.tarjeta_anadida, nombreUna), conFechas = conFechas)
        return Resultado(if (tarjetas == 0) Nucleo.s(R.string.copia_vacia) else Nucleo.n(R.plurals.copia_recuperadas, tarjetas), conFechas = conFechas)
    }
}
