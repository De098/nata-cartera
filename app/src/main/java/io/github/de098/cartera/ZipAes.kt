package io.github.de098.cartera

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Calendar
import java.util.zip.Deflater
import java.util.zip.DeflaterOutputStream
import java.util.zip.Inflater
import java.util.zip.InflaterInputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Una entrada de la copia: su nombre dentro del .zip y cómo se lee su contenido (se llama una sola vez). */
class EntradaZip(val nombre: String, val abrir: () -> InputStream)

/** La contraseña no abre el archivo (la comprobación de 2 bytes o la de la cabecera ZipCrypto no cuadra). */
class ClaveIncorrecta : Exception()

/** El .zip está dañado o usa algo que no se admite (ZIP64, método raro…). */
class ZipDanado(mensaje: String) : Exception(mensaje)

/**
 * .zip cifrado con AES al estilo WinZip (AE-2), el mismo que usa Catima y que abren 7-Zip y los gestores de archivos.
 * Solo java.util.zip, javax.crypto y java.security: nada de librerías. Especificación: winzip.com/en/support/aes-encryption
 *
 * Por entrada: sal (16 B) + verificación (2 B) + datos cifrados con AES-256 en CTR + HMAC-SHA1 (10 primeros bytes).
 * La clave sale de PBKDF2-HMAC-SHA1 (1000 vueltas) con la contraseña en UTF-8: 32 B de clave AES, 32 B de clave HMAC y 2 de verificación.
 * El contador de CTR es de 16 bytes LITTLE-ENDIAN y empieza en 1 (por eso no vale «AES/CTR» de Java, que es big-endian).
 */
object ZipAes {
    private const val ITERACIONES = 1000
    private const val FIRMA_LOCAL = 0x04034b50L
    private const val FIRMA_CENTRAL = 0x02014b50L
    private const val FIRMA_FIN = 0x06054b50L
    private const val MAX32 = 0xFFFFFFFFL

    // ---------------------------------------------------------------- utilidades

    private fun u16(b: ByteArray, i: Int) = (b[i].toInt() and 0xFF) or ((b[i + 1].toInt() and 0xFF) shl 8)
    private fun u32(b: ByteArray, i: Int) = u16(b, i).toLong() or (u16(b, i + 2).toLong() shl 16)

    private fun ByteArrayOutputStream.p16(v: Int) { write(v and 0xFF); write((v ushr 8) and 0xFF) }
    private fun ByteArrayOutputStream.p32(v: Long) { p16((v and 0xFFFF).toInt()); p16(((v ushr 16) and 0xFFFF).toInt()) }

    /** PBKDF2-HMAC-SHA1 hecho a mano sobre los bytes UTF-8 (el de Android convierte los char y falla con no ASCII). */
    private fun pbkdf2(clave: ByteArray, sal: ByteArray, iteraciones: Int, largo: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA1")
        mac.init(SecretKeySpec(clave, "HmacSHA1"))
        val salida = ByteArray(largo)
        var pos = 0
        var bloque = 1
        while (pos < largo) {
            mac.update(sal)
            mac.update(byteArrayOf((bloque ushr 24).toByte(), (bloque ushr 16).toByte(), (bloque ushr 8).toByte(), bloque.toByte()))
            var u = mac.doFinal()
            val t = u.copyOf()
            for (i in 1 until iteraciones) {
                u = mac.doFinal(u)
                for (j in t.indices) t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
            }
            val n = minOf(t.size, largo - pos)
            System.arraycopy(t, 0, salida, pos, n)
            pos += n
            bloque++
        }
        return salida
    }

    /** Flujo de AES en CTR con contador little-endian desde 1: se aplica con XOR igual para cifrar que para descifrar. */
    private class Ctr(clave: ByteArray) {
        private val aes = Cipher.getInstance("AES/ECB/NoPadding").also { it.init(Cipher.ENCRYPT_MODE, SecretKeySpec(clave, "AES")) }
        private val contador = ByteArray(16).also { it[0] = 1 }
        private var flujo = ByteArray(16)
        private var usado = 16

