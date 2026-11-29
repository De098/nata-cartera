package io.github.de098.cartera

/**
 * Descodificador del «Flexible Content Barcode» (FCB) de la UIC: los datos de los billetes de tren europeos que
 * lleva el registro U_FLEX, codificados en ASN.1 PER sin alinear (UPER). Lee los esquemas de [FcbEsquemas] y devuelve
 * mapas (secuencias y elecciones), listas, números, textos y octetos. Solo descodifica: no comprueba firmas.
 * Si algo no cuadra con el esquema lanza una excepción y quien llama prueba con otra versión.
 */
internal object Fcb {
    private sealed class N
    private class Ent(val lo: Long?, val hi: Long?) : N()
    private class Ia5(val lo: Int?, val hi: Int?) : N()
    private object Utf8 : N()
    private object Bool : N()
    private object Octetos : N()
    private class Enum(val n: Int, val ext: Boolean) : N()
    private class Lista(val el: N) : N()
    private class Ref(val nombre: String) : N()
    private class Miembro(val nombre: String, val flag: Int, val tipo: N)
    private class Sec(val ext: Boolean, val miembros: List<Miembro>) : N()
    private class Elec(val ext: Boolean, val alts: List<Pair<String, N>>) : N()


    private val cache = HashMap<Int, Map<String, N>>()

    private fun esquema(version: Int): Map<String, N> = cache.getOrPut(version) {
        val lineas = if (version == 1) FcbEsquemas.V1 else FcbEsquemas.V3
        lineas.associate { l -> val i = l.indexOf('='); l.substring(0, i) to Parser(l.substring(i + 1)).nodo() }
    }

    private class Parser(val s: String) {
        var p = 0
        fun hasta(c: Char): String { val i = s.indexOf(c, p); val r = s.substring(p, i); p = i + 1; return r }
        fun nodo(): N {
            val c = s[p++]
            return when (c) {
                'I' -> Ent(null, null)
                'i' -> { val a = hasta(':').toLong(); val b = hasta(';').toLong(); Ent(a, b) }
                'A' -> Ia5(null, null)
                'a' -> { val a = hasta(':').toInt(); val b = hasta(';').toInt(); Ia5(a, b) }
                'U' -> Utf8
                'B' -> Bool
                'O' -> Octetos
                'e' -> { val t = hasta(';'); Enum(t.trimEnd('x').toInt(), t.endsWith("x")) }
                'q' -> Lista(nodo())
                'r' -> Ref(hasta(';'))
                't', 'T' -> {
                    p++  // {
                    val m = mutableListOf<Miembro>()
                    while (s[p] != '}') { val n = hasta(':'); val f = hasta(':').toInt(); m += Miembro(n, f, nodo()); p++ /* , */ }
                    p++
                    Sec(c == 'T', m)
                }
                'c', 'C' -> {
                    p++
                    val m = mutableListOf<Pair<String, N>>()
                    while (s[p] != '}') { val n = hasta(':'); m += n to nodo(); p++ }
                    p++
                    Elec(c == 'C', m)
                }
                else -> throw IllegalStateException("Esquema: $c")
            }
        }
    }

    private class Bits(val d: ByteArray, var pos: Int = 0, val fin: Int = d.size * 8) {
        fun bit(): Int {
            if (pos >= fin) throw IllegalStateException("Fin de datos")
            val b = (d[pos shr 3].toInt() shr (7 - (pos and 7))) and 1
            pos++; return b
        }
        fun bits(n: Int): Long { var r = 0L; repeat(n) { r = (r shl 1) or bit().toLong() }; return r }
        /** Longitud sin acotar: 7 bits, o 14 bits si empieza por 10 (la fragmentación no se admite). */
        fun largo(): Int {
            if (bit() == 0) return bits(7).toInt()
            if (bit() == 0) return bits(14).toInt()
            throw IllegalStateException("Fragmentación")
        }
        /** Número «normalmente pequeño» (índices y cantidades de extensiones). */
        fun pequeno(): Int = if (bit() == 0) bits(6).toInt() else largo()
    }

    private fun bitsPara(n: Long): Int { var b = 0; var x = n - 1; while (x > 0) { b++; x = x shr 1 }; return b }

    /** Descodifica `datos` como UicRailTicketData de esa versión del esquema (1 o 3). */
    fun descodificar(datos: ByteArray, version: Int): Map<String, Any?> {
        @Suppress("UNCHECKED_CAST")
        return valor(Ref("UicRailTicketData"), Bits(datos), esquema(version)) as Map<String, Any?>
    }

    private fun valor(n: N, b: Bits, es: Map<String, N>): Any? = when (n) {
        is Ref -> valor(es[n.nombre] ?: throw IllegalStateException("Tipo ${n.nombre}"), b, es)
        is Bool -> b.bit() == 1
        is Ent -> if (n.lo != null && n.hi != null) n.lo + b.bits(bitsPara(n.hi - n.lo + 1))
            else {
                val l = b.largo()
                if (l == 0 || l > 8) throw IllegalStateException("Entero")
                var r = if (b.bit() == 1) -1L else 0L
                repeat(l * 8 - 1) { r = (r shl 1) or b.bit().toLong() }
                r
            }
        is Ia5 -> {
            val cuantos = when {
                n.lo != null && n.hi != null && n.lo == n.hi -> n.lo
                n.lo != null && n.hi != null -> n.lo + b.bits(bitsPara((n.hi - n.lo + 1).toLong())).toInt()
                else -> b.largo()
            }
            val sb = StringBuilder()
            repeat(cuantos) { sb.append(b.bits(7).toInt().toChar()) }
            sb.toString()
        }
        is Utf8 -> { val l = b.largo(); String(ByteArray(l) { b.bits(8).toByte() }, Charsets.UTF_8) }
        is Octetos -> { val l = b.largo(); ByteArray(l) { b.bits(8).toByte() } }
        is Enum -> if (n.ext && b.bit() == 1) b.pequeno() else b.bits(bitsPara(n.n.toLong())).toInt()
        is Lista -> { val c = b.largo(); List(c) { valor(n.el, b, es) } }
        is Sec -> {
            val ext = n.ext && b.bit() == 1
            val presentes = n.miembros.map { it.flag == 0 || b.bit() == 1 }
            val r = LinkedHashMap<String, Any?>()
            n.miembros.forEachIndexed { i, m -> if (presentes[i]) r[m.nombre] = valor(m.tipo, b, es) }
            if (ext) saltarExtensiones(b)
            r
        }
        is Elec -> {
            if (n.ext && b.bit() == 1) { b.pequeno(); val l = b.largo(); b.pos += l * 8; mapOf<String, Any?>() }
            else {
                val i = b.bits(bitsPara(n.alts.size.toLong())).toInt()
                val a = n.alts.getOrNull(i) ?: throw IllegalStateException("Elección")
                mapOf(a.first to valor(a.second, b, es))
            }
        }
    }

    /** Las adiciones de una versión más nueva del esquema: se leen sus longitudes y se saltan. */
    private fun saltarExtensiones(b: Bits) {
        val cuantas = b.pequeno() + 1
        val marcas = List(cuantas) { b.bit() == 1 }
        for (m in marcas) if (m) { val l = b.largo(); b.pos += l * 8 }
    }
}
