package io.github.de098.cartera

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.temporal.ChronoUnit

/**
 * Lo que se hace con las tarjetas: leer, guardar, borrar, archivar, y los avisos que les tocan (el día del evento,
 * un aviso previo y la caducidad). Las tarjetas son JSON suelto: ver [Nucleo].
 */
object Tarjetas {
    /** Un evento con hora se archiva a las 3 h de empezar; uno sin hora, al acabar el día. */
    val GRACIA_EVENTO: Duration = Duration.ofHours(3)
    private val COLOR = Regex("#[0-9a-fA-F]{6}")
    private val FECHA = Regex("\\d{4}-\\d{2}-\\d{2}")

    /** Un aviso que hay que programar: «clave» es única por tarjeta y motivo. */
    class Aviso(val clave: String, val cuando: LocalDateTime, val titulo: String, val texto: String,
                val tarjeta: String, val canal: String)

    private fun archivo(id: String) = File(Nucleo.tarjetas, "$id.json")

    fun leer(id: String): JSONObject? {
        if (!Nucleo.ID.matches(id)) return null
        return try { JSONObject(archivo(id).readText()) } catch (_: Exception) { null }
    }

    fun todas(): List<JSONObject> {
        val r = mutableListOf<JSONObject>()
        Nucleo.tarjetas.listFiles()?.sortedBy { it.name }?.forEach { f ->
            if (f.isFile && f.name.endsWith(".json") && !f.name.startsWith("."))
                try { r += JSONObject(f.readText()) } catch (_: Exception) {}
        }
        return r
    }

    /** Días de aviso: solo enteros de 0 a 365, sin repetir y de mayor a menor (30, 7, 0). */
    fun diasAviso(a: JSONArray?): JSONArray {
        val l = mutableSetOf<Int>()
        if (a != null) for (i in 0 until a.length()) { val d = a.optInt(i, -1); if (d in 0..365) l += d }
        return JSONArray(l.sortedDescending())
    }

    private fun normalizarEvento(s: String): String? = try {
        if (s.length == 10) LocalDate.parse(s).atStartOfDay().format(Nucleo.ISO_MIN)
        else LocalDateTime.parse(s).format(Nucleo.ISO_MIN)
    } catch (_: Exception) { null }

    private fun fechaHora(s: String): LocalDateTime? = try { LocalDateTime.parse(s) } catch (_: Exception) { null }

    private fun fechaValida(s: String): Boolean = FECHA.matches(s) && try { LocalDate.parse(s); true } catch (_: Exception) { false }