        fun procesar(b: ByteArray, desde: Int, n: Int) {
            for (i in desde until desde + n) {
                if (usado == 16) {
                    flujo = aes.doFinal(contador)
                    for (k in 0 until 16) { contador[k] = (contador[k] + 1).toByte(); if (contador[k] != 0.toByte()) break }
                    usado = 0
                }
                b[i] = (b[i].toInt() xor flujo[usado].toInt()).toByte()
                usado++
            }
        }
    }

    /** Cuenta los bytes escritos (el directorio central necesita saber dónde empieza cada entrada). */
    private class Cuenta(private val o: OutputStream) : OutputStream() {
        var n = 0L
        override fun write(b: Int) { o.write(b); n++ }
        override fun write(b: ByteArray, off: Int, len: Int) { o.write(b, off, len); n += len }
        override fun flush() = o.flush()
        override fun close() = o.close()
    }

    // ---------------------------------------------------------------- escribir

    private class Registro(val nombre: ByteArray, val comprimido: Long, val sinComprimir: Long, val pos: Long)

    /**
     * Escribe un .zip con todas las entradas cifradas. La salida del selector de archivos no permite volver atrás,
     * así que cada entrada se comprime antes a un archivo temporal en [cache] (para saber su tamaño) y de ahí se cifra.
     */
    fun escribir(entradas: List<EntradaZip>, clave: String, salida: OutputStream, cache: File) {
        if (clave.isEmpty()) throw IllegalArgumentException("contraseña vacía")
        if (entradas.size > 65535) throw IOException("demasiadas entradas")
        val pw = clave.toByteArray(Charsets.UTF_8)
        val azar = SecureRandom()
        val o = Cuenta(salida)
        val (hora, fecha) = horaDos()
        val registros = ArrayList<Registro>()
        val buf = ByteArray(64 * 1024)

        for (e in entradas) {
            val tmp = File.createTempFile("zipaes", ".tmp", cache)
            try {
                // 1) comprimir (deflate crudo) al temporal
                var sin = 0L
                val def = Deflater(Deflater.DEFAULT_COMPRESSION, true)
                try {
                    DeflaterOutputStream(tmp.outputStream().buffered(), def).use { d ->
                        e.abrir().use { i ->
                            while (true) {
                                val n = i.read(buf)
                                if (n < 0) break
                                sin += n
                                d.write(buf, 0, n)
                            }
                        }
                    }
                } finally { def.end() }
                val comp = 16L + 2 + tmp.length() + 10
                if (sin > MAX32 || comp > MAX32) throw IOException("entrada demasiado grande (sin ZIP64)")

                // 2) claves de esta entrada
                val sal = ByteArray(16).also { azar.nextBytes(it) }
                val k = pbkdf2(pw, sal, ITERACIONES, 66)
                val ctr = Ctr(k.copyOfRange(0, 32))
                val mac = Mac.getInstance("HmacSHA1").also { it.init(SecretKeySpec(k, 32, 32, "HmacSHA1")) }

                // 3) cabecera local y datos
                val nombre = e.nombre.toByteArray(Charsets.UTF_8)
                val pos = o.n
                val cab = ByteArrayOutputStream()
                cab.p32(FIRMA_LOCAL); cab.p16(51); cab.p16(0x0801); cab.p16(99); cab.p16(hora); cab.p16(fecha)
                cab.p32(0)                       // CRC-32 = 0 (AE-2)
                cab.p32(comp); cab.p32(sin)
                cab.p16(nombre.size); cab.p16(extraAes().size)
                cab.write(nombre); cab.write(extraAes())
                o.write(cab.toByteArray())
                o.write(sal)
                o.write(k, 64, 2)                // verificación
                tmp.inputStream().buffered().use { i ->
                    while (true) {
                        val n = i.read(buf)
                        if (n < 0) break
                        ctr.procesar(buf, 0, n)
                        mac.update(buf, 0, n)
                        o.write(buf, 0, n)
                    }
                }
                o.write(mac.doFinal(), 0, 10)
                registros.add(Registro(nombre, comp, sin, pos))
            } finally { tmp.delete() }
        }

        // directorio central y su final
        val inicio = o.n
        val c = ByteArrayOutputStream()
        for (r in registros) {
            c.p32(FIRMA_CENTRAL); c.p16(51); c.p16(51); c.p16(0x0801); c.p16(99); c.p16(hora); c.p16(fecha)
            c.p32(0); c.p32(r.comprimido); c.p32(r.sinComprimir)
            c.p16(r.nombre.size); c.p16(extraAes().size); c.p16(0)   // nombre, extra, comentario
            c.p16(0); c.p16(0); c.p32(0)                              // disco, atributos internos y externos
            c.p32(r.pos)
            c.write(r.nombre); c.write(extraAes())
        }
        val tam = c.size().toLong()
        if (inicio + tam > MAX32) throw IOException("copia demasiado grande (sin ZIP64)")
        c.p32(FIRMA_FIN); c.p16(0); c.p16(0); c.p16(registros.size); c.p16(registros.size)
        c.p32(tam); c.p32(inicio); c.p16(0)
        o.write(c.toByteArray())
        o.flush()
    }

