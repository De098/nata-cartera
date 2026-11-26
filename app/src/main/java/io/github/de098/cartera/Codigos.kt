package io.github.de098.cartera

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.EncodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.MultiFormatReader
import com.google.zxing.MultiFormatWriter
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.Result
import com.google.zxing.ResultMetadataType
import com.google.zxing.common.BitMatrix
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer

/**
 * Códigos de barras y QR con ZXing (Java puro, sin red): dibujarlos (como SVG, que la página enseña con una etiqueta
 * img) y leerlos de una foto. La cámara en directo está en [EscanerActivity].
 */
object Codigos {
    /** Los formatos que se pueden dibujar (todos menos «NINGUNO»), por su clave. */
    private val FORMATOS: Map<String, BarcodeFormat> = Nucleo.CLAVES
        .filter { it != "NINGUNO" }
        .associate { it to BarcodeFormat.valueOf(it) }

    /** Códigos de una sola fila de barras: se dibujan estirando la fila hacia abajo. */
    private val UNIDIMENSIONALES = setOf(
        BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODE_93, BarcodeFormat.ITF, BarcodeFormat.CODABAR)

    /** Los que sabe leer el escáner (los mismos que sabe dibujar). */
    val LECTURA: List<BarcodeFormat> = FORMATOS.values.toList()

    /** Clave del formato leído, o «NINGUNO» si es uno que no se puede dibujar de vuelta. */
    fun claveDe(f: BarcodeFormat?): String = if (f != null && FORMATOS.containsKey(f.name)) f.name else "NINGUNO"

    private fun ayuda(clave: String): String = when (clave) {
        "EAN_13" -> Nucleo.s(R.string.ayuda_ean13)
        "EAN_8" -> Nucleo.s(R.string.ayuda_ean8)
        "UPC_A" -> Nucleo.s(R.string.ayuda_upca)
        "UPC_E" -> Nucleo.s(R.string.ayuda_upce)
        "ITF" -> Nucleo.s(R.string.ayuda_itf)
        "CODE_39" -> Nucleo.s(R.string.ayuda_code39)
        "CODABAR" -> Nucleo.s(R.string.ayuda_codabar)
        "CODE_128" -> Nucleo.s(R.string.ayuda_code128)
        "DATA_MATRIX", "AZTEC", "PDF_417", "QR_CODE" -> Nucleo.s(R.string.ayuda_texto)
        else -> Nucleo.s(R.string.ayuda_otro)
    }

    /** null si el número se puede dibujar con ese tipo; si no, por qué no (en el idioma del móvil). */
    fun validar(clave: String, contenido: String, bin: Boolean = false): String? {
        if (contenido.isEmpty()) return Nucleo.s(R.string.err_falta_numero)
        return try { matriz(clave, contenido, bin); null } catch (_: Exception) { Nucleo.s(R.string.err_no_vale, nombre(clave), ayuda(clave)) }
    }

    private fun nombre(clave: String) = Nucleo.FORMATOS.firstOrNull { it.first == clave }?.second ?: clave

    /** `bin`: el contenido es binario (cada carácter es un octeto, como lo da la lectura): se dibuja en ISO-8859-1 y no en UTF-8. */
    private fun matriz(clave: String, contenido: String, bin: Boolean = false): BitMatrix {
        val f = FORMATOS[clave] ?: throw ErrorUsuario(Nucleo.s(R.string.err_tipo_desconocido))
        val pistas = mapOf<EncodeHintType, Any>(EncodeHintType.MARGIN to 0, EncodeHintType.CHARACTER_SET to (if (bin) "ISO-8859-1" else "UTF-8"))
        return MultiFormatWriter().encode(contenido, f, 0, 0, pistas)
    }