    /**
     * Guarda una tarjeta nueva o una que ya existe (por su id) y devuelve su id. Solo se tocan los campos que llegan;
     * el resto (también los que esta versión no conoce) se conserva. Lanza [ErrorUsuario] si algo no vale.
     */
    @Synchronized
    fun guardar(e: JSONObject): String {
        val idIn = e.optString("id")
        val id = if (Nucleo.ID.matches(idIn)) idIn else Nucleo.nuevoId()
        val antes = leer(id)
        val j = if (antes != null) JSONObject(antes.toString()) else JSONObject().put("creada", System.currentTimeMillis())
        j.put("id", id)
        j.put("formato", 1)

        val nombre = e.optString("nombre", j.optString("nombre")).trim().take(80)
        if (nombre.isEmpty()) throw ErrorUsuario(Nucleo.s(R.string.err_pon_nombre))
        j.put("nombre", nombre)
        val clase = if (e.optString("clase", j.optString("clase")) == "entrada") "entrada" else "tarjeta"
        j.put("clase", clase)

        val numero = e.optString("numero", j.optString("numero")).trim().take(1000)
        j.put("numero", numero)
        if (e.has("codigo")) {
            val cod = e.optString("codigo").take(4000).let { if (e.optString("bruto").isEmpty()) it.trim() else it }
            if (cod.isEmpty()) j.remove("codigo") else j.put("codigo", cod)
        }
        // octetos en bruto del código (base64), si es binario: sirven para verlos y volver a reconocer la fecha
        if (e.has("bruto")) {
            val br = e.optString("bruto").take(8000)
            if (br.isEmpty()) j.remove("bruto") else j.put("bruto", br)
        }
        var tipo = e.optString("tipo", j.optString("tipo"))
        if (tipo !in Nucleo.CLAVES) tipo = "NINGUNO"
        if (j.optString("codigo").ifEmpty { numero }.isEmpty()) tipo = "NINGUNO"
        j.put("tipo", tipo)
        if (tipo != "NINGUNO") {
            val fallo = Codigos.validar(tipo, j.optString("codigo").ifEmpty { numero }, j.has("bruto"))
            if (fallo != null) throw ErrorUsuario(fallo)
        }

        val color = e.optString("color", j.optString("color"))
        j.put("color", if (COLOR.matches(color)) color.lowercase() else "")
        j.put("nota", e.optString("nota", j.optString("nota")).trim().take(2000))
        if (e.has("favorita")) j.put("favorita", e.optBoolean("favorita"))
        // campos de un pase (.pkpass): {d: [{l, v}] de delante, r: [{l, v}] de detrás}; si no vienen, se conservan los que había
        if (e.has("campos")) {
            val c = camposLimpios(e.optJSONObject("campos"))
            if (c == null) j.remove("campos") else j.put("campos", c)
        }

        if (clase == "entrada") {
            val ev = normalizarEvento(e.optString("evento", j.optString("evento")))
                ?: throw ErrorUsuario(Nucleo.s(R.string.err_pon_dia))
            j.put("evento", ev)
            j.put("eventoHora", if (e.has("eventoHora")) e.optBoolean("eventoHora") else j.optBoolean("eventoHora", true))
            // viaje: «viajeNuevo» crea uno (o reutiliza el del mismo nombre); si no, «viaje» ha de existir; vacío = ninguno
            val nuevoViaje = e.optString("viajeNuevo").trim()
            if (nuevoViaje.isNotEmpty()) j.put("viaje", Viajes.crear(nuevoViaje))
            else {
                val v = if (e.has("viaje")) e.optString("viaje") else j.optString("viaje")
                if (v.isNotEmpty() && Viajes.existe(v)) j.put("viaje", v) else j.remove("viaje")
            }
            // transporte (tren, avión, autobús, barco); vacío o raro = ninguno; si no viene, se conserva el que había
            val transp = if (e.has("transporte")) e.optString("transporte") else j.optString("transporte")
            if (transp in Nucleo.TRANSPORTES) j.put("transporte", transp) else j.remove("transporte")
            j.put("previo", (if (e.has("previo")) e.optInt("previo") else j.optInt("previo", Nucleo.ajustes().optInt("previo"))).coerceIn(0, 30))
        } else {
            j.remove("evento"); j.remove("eventoHora"); j.remove("previo"); j.remove("viaje"); j.remove("transporte")
        }

        // saldo a mano (solo tarjetas): número >= 0; vacío = sin saldo; «saldoUnidad»: moneda o puntos
        if (clase == "entrada") { j.remove("saldo"); j.remove("saldoUnidad"); j.remove("movimientos") }
        else if (e.has("saldo")) {
            val bruto = e.opt("saldo")
            val txt = if (bruto == null || bruto == JSONObject.NULL) "" else bruto.toString().trim().replace(',', '.')
            if (txt.isEmpty()) { j.remove("saldo"); j.remove("saldoUnidad"); j.remove("movimientos") }
            else {
                val v = txt.toDoubleOrNull()
                if (v == null || v.isNaN() || v.isInfinite() || v < 0 || v > 1e12) throw ErrorUsuario(Nucleo.s(R.string.err_saldo))
                j.put("saldo", Math.round(v * 100) / 100.0)
                val u = e.optString("saldoUnidad", j.optString("saldoUnidad"))
                j.put("saldoUnidad", if (u == "puntos") "puntos" else "moneda")
            }
        }
        // historial del saldo: [{t: instante en ms, d: diferencia, s: saldo resultante, n: nota}], el más antiguo primero; las tarjetas viejas no lo tienen
        if (clase != "entrada" && j.has("saldo") && e.has("movimientos")) {
            val src = e.optJSONArray("movimientos")
            val lista = JSONArray()
            if (src != null) for (i in maxOf(0, src.length() - 500) until src.length()) {
                val m = src.optJSONObject(i) ?: continue
                val t = m.optLong("t", 0L); val d = m.optDouble("d", Double.NaN); val s = m.optDouble("s", Double.NaN)
                if (t <= 0L || d.isNaN() || d.isInfinite() || s.isNaN() || s.isInfinite()) continue
                lista.put(JSONObject().put("t", t).put("d", Math.round(d * 100) / 100.0).put("s", Math.round(s * 100) / 100.0)
                    .put("n", m.optString("n").trim().take(60)))
            }
            if (lista.length() == 0) j.remove("movimientos") else j.put("movimientos", lista)
        }

        // cobro automático al enseñar el código: precio > 0 (vacío = quitarlo) y hora del último cobro en ms (0 = borrarla); solo con saldo
        if (e.has("cobro")) {
            val b = e.opt("cobro")
            val txt = if (b == null || b == JSONObject.NULL) "" else b.toString().trim().replace(',', '.')
            val v = txt.toDoubleOrNull()
            if (v != null && !v.isNaN() && !v.isInfinite() && v > 0 && v <= 1e9) j.put("cobro", Math.round(v * 100) / 100.0) else j.remove("cobro")
        }
        if (e.has("cobroMin")) j.put("cobroMin", e.optInt("cobroMin", 60).coerceIn(0, 1440))   // minutos sin volver a cobrar; 0 = cobra siempre
        if (e.has("cobroUlt")) { val u = e.optLong("cobroUlt", 0L); if (u > 0L) j.put("cobroUlt", u) else j.remove("cobroUlt") }
        if (clase == "entrada" || !j.has("saldo") || !j.has("cobro")) { j.remove("cobro"); j.remove("cobroUlt"); j.remove("cobroMin") }

        val caduca = e.optString("caduca", j.optString("caduca"))
        if (caduca.isNotEmpty() && !fechaValida(caduca)) throw ErrorUsuario(Nucleo.s(R.string.err_fecha_cad))
        j.put("caduca", caduca)
        j.put("caducaAvisos", diasAviso(
            if (e.has("caducaAvisos")) e.optJSONArray("caducaAvisos") else j.optJSONArray("caducaAvisos") ?: Nucleo.ajustes().optJSONArray("caduca")))

        // adjuntos: solo los que existen de verdad; los archivos que sobran se borran
        val lista = JSONArray()
        val dir = File(Nucleo.adjuntos, id)
        val fuente = if (e.has("adjuntos")) e.optJSONArray("adjuntos") else j.optJSONArray("adjuntos")
        val buenos = mutableSetOf<String>()
        if (fuente != null) for (i in 0 until fuente.length()) {
            val a = fuente.optJSONObject(i) ?: continue
            val f = a.optString("f")
            if (!Nucleo.ADJUNTO.matches(f) || !File(dir, f).isFile || f in buenos) continue
            buenos += f
            lista.put(JSONObject().put("f", f)
                .put("tipo", if (f.endsWith(".pdf")) "pdf" else "imagen")
                .put("nombre", a.optString("nombre").take(100))
                .put("paginas", a.optInt("paginas", 1).coerceAtLeast(1))
                .put("rol", a.optString("rol").take(20)))
        }
        j.put("adjuntos", lista)
        dir.listFiles()?.forEach { if (it.name !in buenos) it.delete() }

        // si cambia el día del evento, vuelve a su sitio: ya no está archivada ni «conservada»
        if (antes != null && antes.optString("evento") != j.optString("evento")) {
            j.put("archivada", false); j.put("conservar", false)
        }
        Nucleo.escribir(archivo(id), j.toString(1))
        // si la entrada dejó su viaje o cambió de viaje, el viaje que quede vacío se quita
        if (antes != null && antes.optString("viaje").isNotEmpty() && antes.optString("viaje") != j.optString("viaje")) limpiarViajes()
        return id
    }