    /** Campo extra 0x9901: versión AE-2, «AE», fuerza AES-256 y método real (8 = deflate). */
    private fun extraAes(): ByteArray = byteArrayOf(
        0x01, 0x99.toByte(), 0x07, 0x00, 0x02, 0x00, 'A'.code.toByte(), 'E'.code.toByte(), 0x03, 0x08, 0x00)

    /** Hora y fecha de ahora en formato DOS. */
    private fun horaDos(): Pair<Int, Int> {
        val c = Calendar.getInstance()
        val y = (c.get(Calendar.YEAR) - 1980).coerceIn(0, 127)
        val hora = (c.get(Calendar.HOUR_OF_DAY) shl 11) or (c.get(Calendar.MINUTE) shl 5) or (c.get(Calendar.SECOND) / 2)
        val fecha = (y shl 9) or ((c.get(Calendar.MONTH) + 1) shl 5) or c.get(Calendar.DAY_OF_MONTH)
        return Pair(hora, fecha)
    }

    // ---------------------------------------------------------------- leer y descifrar

    private class Central(
        val nombre: String, val flags: Int, val metodo: Int, val hora: Int, val crc: Long,
        val comprimido: Long, val pos: Long, val extra: ByteArray,
    )

    private fun leerCentral(r: RandomAccessFile): List<Central> {
        val largo = r.length()
        val n = minOf(largo, 65557L).toInt()
        if (n < 22) throw ZipDanado("muy corto")
        val fin = ByteArray(n)
        r.seek(largo - n); r.readFully(fin)
        var i = n - 22
        while (i >= 0 && u32(fin, i) != FIRMA_FIN) i--
        if (i < 0) throw ZipDanado("sin final de directorio")
        val tam = u32(fin, i + 12)
        val pos = u32(fin, i + 16)
        if (pos == MAX32 || tam == MAX32 || tam > 16L * 1024 * 1024) throw ZipDanado("ZIP64 o directorio enorme")
        val dc = ByteArray(tam.toInt())
        r.seek(pos); r.readFully(dc)
        val lista = ArrayList<Central>()
        var p = 0
        while (p + 46 <= dc.size && u32(dc, p) == FIRMA_CENTRAL) {
            val nl = u16(dc, p + 28); val el = u16(dc, p + 30); val cl = u16(dc, p + 32)
            if (p + 46 + nl + el + cl > dc.size) throw ZipDanado("directorio cortado")
            val comp = u32(dc, p + 20); val sin = u32(dc, p + 24); val lho = u32(dc, p + 42)
            if (comp == MAX32 || sin == MAX32 || lho == MAX32) throw ZipDanado("ZIP64")
            lista.add(Central(String(dc, p + 46, nl, Charsets.UTF_8), u16(dc, p + 8), u16(dc, p + 10), u16(dc, p + 12),
                u32(dc, p + 16), comp, lho, dc.copyOfRange(p + 46 + nl, p + 46 + nl + el)))
            p += 46 + nl + el + cl
        }
        return lista
    }