    /** El código dibujado como SVG (negro sobre blanco, con su margen en blanco). Lanza si no se puede. */
    fun svg(clave: String, contenido: String, bin: Boolean = false): String {
        val f = FORMATOS[clave] ?: throw ErrorUsuario(Nucleo.s(R.string.err_tipo_desconocido))
        val m = try { matriz(clave, contenido, bin) } catch (e: Exception) { throw ErrorUsuario(Nucleo.s(R.string.err_no_dibujar)) }
        val w = m.width
        val unidim = f in UNIDIMENSIONALES
        val alto = if (unidim) maxOf(30, (w * 0.4).toInt()) else m.height
        val mx = if (unidim) 10 else 4
        val my = if (unidim) 4 else 4
        val d = StringBuilder()
        for (y in 0 until m.height) {
            var x = 0
            while (x < w) {
                if (!m[x, y]) { x++; continue }
                var fin = x
                while (fin < w && m[fin, y]) fin++
                val largo = fin - x
                if (unidim) d.append("M$x,0h${largo}v${alto}h-${largo}z") else d.append("M$x,${y}h${largo}v1h-${largo}z")
                x = fin
            }
            if (unidim) break   // una fila basta: se estira
        }
        val ancho = w + 2 * mx
        val altoTotal = alto + 2 * my
        return "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"${-mx} ${-my} $ancho $altoTotal\" " +
            "shape-rendering=\"crispEdges\"><rect x=\"${-mx}\" y=\"${-my}\" width=\"$ancho\" height=\"$altoTotal\" fill=\"#fff\"/>" +
            "<path fill=\"#000\" d=\"$d\"/></svg>"
    }

    /** Un código leído: el texto, la clave de su tipo y, si el código es binario, sus octetos en bruto (si no, null). */
    class Leido(val texto: String, val tipo: String, val bytes: ByteArray? = null)

    /**
     * Los octetos del código si no son simplemente el texto en UTF-8 (billetes UIC y similares): los segmentos de bytes
     * de ZXing o, si no hay, el texto como ISO-8859-1 (así lo descodifica ZXing en Aztec y PDF417).
     */
    private fun bytesDe(r: Result): ByteArray? {
        val texto = r.text ?: return null
        val seg = r.resultMetadata?.get(ResultMetadataType.BYTE_SEGMENTS) as? List<*>
        val b: ByteArray = if (seg != null && seg.isNotEmpty() && seg.all { it is ByteArray }) {
            val o = java.io.ByteArrayOutputStream(); seg.forEach { o.write(it as ByteArray) }; o.toByteArray()
        } else if (texto.all { it.code < 256 }) texto.toByteArray(Charsets.ISO_8859_1) else return null
        return if (b.contentEquals(texto.toByteArray(Charsets.UTF_8))) null else b
    }

    private fun lector() = MultiFormatReader().apply {
        setHints(mapOf<DecodeHintType, Any>(DecodeHintType.POSSIBLE_FORMATS to LECTURA, DecodeHintType.TRY_HARDER to true))
    }

    /** Intenta leer un código de esa imagen en claro y en negativo, con dos binarizadores. null si no hay. */
    fun leer(fuente: LuminanceSource): Leido? {
        val intentos = listOf<() -> BinaryBitmap>(
            { BinaryBitmap(HybridBinarizer(fuente)) },
            { BinaryBitmap(GlobalHistogramBinarizer(fuente)) },
            { BinaryBitmap(HybridBinarizer(fuente.invert())) },
        )
        for (i in intentos) {
            val r = try { lector().decodeWithState(i()) } catch (_: Exception) { null }
            if (r != null) return Leido(r.text, claveDe(r.barcodeFormat), bytesDe(r))
        }
        return null
    }

    /** Lee el código de una foto o captura de la galería (el sistema da el archivo; no hace falta permiso de almacenamiento). */
    fun leerImagen(cr: ContentResolver, uri: Uri): Leido? {
        val medidas = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, medidas) }
        if (medidas.outWidth <= 0) return null
        var reduccion = 1
        while (maxOf(medidas.outWidth, medidas.outHeight) / reduccion > 2400) reduccion *= 2
        val opciones = BitmapFactory.Options().apply { inSampleSize = reduccion }
        val bmp = cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opciones) } ?: return null
        try {
            leerBitmap(bmp)?.let { return it }
            // a veces una foto muy grande se lee mejor más pequeña
            val lado = maxOf(bmp.width, bmp.height)
            for (objetivo in listOf(1400, 800)) {
                if (lado <= objetivo) continue
                val k = objetivo.toFloat() / lado
                val chico = Bitmap.createScaledBitmap(bmp, (bmp.width * k).toInt().coerceAtLeast(1), (bmp.height * k).toInt().coerceAtLeast(1), true)
                val r = leerBitmap(chico)
                if (chico !== bmp) chico.recycle()
                if (r != null) return r
            }
            return null
        } finally { bmp.recycle() }
    }

    fun leerBitmap(b: Bitmap): Leido? {
        val px = IntArray(b.width * b.height)
        b.getPixels(px, 0, b.width, 0, 0, b.width, b.height)
        return leer(RGBLuminanceSource(b.width, b.height, px))
    }
}