    /** Saneado de los campos de un pase: como mucho 40 por lado, etiqueta y valor recortados; null si no queda ninguno. */
    private fun camposLimpios(o: JSONObject?): JSONObject? {
        if (o == null) return null
        val r = JSONObject()
        for (lado in listOf("d", "r")) {
            val src = o.optJSONArray(lado); val a = JSONArray()
            if (src != null) for (i in 0 until minOf(src.length(), 40)) {
                val c = src.optJSONObject(i) ?: continue
                val l = c.optString("l").trim().take(200); val v = c.optString("v").trim().take(2000)
                if (l.isEmpty() && v.isEmpty()) continue
                a.put(JSONObject().put("l", l).put("v", v))
            }
            r.put(lado, a)
        }
        return if (r.getJSONArray("d").length() == 0 && r.getJSONArray("r").length() == 0) null else r
    }

    /** Lo que reconoce [Billetes] del código, como JSON para la página (nombre, evento, eventoHora, tipo, resumen), o null. */
    fun reconocerCodigo(texto: String?, bytes: ByteArray?, textoPdf: String? = null): JSONObject? {
        val d = Billetes.analizar(texto, bytes, textoPdf = textoPdf) ?: return null
        val ev = if (d.hora != null) d.fecha.atTime(d.hora).format(Nucleo.ISO_MIN) else d.fecha.toString()
        val j = JSONObject().put("tipo", d.tipo).put("nombre", d.nombre).put("evento", ev)
            .put("eventoHora", d.hora != null).put("resumen", d.resumen).put("transporte", d.tipo)
        if (d.numero != null) j.put("numero", d.numero)
        return j
    }