    /** Un trozo del archivo (posición y largo) como InputStream; solo se lee de uno en uno. */
    private class Trozo(private val r: RandomAccessFile, private val desde: Long, private val largo: Long) : InputStream() {
        private var leido = 0L
        override fun read(): Int { val b = ByteArray(1); return if (read(b, 0, 1) < 0) -1 else b[0].toInt() and 0xFF }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (leido >= largo) return -1
            val n = minOf(len.toLong(), largo - leido).toInt()
            r.seek(desde + leido)
            val x = r.read(b, off, n)
            if (x < 0) throw ZipDanado("archivo cortado")
            leido += x
            return x
        }
    }

    /** Descifra al vuelo con AES-CTR lo que lee de [o]. */
    private class DescifraAes(private val o: InputStream, private val ctr: Ctr) : InputStream() {
        override fun read(): Int { val b = ByteArray(1); return if (read(b, 0, 1) < 0) -1 else b[0].toInt() and 0xFF }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = o.read(b, off, len)
            if (n > 0) ctr.procesar(b, off, n)
            return n
        }
    }

    /** Claves del cifrado clásico de PKWARE (ZipCrypto). */
    private class ClavesPk(clave: ByteArray) {
        private var k0 = 305419896
        private var k1 = 591751049
        private var k2 = 878082192
        init { for (b in clave) actualizar(b.toInt() and 0xFF) }

        private fun crc(c: Int, b: Int) = TABLA[(c xor b) and 0xFF] xor (c ushr 8)
        private fun actualizar(b: Int) {
            k0 = crc(k0, b)
            k1 = (k1 + (k0 and 0xFF)) * 134775813 + 1
            k2 = crc(k2, k1 ushr 24)
        }
        fun descifrar(c: Int): Int {
            val t = (k2 or 2) and 0xFFFF
            val p = c xor (((t * (t xor 1)) ushr 8) and 0xFF)
            actualizar(p)
            return p
        }
        companion object {
            val TABLA = IntArray(256) { n ->
                var c = n
                repeat(8) { c = if (c and 1 != 0) (c ushr 1) xor 0xEDB88320.toInt() else c ushr 1 }
                c
            }
        }
    }

    private class DescifraPk(private val o: InputStream, private val k: ClavesPk) : InputStream() {
        override fun read(): Int { val b = ByteArray(1); return if (read(b, 0, 1) < 0) -1 else b[0].toInt() and 0xFF }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = o.read(b, off, len)
            for (i in off until off + maxOf(n, 0)) b[i] = k.descifrar(b[i].toInt() and 0xFF).toByte()
            return n
        }
    }

    /** Busca en los campos extra el 0x9901 de AES: (fuerza, método real) o null si no está. */
    private fun datosAes(extra: ByteArray): Pair<Int, Int>? {
        var p = 0
        while (p + 4 <= extra.size) {
            val id = u16(extra, p); val tam = u16(extra, p + 2)
            if (id == 0x9901 && tam >= 7 && p + 4 + 7 <= extra.size)
                return Pair(extra[p + 8].toInt() and 0xFF, u16(extra, p + 9))
            p += 4 + tam
        }
        return null
    }

    /** Lo que sale al descomprimir según el método real (0 = guardado, 8 = deflate crudo). */
    private fun volcar(entrada: InputStream, metodo: Int, z: ZipOutputStream) {
        when (metodo) {
            0 -> entrada.copyTo(z)
            8 -> {
                val inf = Inflater(true)
                try { InflaterInputStream(entrada, inf, 64 * 1024).copyTo(z) } finally { inf.end() }
            }
            else -> throw ZipDanado("método $metodo no admitido")
        }
    }

    /**
     * Abre un .zip con contraseña (AES de WinZip AE-1/AE-2 con 128, 192 o 256 bits, o el ZipCrypto clásico) y deja en
     * [destino] un .zip normal con las mismas entradas ya descifradas. Las entradas sin cifrar se copian tal cual.
     * Lanza [ClaveIncorrecta] si la contraseña no vale y [ZipDanado] (u otra excepción) si el archivo está mal.
     */
    fun descifrarACopiaPlana(archivoCifrado: File, clave: String, destino: File) {
        if (clave.isEmpty()) throw ClaveIncorrecta()
        val pw = clave.toByteArray(Charsets.UTF_8)
        RandomAccessFile(archivoCifrado, "r").use { r ->
            val entradas = leerCentral(r)
            ZipOutputStream(destino.outputStream().buffered()).use { z ->
                for (c in entradas) {
                    if (c.nombre.endsWith("/")) continue
                    r.seek(c.pos)
                    val lh = ByteArray(30)
                    r.readFully(lh)
                    if (u32(lh, 0) != FIRMA_LOCAL) throw ZipDanado("cabecera local")
                    val datos = c.pos + 30 + u16(lh, 26) + u16(lh, 28)
                    if (datos + c.comprimido > r.length()) throw ZipDanado("entrada cortada")
                    z.putNextEntry(ZipEntry(c.nombre))
                    when {
                        c.metodo == 99 -> entradaAes(r, c, datos, pw, z)
                        c.flags and 1 != 0 -> entradaPk(r, c, datos, pw, z)
                        else -> volcar(Trozo(r, datos, c.comprimido), c.metodo, z)
                    }
                    z.closeEntry()
                }
            }
        }
    }

    private fun entradaAes(r: RandomAccessFile, c: Central, datos: Long, pw: ByteArray, z: ZipOutputStream) {
        val (fuerza, real) = datosAes(c.extra) ?: throw ZipDanado("falta el campo AES")
        if (fuerza !in 1..3) throw ZipDanado("fuerza AES")
        val largoSal = 4 + 4 * fuerza            // 8, 12 o 16
        val largoClave = 8 + 8 * fuerza          // 16, 24 o 32
        val cifrado = c.comprimido - largoSal - 2 - 10
        if (cifrado < 0) throw ZipDanado("entrada AES muy corta")
        val cab = ByteArray(largoSal + 2)
        r.seek(datos); r.readFully(cab)
        val sal = cab.copyOfRange(0, largoSal)
        val k = pbkdf2(pw, sal, ITERACIONES, 2 * largoClave + 2)
        if (cab[largoSal] != k[2 * largoClave] || cab[largoSal + 1] != k[2 * largoClave + 1]) throw ClaveIncorrecta()
        val posCifrado = datos + largoSal + 2

        // primero la autenticación (HMAC sobre lo cifrado), después se descifra
        val mac = Mac.getInstance("HmacSHA1").also { it.init(SecretKeySpec(k, largoClave, largoClave, "HmacSHA1")) }
        val buf = ByteArray(64 * 1024)
        Trozo(r, posCifrado, cifrado).use { i ->
            while (true) { val n = i.read(buf); if (n < 0) break; mac.update(buf, 0, n) }
        }
        val esperado = ByteArray(10)
        r.seek(posCifrado + cifrado); r.readFully(esperado)
        if (!MessageDigest.isEqual(esperado, mac.doFinal().copyOf(10))) throw ZipDanado("HMAC no coincide")

        volcar(DescifraAes(Trozo(r, posCifrado, cifrado), Ctr(k.copyOfRange(0, largoClave))), real, z)
    }

    private fun entradaPk(r: RandomAccessFile, c: Central, datos: Long, pw: ByteArray, z: ZipOutputStream) {
        if (c.comprimido < 12) throw ZipDanado("entrada ZipCrypto muy corta")
        val claves = ClavesPk(pw)
        val cab = ByteArray(12)
        r.seek(datos); r.readFully(cab)
        for (i in cab.indices) cab[i] = claves.descifrar(cab[i].toInt() and 0xFF).toByte()
        val ultimo = cab[11].toInt() and 0xFF
        val porCrc = ((c.crc ushr 24) and 0xFF).toInt()
        val porHora = (c.hora ushr 8) and 0xFF
        val vale = if (c.flags and 8 != 0) (ultimo == porHora || ultimo == porCrc) else ultimo == porCrc
        if (!vale) throw ClaveIncorrecta()
        try {
            volcar(DescifraPk(Trozo(r, datos + 12, c.comprimido - 12), claves), c.metodo, z)
        } catch (e: java.util.zip.ZipException) {
            throw ClaveIncorrecta()   // la comprobación de 1 byte deja pasar 1 de cada 256 contraseñas malas
        }
    }
}
