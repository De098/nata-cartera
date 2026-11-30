package io.github.de098.cartera

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Los «viajes»: un nombre («Roma, marzo») que agrupa varias entradas o billetes (ida y vuelta, avión + tren…).
 * Solo se guarda la lista de viajes, en viajes.json: [{id, nombre, transporte?}]. Cada entrada apunta a su viaje con el campo
 * «viaje» (el id); los tramos y sus fechas salen de las propias entradas. Aquí solo hay lectura y escritura del
 * archivo (con candado propio y sin llamar a [Tarjetas], para que no haya bloqueos cruzados); lo que toca a las
 * tarjetas (desagrupar, archivar, limpiar) está en [Tarjetas]. Los datos viejos, sin viajes.json, siguen valiendo.
 */
object Viajes {
    private val archivo get() = File(Nucleo.base, "viajes.json")

    /** Un nombre de viaje válido: sin espacios de más y de 60 letras como mucho; vacío = no vale. */
    private fun limpio(n: String): String = n.trim().replace(Regex("\\s+"), " ").take(60)

    /** La lista tal cual está guardada, saneada (ids y nombres válidos, sin repetir ids). */
    @Synchronized
    fun todos(): JSONArray {
        val r = JSONArray()
        val vistos = mutableSetOf<String>()
        val a = try { JSONArray(archivo.readText()) } catch (_: Exception) { return r }
        for (i in 0 until a.length()) {
            val o = a.optJSONObject(i) ?: continue
            val id = o.optString("id"); val n = limpio(o.optString("nombre"))
            if (!Nucleo.ID.matches(id) || n.isEmpty() || !vistos.add(id)) continue
            val o2 = JSONObject().put("id", id).put("nombre", n)
            o.optString("transporte").takeIf { it in Nucleo.TRANSPORTES }?.let { o2.put("transporte", it) }
            r.put(o2)
        }
        return r
    }

    fun existe(id: String): Boolean {
        if (!Nucleo.ID.matches(id)) return false
        val a = todos()
        return (0 until a.length()).any { a.getJSONObject(it).getString("id") == id }
    }

    @Synchronized
    private fun escribir(a: JSONArray) = Nucleo.escribir(archivo, a.toString(1))

    /** Crea un viaje y devuelve su id; si ya hay uno con ese nombre (sin mirar mayúsculas) devuelve el que había. */
    @Synchronized
    fun crear(nombre: String): String {
        val n = limpio(nombre)
        if (n.isEmpty()) throw ErrorUsuario(Nucleo.s(R.string.err_pon_nombre))
        val a = todos()
        for (i in 0 until a.length()) {
            val o = a.getJSONObject(i)
            if (o.getString("nombre").equals(n, ignoreCase = true)) return o.getString("id")
        }
        val id = Nucleo.nuevoId()
        a.put(JSONObject().put("id", id).put("nombre", n))
        escribir(a)
        return id
    }

    @Synchronized
    fun renombrar(id: String, nombre: String, transporte: String? = null) {
        val n = limpio(nombre)
        if (n.isEmpty()) throw ErrorUsuario(Nucleo.s(R.string.err_pon_nombre))
        val a = todos()
        for (i in 0 until a.length()) { val o = a.getJSONObject(i); if (o.getString("id") == id) {
            o.put("nombre", n)
            // transporte del viaje: null = no se toca; vacío = ninguno (entonces vale el de sus billetes si coinciden)
            if (transporte != null) { if (transporte in Nucleo.TRANSPORTES) o.put("transporte", transporte) else o.remove("transporte") }
        } }
        escribir(a)
    }

    /** Deja solo los viajes cuyo id está en [conservar] (quita los que se han quedado sin tramos). */
    @Synchronized
    fun dejar(conservar: Set<String>) {
        val a = todos()
        val b = JSONArray()
        for (i in 0 until a.length()) if (a.getJSONObject(i).getString("id") in conservar) b.put(a.getJSONObject(i))
        if (b.length() != a.length()) escribir(b)
    }

    /** Copias e envíos: añade los viajes que llegan y no están (por id). Lo que ya hay no se cambia. */
    @Synchronized
    fun unir(nuevos: JSONArray?) {
        if (nuevos == null) return
        val a = todos()
        val ids = (0 until a.length()).map { a.getJSONObject(it).getString("id") }.toMutableSet()
        var cambia = false
        for (i in 0 until nuevos.length()) {
            val o = nuevos.optJSONObject(i) ?: continue
            val id = o.optString("id"); val n = limpio(o.optString("nombre"))
            if (!Nucleo.ID.matches(id) || n.isEmpty() || !ids.add(id)) continue
            val o2 = JSONObject().put("id", id).put("nombre", n)
            o.optString("transporte").takeIf { it in Nucleo.TRANSPORTES }?.let { o2.put("transporte", it) }
            a.put(o2); cambia = true
        }
        if (cambia) escribir(a)
    }

    /** Solo los viajes de esa lista de ids (para enviar una entrada suelta con su viaje). */
    fun de(ids: Set<String>): JSONArray {
        val a = todos(); val b = JSONArray()
        for (i in 0 until a.length()) if (a.getJSONObject(i).getString("id") in ids) b.put(a.getJSONObject(i))
        return b
    }
}