    /** «Reconocer fecha» en una tarjeta ya guardada: vuelve a pasar el analizador por su código. */
    fun reconocer(id: String): JSONObject? {
        val j = leer(id) ?: return null
        val bytes = j.optString("bruto").takeIf { it.isNotEmpty() }?.let { try { java.util.Base64.getDecoder().decode(it) } catch (_: Exception) { null } }
        return reconocerCodigo(j.optString("codigo").ifEmpty { j.optString("numero") }, bytes)
    }

    @Synchronized
    fun borrar(id: String) {
        if (!Nucleo.ID.matches(id)) return
        archivo(id).delete()
        File(Nucleo.adjuntos, id).deleteRecursively()
        limpiarViajes()
    }

    /** Borra varias tarjetas de una vez (ids separados por saltos de línea); limpia los viajes una sola vez. */
    @Synchronized
    fun borrarVarias(ids: String) {
        for (id in ids.lines().map { it.trim() }.filter { Nucleo.ID.matches(it) }) {
            archivo(id).delete()
            File(Nucleo.adjuntos, id).deleteRecursively()
        }
        limpiarViajes()
    }

    /** Archiva (o restaura) varias tarjetas de una vez; ids separados por saltos de línea. */
    @Synchronized
    fun cambiarVarias(ids: String, archivar: Boolean) {
        for (id in ids.lines().map { it.trim() }.filter { Nucleo.ID.matches(it) }) {
            val j = leer(id) ?: continue
            if (archivar) j.put("archivada", true) else { j.put("archivada", false); j.put("conservar", true) }
            Nucleo.escribir(archivo(id), j.toString(1))
        }
    }

    @Synchronized
    private fun cambiar(id: String, cambio: (JSONObject) -> Unit) {
        val j = leer(id) ?: return
        cambio(j)
        Nucleo.escribir(archivo(id), j.toString(1))
    }

    /** Tras guardar una tarjeta venida de una copia: recupera su estado (uso, archivada…) y los campos que esta versión no conoce. */
    fun completarImportada(id: String, origen: JSONObject) = cambiar(id) { destino ->
        for (k in listOf("creada", "uso", "archivada", "conservar")) if (origen.has(k)) destino.put(k, origen.get(k))
        for (k in origen.keys()) if (k != "viaje" && !destino.has(k)) destino.put(k, origen.get(k))   // «viaje» ya lo validó guardar()
    }

    // ---------------------------------------------------------------- viajes (la lista está en [Viajes])

    /** Quita los viajes que se han quedado sin ningún tramo. */
    @Synchronized
    fun limpiarViajes() = Viajes.dejar(todas().map { it.optString("viaje") }.filter { it.isNotEmpty() }.toSet())

    /** Deshacer un viaje: se quita de la lista y sus billetes se quedan sueltos (NO se borran). */
    @Synchronized
    fun deshacerViaje(id: String) {
        if (!Nucleo.ID.matches(id)) return
        for (j in todas()) if (j.optString("viaje") == id) { j.remove("viaje"); Nucleo.escribir(archivo(j.optString("id")), j.toString(1)) }
        limpiarViajes()
    }

    /** Archivar un viaje es archivar todos sus tramos (así el viaje queda archivado por sí solo). */
    @Synchronized
    fun archivarViaje(id: String) {
        for (j in todas()) if (j.optString("viaje") == id && !j.optBoolean("archivada")) { j.put("archivada", true); Nucleo.escribir(archivo(j.optString("id")), j.toString(1)) }
    }

    /** Restaurar un viaje: todos sus tramos vuelven a la lista y ya no se archivan solos. */
    @Synchronized
    fun restaurarViaje(id: String) {
        for (j in todas()) if (j.optString("viaje") == id && j.optBoolean("archivada")) { j.put("archivada", false); j.put("conservar", true); Nucleo.escribir(archivo(j.optString("id")), j.toString(1)) }
    }

    fun marcarUso(id: String) = cambiar(id) { it.put("uso", System.currentTimeMillis()) }
    fun poner(id: String, campo: String, valor: Boolean) = cambiar(id) { it.put(campo, valor) }

    /** Archivar a mano: se queda archivada aunque el evento no haya pasado. */
    fun archivar(id: String) = cambiar(id) { it.put("archivada", true) }

    /** Restaurar: vuelve a la lista y ya no se archiva sola (hasta que se cambie el día del evento). */
    fun restaurar(id: String) = cambiar(id) { it.put("archivada", false); it.put("conservar", true) }

    private fun vencida(j: JSONObject, ahora: LocalDateTime): Boolean {
        if (j.optString("clase") != "entrada") return false
        val ev = try { LocalDateTime.parse(j.optString("evento")) } catch (_: Exception) { return false }
        val fin = if (j.optBoolean("eventoHora", true)) ev.plus(GRACIA_EVENTO) else ev.toLocalDate().plusDays(1).atStartOfDay()
        return ahora.isAfter(fin)
    }

    /** Las entradas y billetes cuyo evento ya ha pasado se archivan solos. */
    @Synchronized
    fun archivarVencidas() {
        val ahora = LocalDateTime.now()
        for (j in todas()) {
            if (j.optBoolean("archivada") || j.optBoolean("conservar") || !vencida(j, ahora)) continue
            j.put("archivada", true)
            Nucleo.escribir(archivo(j.optString("id")), j.toString(1))
        }
    }

    /** Carpetas de adjuntos de tarjetas que ya no existen (p. ej. se empezó a añadir una y no se guardó). */
    fun limpiarHuerfanos() {
        val ayer = System.currentTimeMillis() - 24 * 3600 * 1000L
        Nucleo.adjuntos.listFiles()?.forEach { d ->
            if (d.isDirectory && !archivo(d.name).exists() && d.lastModified() < ayer) d.deleteRecursively()
        }
    }

    /** Código de la moneda según la región del móvil (EUR, USD…); EUR si no se puede saber. */
    fun monedaDelMovil(): String = try {
        java.util.Currency.getInstance(java.util.Locale.getDefault()).currencyCode
    } catch (_: Exception) { "EUR" }

    /** Lo que pide la página al abrirse: tarjetas ordenadas (favoritas, luego las usadas hace menos), formatos y ajustes. */
    fun datosJson(): String {
        archivarVencidas()
        val hoy = LocalDate.now()
        val orden = compareByDescending<JSONObject> { it.optBoolean("favorita") }
            .thenByDescending { it.optLong("uso") }
            .thenByDescending { it.optLong("creada") }
        val a = JSONArray()
        for (j in todas().sortedWith(orden)) {
            val c = j.optString("caduca")
            if (fechaValida(c)) {
                val dias = ChronoUnit.DAYS.between(hoy, LocalDate.parse(c)).toInt()
                val avisos = j.optJSONArray("caducaAvisos")
                var umbral = 30
                if (avisos != null) for (i in 0 until avisos.length()) umbral = maxOf(umbral, avisos.optInt(i))
                j.put("_dias", dias)
                j.put("_caduca", if (dias < 0) "caducada" else if (dias <= umbral) "pronto" else "")
            }
            a.put(j)
        }
        return JSONObject()
            .put("tarjetas", a)
            .put("viajes", Viajes.todos())
            .put("formatos", JSONArray(Nucleo.FORMATOS.map { JSONArray().put(it.first).put(it.second) }))
            .put("ajustes", Nucleo.ajustes())
            .put("moneda", monedaDelMovil())
            .toString()
    }

    /** Los avisos de todas las tarjetas que no están archivadas (los que ya pasaron los quita quien los programa). */
    fun avisos(): List<Aviso> {
        val r = mutableListOf<Aviso>()
        val hora = Nucleo.horaAvisos()
        for (j in todas()) {
            if (j.optBoolean("archivada")) continue
            val id = j.optString("id")
            val nombre = j.optString("nombre")
            val ev: LocalDateTime? = if (j.optString("clase") == "entrada") fechaHora(j.optString("evento")) else null
            if (ev != null) {
                val conHora = j.optBoolean("eventoHora", true)
                val hm = ev.format(Nucleo.HM)
                // el día del evento: a la hora de los avisos, o una hora antes si el evento es más temprano
                var dia = ev.toLocalDate().atTime(hora)
                if (conHora && dia.isAfter(ev.minusHours(1))) dia = ev.minusHours(1)
                r += Aviso("$id:ev", dia, "${Nucleo.s(R.string.aviso_hoy)}: $nombre",
                    if (conHora) Nucleo.s(R.string.aviso_hoy_hora, hm) else Nucleo.s(R.string.aviso_hoy_sin_hora), id, "entradas")
                val previo = j.optInt("previo", 0)
                if (previo > 0) {
                    val cuando = if (previo == 1) Nucleo.s(R.string.aviso_manana) else Nucleo.n(R.plurals.aviso_en_dias, previo)
                    r += Aviso("$id:pre", ev.toLocalDate().minusDays(previo.toLong()).atTime(hora),
                        "$cuando: $nombre",
                        if (conHora) Nucleo.s(R.string.aviso_texto_hora, cuando, hm) else Nucleo.s(R.string.aviso_texto_sin_hora, cuando), id, "entradas")
                }
            }
            val c = j.optString("caduca")
            val avisos = j.optJSONArray("caducaAvisos")
            if (fechaValida(c) && avisos != null) {
                val fecha = LocalDate.parse(c)
                for (i in 0 until avisos.length()) {
                    val d = avisos.optInt(i, -1)
                    if (d < 0) continue
                    val texto = when (d) {
                        0 -> Nucleo.s(R.string.aviso_cad_hoy)
                        1 -> Nucleo.s(R.string.aviso_cad_manana)
                        else -> Nucleo.n(R.plurals.aviso_cad_en, d)
                    }
                    r += Aviso("$id:cad$d", fecha.minusDays(d.toLong()).atTime(hora), "$texto: $nombre",
                        Nucleo.s(R.string.aviso_cad_fecha, "${fecha.dayOfMonth}/${fecha.monthValue}/${fecha.year}"), id, "caducidad")
                }
            }
        }
        return r.sortedBy { it.cuando }
    }
}
