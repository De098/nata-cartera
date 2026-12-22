/* Cartera: la página. Pide los datos a la app con fetch("/cartera/…") (local.js los lleva al puente «Cartera»);
   lo que necesita del sistema (cámara, galería, archivos, brillo…) lo pide al puente, y las respuestas llegan a
   window.alNativo({tipo: …}). Todo en el móvil, sin internet. */
"use strict";

const $ = s => document.querySelector(s);
const puente = window.Cartera || null;   // null si la página se abre fuera de la app (pruebas)

// ---------------------------------------------------------------- utilidades

const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const DIAS = TEXTOS[IDIOMA].dias;     // textos.js: nombres de días y meses en el idioma elegido
const MESES = TEXTOS[IDIOMA].meses;
const COLORES = ["", "#e01b24", "#ff7800", "#f6d32d", "#2ec27e", "#3584e4", "#9141ac", "#986a44", "#241f31"];
const NOMBRES_COLOR = {"": tr("c_ninguno"), "#e01b24": tr("c_rojo"), "#ff7800": tr("c_naranja"), "#f6d32d": tr("c_amarillo"), "#2ec27e": tr("c_verde"),
  "#3584e4": tr("c_azul"), "#9141ac": tr("c_morado"), "#986a44": tr("c_marron"), "#241f31": tr("c_negro")};
const OPC_CADUCA = [[0, tr("mismo_dia")], ...[1, 7, 15, 30, 60, 90].map(d => [d, tr("antes", d)])];
const OPC_PREVIO = [[0, tr("sin_previo")], ...[1, 2, 3, 7].map(d => [d, tr("antes", d)])];

function genId() {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}

/** Letra blanca u oscura según lo claro que sea el fondo (para que siempre se lea bien). */
function contraste(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  if (!m) return "#241f31";
  const l = (0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16)) / 255;
  return l > 0.6 ? "#241f31" : "#ffffff";
}

function fechaLarga(iso) {   // "2026-12-14" → "lun 14 dic 2026" / "Mon 14 Dec 2026"
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${DIAS[new Date(y, m - 1, d).getDay()]} ${d} ${MESES[m - 1]} ${y}`;
}

function textoEvento(t) {
  if (!t.evento) return "";
  const hora = t.eventoHora !== false && t.evento.length >= 16 ? ", " + t.evento.slice(11, 16) : "";
  return fechaLarga(t.evento) + hora;
}

function textoCaduca(t) {
  if (!t.caduca) return "";
  const d = t._dias;
  let r = fechaLarga(t.caduca);
  if (typeof d === "number") {
    if (d < 0) r += ` (${d === -1 ? tr("cad_ayer") : tr("cad_hace", -d)})`;
    else if (d === 0) r += ` (${tr("cad_hoy")})`;
    else r += ` (${d === 1 ? tr("cad_manana") : tr("cad_faltan", d)})`;
  }
  return r;
}

async function api(ruta, metodo, cuerpo) {
  const r = await fetch(ruta, {method: metodo || "GET", body: cuerpo == null ? undefined : (typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo)), cache: "no-store"});
  const t = await r.text();
  if (!r.ok) throw new Error(t || tr("err_generico"));
  return t;
}

let tTost = 0;
/** Aviso abajo. Con «accion» ({texto, fn}) lleva un botón (p. ej. «Deshacer») y dura un poco más. */
function avisar(msj, accion) {
  const t = $("#toast");
  t.textContent = msj; t.hidden = false;
  if (accion) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = accion.texto;
    b.style.cssText = "margin-left:12px;min-height:40px;padding:0 12px;background:transparent;color:inherit;border:2px solid currentColor;border-radius:8px;font-weight:700";
    b.addEventListener("click", () => { t.hidden = true; clearTimeout(tTost); accion.fn(); });
    t.appendChild(b);
  }
  clearTimeout(tTost);
  tTost = setTimeout(() => { t.hidden = true; }, accion ? 9000 : 4500);
}

let resolverDlg = null;
function preguntar(texto, boton) {
  $("#dlgtxt").textContent = texto;
  $("#dlgsi").textContent = boton || tr("aceptar");
  $("#dlg").hidden = false;
  return new Promise(res => { resolverDlg = res; });
}
/** Un mensaje con su botón «Aceptar» (el resumen de una importación: varias líneas que no caben en un aviso corto). */
function informar(texto) {
  $("#dlgtxt").textContent = texto;
  $("#dlgsi").textContent = tr("aceptar");
  $("#dlgsi").classList.remove("peligro");
  $("#dlgno").hidden = true;
  $("#dlgbots").classList.add("uno");
  $("#dlg").hidden = false;
  return new Promise(res => { resolverDlg = res; });
}
function cerrarDlg(si) {
  $("#dlg").hidden = true;
  $("#dlgno").hidden = false; $("#dlgbots").classList.remove("uno"); $("#dlgsi").classList.add("peligro");
  if (resolverDlg) { const r = resolverDlg; resolverDlg = null; r(si); }
}
$("#dlgsi").onclick = () => cerrarDlg(true);
$("#dlgno").onclick = () => cerrarDlg(false);

function bloquear() {
  document.documentElement.classList.toggle("bloq", ["#ver", "#editar", "#ajustes"].some(s => !$(s).hidden));
}

// ---------------------------------------------------------------- datos y lista

let datos = {tarjetas: [], formatos: [], ajustes: {hora: "09:00", previo: 1, caduca: [30, 0]}};
let cargado = false;
let seg = "todo";
let pendienteAbrir = null;
let avisosOk = true;    // ¿pueden salir avisos? (si no, se enseña un aviso con un botón hacia los ajustes de Android)
let actual = null;      // tarjeta que se está viendo
let ed = null;          // tarjeta que se está editando (copia de trabajo)
let edNueva = false;    // el editor es de una tarjeta nueva
let edNumeroOrig = "";  // el número tal como estaba al abrir el editor
let edCodigoOrig = null;  // {codigo, bruto} apartados mientras el número es otro; vuelven si se deja como estaba

async function cargar() {
  try {
    datos = JSON.parse(await api("/cartera/datos"));
    cargado = true;
    if (!$("#etipo").options.length) llenarSelects();
  } catch (e) { avisar(tr("err_leer")); return; }
  pintarLista();
  if (actual && !$("#ver").hidden) {   // la que se está viendo, al día
    const n = datos.tarjetas.find(t => t.id === actual.id);
    if (n) { actual = n; } else cerrarVer();
  }
  if (pendienteAbrir) { const id = pendienteAbrir; pendienteAbrir = null; abrirDesdeAviso(id); }
}

function visibles() {
  let l = datos.tarjetas.filter(t => seg === "arch" ? t.archivada : !t.archivada);
  if (seg === "tarjeta") l = l.filter(t => t.clase !== "entrada");
  if (seg === "entrada") l = l.filter(t => t.clase === "entrada");
  const q = norm($("#buscar").value.trim());
  if (q) l = l.filter(t => norm(t.nombre + " " + t.numero + " " + t.nota + " " + nombreViaje(t.viaje)).includes(q));
  // el orden de la app: favoritas arriba y luego las usadas hace menos; las entradas, por fecha del evento
  if (seg === "entrada") l.sort((a, b) => (a.evento || "").localeCompare(b.evento || ""));
  else if (seg === "arch") l.sort((a, b) => (b.evento || "").localeCompare(a.evento || "") || (b.uso || 0) - (a.uso || 0));
  return l;
}

// chincheta de Recordatorios (viewBox 48x48)
const CHINCHETA = '<svg class="chincheta" viewBox="0 0 48 48" aria-hidden="true"><line x1="24" y1="30" x2="24" y2="43" stroke="#78858F" stroke-width="3.4" stroke-linecap="round"/><path d="M17,7 H31 L29,17 L35,26 H13 L19,17 Z" fill="#81D4FA" stroke="#78858F" stroke-width="3.2" stroke-linejoin="round"/></svg>';

// Iconos SVG de las opciones (estilo de las demás apps: contorno gris, relleno azul claro)
const ICO = (() => {
  const G = "#78858F", C = "#81D4FA", AC = "#29B6F6";
  const svg48 = c => `<svg class="ic-svg" viewBox="0 0 48 48" aria-hidden="true">${c}</svg>`;
  const hoja = (y = 12) => `<rect x="9" y="${y}" width="30" height="${40 - y}" rx="5" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/>`;
  const anillas = `<path d="M17,13 V8 a2.6,2.6 0 1 1 5.2,0 V10 M27,13 V8 a2.6,2.6 0 1 1 5.2,0 V10" fill="none" stroke="${G}" stroke-width="3" stroke-linecap="round"/>`;
  const l = (x1, y, x2, c = C, w = 3) => `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
  let d = "";
  for (let k = 0; k < 8; k++) for (const [g, r] of [[-14, 15], [-8, 19.5], [8, 19.5], [14, 15]]) {
    const t = (k * 45 + g) * Math.PI / 180;
    d += (d ? " L" : "M") + (24 + r * Math.cos(t)).toFixed(1) + "," + (24 + r * Math.sin(t)).toFixed(1);
  }
  return {
    // documento (PDF) con la esquina doblada, renglones y un código: «Abrir PDF» / «Ver imagen»
    doc: svg48(`<path d="M10,9 a4,4 0 0 1 4,-4 H28 L38,15 V39 a4,4 0 0 1 -4,4 H14 a4,4 0 0 1 -4,-4 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/>` +
      `<path d="M28,5 V12 a3,3 0 0 0 3,3 H38" fill="${C}" stroke="${G}" stroke-width="3" stroke-linejoin="round"/>` +
      l(16, 15, 22) + l(16, 22, 32) + `<rect x="16" y="28" width="9" height="9" rx="1.5" fill="${AC}"/>` + l(29, 30, 32, C, 2.6) + l(29, 35, 32, C, 2.6)),
    editar: svg48(`<g transform="rotate(45 24 24)"><rect x="19" y="6" width="10" height="27" rx="2" fill="${AC}" stroke="${G}" stroke-width="3"/><path d="M19,33 L24,43 L29,33 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3" stroke-linejoin="round"/><line x1="19" y1="12" x2="29" y2="12" stroke="${G}" stroke-width="3"/></g>`),
    ver: svg48(`<path d="M5,24 Q24,6 43,24 Q24,42 5,24 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/><circle cx="24" cy="24" r="6.5" fill="${C}"/><circle cx="24" cy="24" r="2.8" fill="${AC}"/>`),
    cal: svg48(hoja(14) + l(15, 21, 33) + `<g stroke="${C}" stroke-width="2.6" stroke-linecap="round"><line x1="19.5" y1="26" x2="19.5" y2="38"/><line x1="28.5" y1="26" x2="28.5" y2="38"/></g>` + l(14.5, 29, 33.5, C, 2.6) + l(14.5, 35, 33.5, C, 2.6) + `<rect x="21.5" y="30.5" width="5" height="4" rx="1" fill="${AC}"/>` + anillas),
    // Provisional: D quiere cambiar este icono más adelante
    casa: svg48(`<path d="M11,22 V39 a3,3 0 0 0 3,3 H34 a3,3 0 0 0 3,-3 V22" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/><path d="M6,24 L24,8 L42,24" fill="none" stroke="${G}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/><rect x="20" y="29" width="8" height="13" rx="1.5" fill="${AC}"/><path d="M15,25.5 L24,17.5 L33,25.5" fill="none" stroke="${C}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`),
    archivar: svg48(`<rect x="10" y="18" width="28" height="23" rx="4" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><rect x="6" y="9" width="36" height="10" rx="3" fill="${C}" stroke="${G}" stroke-width="3.2"/><line x1="20" y1="26" x2="28" y2="26" stroke="${AC}" stroke-width="3.4" stroke-linecap="round"/>` + l(15, 33, 33, C, 2.6)),
    borrar: svg48(`<path d="M12,14 L14.5,40 a3,3 0 0 0 3,2.7 H30.5 a3,3 0 0 0 3,-2.7 L36,14" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/>` + l(8, 13, 40, G, 3.4) + `<path d="M19,13 V8 H29 V13" fill="none" stroke="${G}" stroke-width="3.2" stroke-linejoin="round"/><g stroke="${C}" stroke-width="2.8" stroke-linecap="round"><line x1="20" y1="20" x2="20.8" y2="35"/><line x1="28" y1="20" x2="27.2" y2="35"/></g>`),
    // barra de selección: cerrar, seleccionar todas y restaurar (misma familia que lupa y rueda)
    cerrar: svg48(`<circle cx="24" cy="24" r="18" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><g stroke="${G}" stroke-width="3.6" stroke-linecap="round"><line x1="17" y1="17" x2="31" y2="31"/><line x1="31" y1="17" x2="17" y2="31"/></g>`),
    todas: svg48(`<rect x="6" y="6" width="26" height="26" rx="5" fill="${C}" stroke="${G}" stroke-width="3.2"/><rect x="15" y="15" width="27" height="27" rx="5" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><path d="M21,28.5 L26,33.5 L35,23" fill="none" stroke="${AC}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>`),
    restaurar: svg48(`<rect x="10" y="18" width="28" height="23" rx="4" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><rect x="6" y="9" width="36" height="10" rx="3" fill="${C}" stroke="${G}" stroke-width="3.2"/><path d="M24,36 V25 M19.5,29.5 L24,25 L28.5,29.5" fill="none" stroke="${AC}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`),
    lupa: svg48(`<line x1="29" y1="29" x2="39" y2="39" stroke="${G}" stroke-width="5" stroke-linecap="round"/><circle cx="21" cy="21" r="11" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><path d="M15.5,19 a6,6 0 0 1 5,-4.5" fill="none" stroke="${C}" stroke-width="2.8" stroke-linecap="round"/>`),
    saldo: svg48(`<circle cx="24" cy="24" r="18" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><circle cx="24" cy="24" r="11" fill="${C}"/><path d="M28,19.5 a5.5,5 0 1 0 0,9" fill="none" stroke="${G}" stroke-width="3" stroke-linecap="round"/>` + l(17, 22.5, 26, G, 2.6) + l(17, 26.5, 26, G, 2.6)),
    enviar: svg48(`<path d="M5,22 L43,6 L33,42 L22,29 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/><path d="M22,29 L43,6 L24,34 Z" fill="${C}" stroke="${G}" stroke-width="3" stroke-linejoin="round"/>`),
    // transporte (tren, avión, autobús, barco; «ninguno» para la fila del editor)
    tren: svg48(`<rect x="12" y="6" width="24" height="29" rx="6" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><rect x="17" y="12" width="14" height="9" rx="2" fill="${C}"/><circle cx="18.5" cy="28" r="2" fill="${AC}"/><circle cx="29.5" cy="28" r="2" fill="${AC}"/><path d="M17,35 L11,43 M31,35 L37,43" fill="none" stroke="${G}" stroke-width="3.4" stroke-linecap="round"/>`),
    avion: svg48(`<path d="M24,5 C26,5 27,7 27,9 V18 L43,28 V32 L27,27 V36 L32,40 V43 L24,41 L16,43 V40 L21,36 V27 L5,32 V28 L21,18 V9 C21,7 22,5 24,5 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/><line x1="24" y1="12" x2="24" y2="20" stroke="${C}" stroke-width="3" stroke-linecap="round"/>`),
    autobus: svg48(`<rect x="8" y="7" width="32" height="30" rx="5" fill="#FFFFFF" stroke="${G}" stroke-width="3.4"/><rect x="12" y="12" width="24" height="10" rx="2" fill="${C}"/><circle cx="15" cy="30" r="2" fill="${AC}"/><circle cx="33" cy="30" r="2" fill="${AC}"/><path d="M14,37 V42 M34,37 V42" fill="none" stroke="${G}" stroke-width="3.4" stroke-linecap="round"/>`),
    barco: svg48(`<path d="M6,28 H42 L37,37 a4,4 0 0 1 -3.5,2 H14.5 a4,4 0 0 1 -3.5,-2 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.4" stroke-linejoin="round"/><rect x="15" y="17" width="18" height="11" rx="2" fill="${C}" stroke="${G}" stroke-width="3"/><path d="M24,8 V17" fill="none" stroke="${G}" stroke-width="3.4" stroke-linecap="round"/><path d="M6,44 q4.5,-3.5 9,0 t9,0 t9,0 t9,0" fill="none" stroke="${C}" stroke-width="3" stroke-linecap="round"/>`),
    ninguno: svg48(`<circle cx="24" cy="24" r="14" fill="none" stroke="${G}" stroke-width="3.4"/><line x1="14" y1="34" x2="34" y2="14" stroke="${G}" stroke-width="3.4" stroke-linecap="round"/>`),
    rueda: svg48(`<path d="${d} Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.2" stroke-linejoin="round"/><circle cx="24" cy="24" r="6" fill="none" stroke="${C}" stroke-width="3.2"/>`),
  };
})();
let abierta = null;   // id de la tarjeta con el desplegable de opciones abierto

/** Opciones del desplegable: [acción, icono, texto, clase]; null = raya separadora. */
function opcionesHtml(t) {
  const c = contenido(t);
  const o = [
    ["fijar", CHINCHETA.replace("chincheta","chincheta-op"), t.favorita ? tr("quitar_fijo") : tr("fijar")],
    ["editar", ICO.editar, tr("editar")],
  ];
  const adj = t.adjuntos || [];
  if (adj.length) o.push(["adjuntos", ICO.doc, adj.some(a => a.tipo === "pdf") ? tr("abrir_pdf") : tr("ver_imagen")]);
  if (c) o.push(["contenido", ICO.ver, tr("ver_contenido")], ["reconocer", ICO.cal, tr("reconocer")]);
  if (t.clase !== "entrada") o.push(["saldo", ICO.saldo, tr("saldo")]);
  o.push(["enviar", ICO.enviar, tr("enviar_otro")]);
  o.push(["inicio", ICO.casa, tr("a_inicio")], null, ["archivar", ICO.archivar, tr("archivar")], ["borrar", ICO.borrar, tr("borrar"), "peligro"]);
  return o.map(x => x ? `<button data-op="${x[0]}" class="${x[3] || ""}"><span class="ic">${x[1]}</span>${esc(x[2])}</button>` : '<hr>').join("");
}

// ---------------------------------------------------------------- saldo a mano

const tieneSaldo = t => typeof t.saldo === "number" && isFinite(t.saldo);
/** «12,40 €» (moneda según la región del móvil) o «350 puntos». */
function textoSaldo(v, unidad) {
  const idioma = navigator.language || IDIOMA;
  if (unidad === "puntos") {
    let x; try { x = new Intl.NumberFormat(idioma, {maximumFractionDigits: 2}).format(v); } catch (e) { x = String(v); }
    return tr("n_puntos", x, v);
  }
  try { return new Intl.NumberFormat(idioma, {style: "currency", currency: datos.moneda || "EUR"}).format(v); }
  catch (e) { return String(v); }
}
/** Número escrito a mano (coma o punto decimal); NaN si está vacío o no vale. */
function leerNumero(txt) {
  const x = String(txt).trim().replace(/\s/g, "").replace(",", ".");
  return x === "" || !/^\d*\.?\d*$/.test(x) ? NaN : Number(x);
}

let saldoT = null, saldoUni = "moneda";
function pintarSaldoDlg() {
  const tiene = tieneSaldo(saldoT);
  $("#saldotit").textContent = tiene ? tr("saldo_actual", textoSaldo(saldoT.saldo, saldoT.saldoUnidad)) : tr("sin_saldo");
  $("#saldouni").hidden = tiene;
  document.querySelectorAll("#saldouni button").forEach(b => b.classList.toggle("on", b.dataset.u === saldoUni));
  $("#saldorestar").hidden = !tiene;
  $("#saldoponer").parentElement.classList.toggle("uno", !tiene);
}
function abrirSaldo(t) {
  saldoT = t; saldoUni = t.saldoUnidad === "puntos" ? "puntos" : "moneda";
  $("#saldoimp").value = ""; $("#saldonota").value = "";
  pintarSaldoDlg();
  $("#saldodlg").hidden = false;
  $("#saldoimp").focus();
}
function cerrarSaldo() { $("#saldodlg").hidden = true; saldoT = null; }
/** Importe escrito a mano: «12,50» (total nuevo), «+5» (recarga) o «−3,20» / «-3,20» (gasto). Devuelve {rel: 1 | -1 | 0, v} o null. */
function leerImporte(txt) {
  let x = String(txt).trim().replace(/^[−–]/, "-"), rel = 0;
  if (x[0] === "+") { rel = 1; x = x.slice(1); }
  else if (x[0] === "-") { rel = -1; x = x.slice(1); }
  const v = leerNumero(x);
  return isFinite(v) ? {rel, v} : null;
}
/** La lista de movimientos de una tarjeta con uno más (la diferencia se calcula con el saldo de antes y el de ahora). */
function conMovimiento(t, antes, nuevo, nota) {
  const lista = Array.isArray(t && t.movimientos) ? t.movimientos.slice() : [];
  const dif = Math.round((nuevo - (typeof antes === "number" ? antes : 0)) * 100) / 100;
  if (dif !== 0 || typeof antes !== "number") lista.push({t: Date.now(), d: dif, s: nuevo, n: (nota || "").trim().slice(0, 60)});
  return lista.slice(-500);
}
async function aplicarSaldo(restar) {
  const imp = leerImporte($("#saldoimp").value);
  if (!imp) { avisar(tr("importe_mal")); $("#saldoimp").focus(); return; }
  const tiene = tieneSaldo(saldoT);
  const base = tiene ? saldoT.saldo : 0;
  let nuevo;
  if (restar || imp.rel === -1) nuevo = base - imp.v;           // «Restar» o «−3,20»
  else if (imp.rel === 1) nuevo = base + imp.v;                 // «+5»
  else nuevo = imp.v;                                           // total nuevo
  nuevo = Math.round(nuevo * 100) / 100;
  const cero = nuevo < 0;
  if (cero) nuevo = 0;   // no baja de 0
  const unidad = tiene ? saldoT.saldoUnidad : saldoUni;
  try {
    await api("/cartera/guardar", "POST", {id: saldoT.id, saldo: nuevo, saldoUnidad: unidad,
      movimientos: conMovimiento(saldoT, tiene ? saldoT.saldo : undefined, nuevo, $("#saldonota").value)});
    cerrarSaldo();
    await cargar();
    if (actual) { const n = datos.tarjetas.find(x => x.id === actual.id); if (n) { actual = n; pintarVer(); } }
    avisar(cero ? tr("saldo_cero") : tr("saldo_guardado"));
  } catch (e) { avisar(e.message); }
}
$("#saldouni").addEventListener("click", e => {
  const b = e.target.closest("button[data-u]");
  if (!b) return;
  saldoUni = b.dataset.u; pintarSaldoDlg();
});
$("#saldorestar").onclick = () => aplicarSaldo(true);
$("#saldoponer").onclick = () => aplicarSaldo(false);
$("#saldocancelar").onclick = cerrarSaldo;

// ---------------------------------------------------------------- movimientos del saldo

let movT = null;   // tarjeta cuyo historial se enseña
const movsDe = t => Array.isArray(t.movimientos) ? t.movimientos : [];
function pintarMov() {
  const l = movsDe(movT);
  $("#movvaciar").hidden = !l.length;
  $("#movlista").innerHTML = l.length ? l.map((m, i) => {
    let cuando = ""; try { cuando = new Date(m.t).toLocaleString(navigator.language || IDIOMA, {dateStyle: "short", timeStyle: "short"}); } catch (e) { cuando = new Date(m.t).toISOString().slice(0, 16); }
    const signo = m.d >= 0 ? "+" : "−", cls = m.d >= 0 ? "mas" : "menos";
    return `<div class="mov"><div class="mi"><div class="md ${cls}">${signo}${esc(textoSaldo(Math.abs(m.d), movT.saldoUnidad).replace(/^-/, ""))}</div>` +
      `<div class="mf">${esc(cuando)} · ${esc(tr("mov_saldo", textoSaldo(m.s, movT.saldoUnidad)))}</div>` +
      (m.n ? `<div class="mn">${esc(m.n)}</div>` : "") + `</div><button type="button" data-i="${i}" aria-label="${esc(tr("borrar"))}">✕</button></div>`;
  }).reverse().join("") : `<p class="movvacio">${esc(tr("mov_ninguno"))}</p>`;
}
function abrirMov(t) { movT = t; pintarMov(); $("#movdlg").hidden = false; }
function cerrarMov() { $("#movdlg").hidden = true; movT = null; }
// 2-dic: la tarjeta se coge antes de esperar; si mientras tanto se cierra la ventana (atrás), no falla
async function guardarMovs(t, lista) {
  try {
    await api("/cartera/guardar", "POST", {id: t.id, movimientos: lista});
    await cargar();
    const n = datos.tarjetas.find(x => x.id === t.id);
    if (n) { if (actual && actual.id === n.id) actual = n; if (movT && movT.id === n.id) { movT = n; pintarMov(); } }
  } catch (e) { avisar(e.message); }
}
$("#movlista").addEventListener("click", async e => {
  const b = e.target.closest("button[data-i]");
  const t = movT;
  if (!b || !t) return;
  if (!await preguntar(tr("mov_borrar_preg"), tr("borrar"))) return;   // borrar uno NO cambia el saldo actual
  const l = movsDe(t).slice(); l.splice(Number(b.dataset.i), 1);
  guardarMovs(t, l);
});
$("#movvaciar").onclick = async () => {
  const t = movT;
  if (!t || !await preguntar(tr("mov_vaciar_preg"), tr("mov_vaciar"))) return;
  guardarMovs(t, []);
};
$("#movcerrar").onclick = cerrarMov;
$("#vmov").onclick = () => { if (actual) abrirMov(actual); };

const TRANSPORTES = ["", "tren", "avion", "autobus", "barco"];
/** El icono pequeño de un transporte para ir junto a un nombre (vacío si no hay). */
const iconoTransp = k => TRANSPORTES.indexOf(k) > 0 ? `<span class="transp" role="img" aria-label="${esc(tr("tp_" + k))}">${ICO[k]}</span>` : "";
/** Los 5 botones (ninguno, tren, avión, autobús, barco) dentro de «cont»; «alCambiar» recibe la clave elegida. */
function pintarTransp(cont, valor, alCambiar) {
  cont.innerHTML = TRANSPORTES.map(k => `<button type="button" data-k="${k}" class="${(valor || "") === k ? "on" : ""}" aria-label="${esc(tr("tp_" + (k || "ninguno")))}" title="${esc(tr("tp_" + (k || "ninguno")))}">${ICO[k || "ninguno"]}</button>`).join("");
  cont.onclick = e => {
    const b = e.target.closest("button[data-k]");
    if (!b) return;
    alCambiar(b.dataset.k);
    pintarTransp(cont, b.dataset.k, alCambiar);
  };
}

/** Días que faltan para el evento de una entrada (0 = hoy, negativo = ya pasó). */
function diasAlEvento(t) {
  const [y, m, d] = t.evento.slice(0, 10).split("-").map(Number);
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  return Math.round((new Date(y, m - 1, d) - hoy) / 864e5);
}

function filaHtml(t, hueco) {
  const col = t.color || "#c9d1d8";
  const ins = [];
  // 1-dic: las entradas de esta semana, resaltadas («Hoy» en verde; «Mañana» y «En N días» en azul)
  if (t.clase === "entrada" && t.evento && !t.archivada) {
    const n = diasAlEvento(t);
    if (n >= 0 && n <= 7) ins.push(`<span class="ins cerca${n === 0 ? " hoy" : ""}">${esc(n === 0 ? tr("ev_hoy") : n === 1 ? tr("ev_manana") : tr("ev_en", n))}</span>`);
  }
  if (t.clase === "entrada" && t.evento) ins.push(`<span class="ins">${esc(textoEvento(t))}</span>`);
  if (t.clase !== "entrada" && tieneSaldo(t)) ins.push(`<span class="ins">${esc(textoSaldo(t.saldo, t.saldoUnidad))}</span>`);
  if (t._caduca === "caducada") ins.push(`<span class="ins mal">${esc(tr("caducada"))}</span>`);
  else if (t._caduca === "pronto") ins.push(`<span class="ins pronto">${esc(tr("caduca_pronto"))}</span>`);
  const sub = t.tipo === "QR_CODE" ? tr("qr") : (t.numero || "");
  const der = t.archivada
    ? `<div class="acc"><button data-rest>${esc(tr("restaurar"))}</button><button data-borrar class="peligro">${esc(tr("borrar"))}</button></div>`
    : `<button class="flecha" data-flecha aria-label="${esc(tr("opciones"))}" aria-expanded="${abierta === t.id}">▾</button>`;
  const cls = "fila" + (t.favorita && !t.archivada ? " fijada" : "") + (abierta === t.id && !t.archivada ? " abierta" : "") + (hueco ? " hueco" : "");
  return `<div class="${cls}${sel.has(t.id) ? " sel" : ""}" data-id="${esc(t.id)}"><div class="fila-in"><div class="fila-fila" role="button" tabindex="0">` +
    `<span class="banda" style="background:${esc(col)}"></span>` +
    `<div class="cuerpo"><div class="nombre">${t.clase === "entrada" ? iconoTransp(t.transporte) : ""}${esc(t.nombre)}</div>` +
    (sub ? `<div class="sub">${esc(sub)}</div>` : "") +
    (ins.length ? `<div class="insignias">${ins.join("")}</div>` : "") + `</div>${der}</div>` +
    (t.archivada ? "" : `<div class="opciones">${opcionesHtml(t)}</div>`) + `</div>` +
    (t.favorita && !t.archivada ? CHINCHETA : "") + `<span class="chk"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5,12.5 L10,17.5 L19,7"/></svg></span></div>`;
}

// ---------------------------------------------------------------- viajes (varias entradas o billetes bajo un nombre)

let viajeAbierto = null;   // id del viaje con su menú desplegado
const nombreViaje = id => id ? ((datos.viajes || []).find(v => v.id === id) || {}).nombre || "" : "";
/** Transporte de un viaje: el que se le puso o, si no, el de sus billetes si todos coinciden. */
function transporteViaje(vid) {
  const v = (datos.viajes || []).find(x => x.id === vid);
  if (v && v.transporte) return v.transporte;
  const ts = datos.tarjetas.filter(t => t.viaje === vid).map(t => t.transporte || "");
  return ts.length && ts.every(x => x && x === ts[0]) ? ts[0] : "";
}
const porEvento = (a, b) => (a.evento || "").localeCompare(b.evento || "");
/** Todos los tramos de un viaje (también los archivados), por fecha. */
const tramosDe = vid => datos.tarjetas.filter(t => t.viaje === vid).sort(porEvento);
const diaMes = iso => { const [, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${MESES[m - 1]}`; };

/** Junta las entradas de un mismo viaje en un bloque (en el sitio de la primera); las demás quedan como están. */
function agrupar(l) {
  const out = [], bloques = new Map();
  for (const t of l) {
    const nombre = t.clase === "entrada" && t.viaje ? nombreViaje(t.viaje) : "";
    if (!nombre) { out.push({t}); continue; }
    let b = bloques.get(t.viaje);
    if (!b) { b = {v: {id: t.viaje, nombre}, legs: []}; bloques.set(t.viaje, b); out.push(b); }
    b.legs.push(t);
  }
  for (const b of bloques.values()) b.legs.sort(porEvento);
  return out;
}

function viajeHtml(b, hueco) {
  const todos = tramosDe(b.v.id);
  const fechas = b.legs.filter(t => t.evento).map(t => t.evento);
  const rango = fechas.length ? (diaMes(fechas[0]) + (diaMes(fechas[fechas.length - 1]) !== diaMes(fechas[0]) ? " – " + diaMes(fechas[fechas.length - 1]) : "")) : "";
  const abre = viajeAbierto === b.v.id;
  const hayActivos = todos.some(t => !t.archivada);
  return `<div class="viaje${abre ? " abierto" : ""}${hueco ? " hueco" : ""}" data-viaje="${esc(b.v.id)}"><div class="viaje-cab">` +
    `<div class="viaje-t"><span class="viaje-nombre">${iconoTransp(transporteViaje(b.v.id))}${esc(b.v.nombre)}</span><span class="viaje-sub">${esc(tr("viaje_n", b.legs.length) + (rango ? " · " + rango : ""))}</span></div>` +
    `<button type="button" class="txt" data-vop="ver">${esc(tr("viaje_ver"))}</button>` +
    `<button type="button" class="flecha" data-vop="menu" aria-label="${esc(tr("opciones"))}" aria-expanded="${abre}">▾</button></div>` +
    `<div class="viaje-op">${todos.length > 1 ? `<button type="button" data-vop="enviar"><span class="ic">${ICO.enviar}</span>${esc(tr("viaje_enviar"))}</button>` : ""}<button type="button" data-vop="renombrar"><span class="ic">${ICO.editar}</span>${esc(tr("viaje_renombrar"))}</button>` +
    `<button type="button" data-vop="archivar"><span class="ic">${hayActivos ? ICO.archivar : ICO.restaurar}</span>${esc(hayActivos ? tr("viaje_archivar") : tr("viaje_restaurar"))}</button>` +
    `<button type="button" data-vop="deshacer" class="peligro"><span class="ic">${ICO.cerrar}</span>${esc(tr("viaje_deshacer"))}</button></div>` +
    b.legs.map(t => filaHtml(t, false)).join("") + `</div>`;
}

async function accionViaje(op, id) {
  try {
    if (op === "menu") { viajeAbierto = viajeAbierto === id ? null : id; pintarLista(); }
    else if (op === "ver") abrirViaje(id);
    else if (op === "renombrar") abrirNombreViaje(id);
    else if (op === "enviar") { if (puente) puente.enviarViaje(id); else avisar(tr("solo_app")); }
    else if (op === "archivar") {
      const hay = tramosDe(id).some(t => !t.archivada);
      await api(hay ? "/cartera/viaje-archivar" : "/cartera/viaje-restaurar", "POST", id);
      avisar(hay ? tr("viaje_archivado") : tr("viaje_restaurado"));
      await cargar();
    } else if (op === "deshacer") {
      if (!(await preguntar(tr("viaje_deshacer_conf", nombreViaje(id)), tr("viaje_deshacer_si")))) return;
      await api("/cartera/viaje-deshacer", "POST", id);   // los billetes NO se borran: solo se quitan del viaje
      avisar(tr("viaje_deshecho"));
      viajeAbierto = null;
      await cargar();
    }
  } catch (err) { avisar(err.message); }
}

/** El viaje entero: todos sus tramos con su fecha; al tocar uno se abre su código. */
function abrirViaje(id) {
  $("#viajetit").textContent = nombreViaje(id);
  $("#viajelista").innerHTML = tramosDe(id).map(t =>
    `<button type="button" class="vtramo${actual && actual.id === t.id ? " actual" : ""}" data-id="${esc(t.id)}">${esc(t.nombre)}` +
    `<small>${esc((t.evento ? textoEvento(t) : "") + (t.archivada ? (t.evento ? " · " : "") + tr("viaje_arch") : ""))}</small></button>`).join("");
  viajeVerId = id;
  $("#viajeenviar").hidden = tramosDe(id).length < 2;
  $("#viajeenviar").innerHTML = `<span class="ic">${ICO.enviar}</span>${esc(tr("viaje_enviar"))}`;
  $("#viajedlg").hidden = false;
}
let viajeVerId = null;
$("#viajeenviar").onclick = () => { if (puente) puente.enviarViaje(viajeVerId); else avisar(tr("solo_app")); };
$("#viajelista").addEventListener("click", e => {
  const b = e.target.closest("button[data-id]");
  if (!b) return;
  $("#viajedlg").hidden = true;
  abrirVer(b.dataset.id);
});
$("#viajecerrar").onclick = () => { $("#viajedlg").hidden = true; };

let viajeNombreId = null, vnomTransp = "";
function abrirNombreViaje(id) {
  viajeNombreId = id;
  $("#vnomtxt").value = nombreViaje(id);
  vnomTransp = ((datos.viajes || []).find(x => x.id === id) || {}).transporte || "";   // solo el puesto a mano, no el deducido
  pintarTransp($("#vnomtransp"), vnomTransp, k => { vnomTransp = k; });
  $("#vnomdlg").hidden = false;
  $("#vnomtxt").focus();
}
$("#vnomno").onclick = () => { $("#vnomdlg").hidden = true; viajeNombreId = null; };
$("#vnomsi").onclick = async () => {
  const n = $("#vnomtxt").value.trim();
  if (!n) { avisar(tr("viaje_pon_nombre")); return; }
  try {
    await api("/cartera/viaje-renombrar", "POST", {id: viajeNombreId, nombre: n, transporte: vnomTransp});
    $("#vnomdlg").hidden = true; viajeNombreId = null;
    await cargar();
  } catch (e) { avisar(e.message); }
};

function pintarLista() {
  const l = visibles();
  const el = agrupar(l);
  // hueco entre el grupo de fijadas (arriba) y el resto, si hay de los dos
  const fij = x => (x.t ? x.t.favorita && !x.t.archivada : x.legs.some(t => t.favorita && !t.archivada));
  let nf = 0;
  while (nf < el.length && fij(el[nf])) nf++;
  if (abierta && !l.some(t => t.id === abierta && !t.archivada)) abierta = null;
  $("#lista").innerHTML = el.map((x, i) => {
    const hueco = nf > 0 && nf < el.length && i === nf - 1;
    return x.t ? filaHtml(x.t, hueco) : viajeHtml(x, hueco);
  }).join("");
  if (selModo) {   // quita de la selección lo que ya no existe o no se ve; sin ninguna, se sale del modo
    for (const id of [...sel]) if (!l.some(t => t.id === id)) sel.delete(id);
    actualizarSel();
  }
  const v = $("#vacio");
  v.hidden = l.length > 0;
  if (!l.length) {
    if ($("#buscar").value.trim()) v.textContent = tr("vacio_busqueda");
    else if (seg === "arch") v.textContent = tr("vacio_arch");
    else if (seg === "entrada") v.textContent = tr("vacio_entradas");
    else v.textContent = tr("vacio_todo");
  }
}

$("#seg").addEventListener("click", e => {
  const b = e.target.closest("button[data-s]");
  if (!b) return;
  if (selModo) salirSel();   // lo elegido en una pestaña no se arrastra a otra
  seg = b.dataset.s;
  document.querySelectorAll("#seg button").forEach(x => x.classList.toggle("on", x === b));
  pintarLista();
});
$("#buscar").addEventListener("input", pintarLista);

$("#lista").addEventListener("click", async e => {
  const vb = e.target.closest("[data-vop]");
  if (vb) { e.stopPropagation(); await accionViaje(vb.dataset.vop, vb.closest(".viaje").dataset.viaje); return; }
  const f = e.target.closest(".fila");
  if (!f) return;
  const id = f.dataset.id;
  const t = datos.tarjetas.find(x => x.id === id);
  if (!t) return;
  const op = e.target.closest("[data-op]");
  if (e.target.closest("[data-flecha]")) {
    e.stopPropagation();
    const abrir = abierta !== id;
    abierta = abrir ? id : null;
    document.querySelectorAll("#lista .fila.abierta").forEach(x => {
      x.classList.remove("abierta");
      const fl = x.querySelector("[data-flecha]");
      if (fl) fl.setAttribute("aria-expanded", "false");
    });
    if (abrir) {
      f.classList.add("abierta");
      f.querySelector("[data-flecha]").setAttribute("aria-expanded", "true");
    }
  } else if (op) {
    e.stopPropagation();
    await accionTarjeta(op.dataset.op, t);
  } else if (e.target.closest("[data-rest]")) {
    try { await api("/cartera/restaurar", "POST", id); await cargar(); avisar(tr("restaurada")); } catch (err) { avisar(err.message); }
  } else if (e.target.closest("[data-borrar]")) {
    if (await preguntar(tr("borrar_conf", t.nombre), tr("borrar"))) {
      try { await api("/cartera/borrar", "POST", id); await cargar(); } catch (err) { avisar(err.message); }
    }
  } else if (e.target.closest(".fila-fila")) abrirVer(id);
});

/** Lo que hacen las opciones del desplegable de cada tarjeta. */
async function accionTarjeta(op, t) {
  try {
    if (op === "fijar") {
      await api("/cartera/favorita", "POST", {id: t.id, valor: !t.favorita});
      await cargar();
    } else if (op === "editar") abrirEditor(t);
    else if (op === "adjuntos") {
      const a = (t.adjuntos || []).find(x => x.tipo === "pdf") || t.adjuntos[0];
      if (puente) puente.abrirAdjunto(t.id, a.f); else avisar(tr("solo_app"));
    }
    else if (op === "contenido") abrirContenido(t);
    else if (op === "reconocer") {
      const r = await api("/cartera/reconocer", "POST", t.id);
      if (r === "no") { avisar(tr("sin_fecha")); return; }
      abrirEditor(t);
      aplicarReconocido(JSON.parse(r));
    } else if (op === "saldo") abrirSaldo(t);
    else if (op === "enviar") {
      if (puente) puente.enviarTarjeta(t.id); else avisar(tr("solo_app"));
    } else if (op === "inicio") {
      if (puente) puente.anadirAcceso(t.id); else avisar(tr("solo_app"));
    } else if (op === "archivar") {
      await api(t.archivada ? "/cartera/restaurar" : "/cartera/archivar", "POST", t.id);
      avisar(t.archivada ? tr("restaurada") : tr("archivada"));
      await cargar();
    } else if (op === "borrar") {
      if (!(await preguntar(tr("borrar_conf2", t.nombre), tr("borrar")))) return;
      await api("/cartera/borrar", "POST", t.id);
      await cargar();
    }
  } catch (err) { avisar(err.message); }
}

// ---------------------------------------------------------------- ver una tarjeta

const contenido = t => t.codigo || t.numero || "";
const urlCodigo = (tipo, c, bin) => `/cartera/img/codigo.svg?t=${encodeURIComponent(tipo)}&n=${encodeURIComponent(c)}${bin ? "&b=1" : ""}`;
const urlAdjunto = (id, f, p) => `/cartera/img/adjunto?id=${encodeURIComponent(id)}&f=${encodeURIComponent(f)}&p=${p || 0}`;

function abrirVer(id) {
  const t = datos.tarjetas.find(x => x.id === id);
  if (!t) return;
  actual = t;
  pintarVer();
  $("#ver").hidden = false;
  $("#ver").scrollTop = 0;
  bloquear();
  if (puente) puente.pantallaCodigo(true);   // brillo al máximo y pantalla encendida mientras se ve
  api("/cartera/usar", "POST", id).catch(() => {});
  cobrarAlVer(t);
}

const ESPERA_COBRO_MIN = 60;   // minutos sin volver a cobrar si la tarjeta no lo trae (cada tarjeta lo elige en el editor)
/** Tarjeta con «Restar al enseñar el código» (p. ej. el bus): al abrir su código resta el precio y deja deshacer. */
async function cobrarAlVer(t) {
  if (t.clase === "entrada" || t.archivada || !tieneSaldo(t)) return;
  const precio = Number(t.cobro);
  if (!(precio > 0)) return;
  const espera = (typeof t.cobroMin === "number" ? t.cobroMin : ESPERA_COBRO_MIN) * 60000;   // 0 = cobra siempre
  if (t.cobroUlt && Date.now() - t.cobroUlt < espera) return;
  const antes = t.saldo, movAntes = Array.isArray(t.movimientos) ? t.movimientos : [], ultAntes = t.cobroUlt || 0;
  let nuevo = Math.round((antes - precio) * 100) / 100;
  const corto = nuevo < 0;
  if (corto) nuevo = 0;   // el saldo no baja de 0 (la app lo exige al guardar)
  try {
    await api("/cartera/guardar", "POST", {id: t.id, saldo: nuevo, saldoUnidad: t.saldoUnidad, cobroUlt: Date.now(),
      movimientos: conMovimiento(t, antes, nuevo, tr("cobro_nota"))});
    await cargar();
    const n = datos.tarjetas.find(x => x.id === t.id);
    if (n && actual && actual.id === n.id) { actual = n; pintarVer(); }
    const deshacer = async () => {
      try {
        // devuelve el saldo y la lista de movimientos de antes (el cobro desaparece del historial) y la hora del cobro anterior
        await api("/cartera/guardar", "POST", {id: t.id, saldo: antes, saldoUnidad: t.saldoUnidad, cobroUlt: ultAntes, movimientos: movAntes});
        await cargar();
        const m = datos.tarjetas.find(x => x.id === t.id);
        if (m && actual && actual.id === m.id) { actual = m; pintarVer(); }
        avisar(tr("cobro_deshecho"));
      } catch (e) { avisar(e.message); }
    };
    const pr = textoSaldo(precio, t.saldoUnidad);
    const msj = corto ? tr("cobro_corto") : nuevo === 0 ? tr("cobro_cero", pr) : tr("cobro_hecho", pr, textoSaldo(nuevo, t.saldoUnidad));
    avisar(msj, {texto: tr("cobro_deshacer"), fn: deshacer});
  } catch (e) { avisar(e.message); }
}

function cerrarVer() {
  $("#ver").hidden = true;
  actual = null;
  bloquear();
  if (puente) puente.pantallaCodigo(false);   // brillo y pantalla como estaban
  cargar();
}

// texto con enlaces tocables (http/https, tel:, mailto:); el resto va escapado. Los enlaces los abre la app fuera (shouldOverrideUrlLoading)
function conEnlaces(txt) {
  return String(txt).split(/((?:https?:\/\/|mailto:)[^\s<>"]+|tel:\+?[\d][\d ().-]*)/i).map((p, i) => {
    if (i % 2 === 0) return esc(p);
    let url = p, resto = "";
    const m = url.match(/[.,;:!?)\]]+$/); if (m) { resto = m[0]; url = url.slice(0, -resto.length); }
    if (/^tel:/i.test(url)) { const q = url.match(/\s+$/); if (q) { resto = q[0] + resto; url = url.trimEnd(); } }
    return `<a href="${esc(url.replace(/\s+/g, ""))}">${esc(url)}</a>${esc(resto)}`;
  }).join("");
}
function filasCampos(l) {
  return l.map(c => c.l && c.v ? `<div class="cfila"><span class="cet">${esc(c.l)}</span><span class="cval">${conEnlaces(c.v)}</span></div>`
    : `<div class="cfila solo"><span class="cval">${conEnlaces(c.v || c.l)}</span></div>`).join("");
}
function pintarCampos(t) {
  const c = t.campos, el = $("#vcampos");
  const d = c && Array.isArray(c.d) ? c.d : [], r = c && Array.isArray(c.r) ? c.r : [];
  el.hidden = !(d.length || r.length);
  el.innerHTML = el.hidden ? "" : filasCampos(d) + (r.length ? `<details><summary>${esc(tr("mas_info"))}</summary>${filasCampos(r)}</details>` : "");
}

function pintarVer() {
  const t = actual;
  const col = t.color || "#e3e7eb";
  const cab = $("#vcab");
  cab.style.background = col; cab.style.color = contraste(col);
  $("#vnombre").textContent = t.nombre;
  pintarBarraViaje();
  $("#vtipo").textContent = (t.clase === "entrada" ? tr("entrada") : tr("tarjeta")) + (t.archivada ? tr("tipo_archivada") : "");
  const c = contenido(t);
  const hay = t.tipo && t.tipo !== "NINGUNO" && c;
  $("#vsaldo").hidden = !(t.clase !== "entrada" && tieneSaldo(t));
  $("#vsaldo").textContent = $("#vsaldo").hidden ? "" : textoSaldo(t.saldo, t.saldoUnidad);
  $("#vmov").hidden = $("#vsaldo").hidden;
  $("#vcodigo").hidden = !hay;
  const img = $("#vimg"), err = $("#verr");
  err.hidden = true; img.hidden = false;
  img.onerror = () => { img.hidden = true; err.hidden = false; err.textContent = tr("err_dibujar"); };
  if (hay) img.src = urlCodigo(t.tipo, c, !!t.bruto);
  const n = $("#vnum");
  // si el «número» es el propio contenido de un código 2D largo, no se enseña (sería un chorro de cifras)
  const soloContenido = !t.codigo && ["QR_CODE", "AZTEC", "PDF_417", "DATA_MATRIX"].includes(t.tipo) && (t.numero || "").length > 20;
  n.textContent = soloContenido ? "" : (t.numero || "");
  n.hidden = !t.numero || soloContenido;
  n.classList.toggle("largo", (t.numero || "").length > 20);

  pintarCampos(t);
  const info = [];
  if (t.clase === "entrada" && t.evento) {
    info.push(`<p><b>${esc(tr("cuando"))}</b> ${esc(textoEvento(t))}</p>`);
    info.push(`<p class="suave">${t.previo > 0 ? esc(tr("previo_info", t.previo)) : ""}${esc(tr("avisa_dia"))}</p>`);
  }
  if (t.caduca) {
    const cls = t._caduca === "caducada" ? "ins mal" : t._caduca === "pronto" ? "ins pronto" : "";
    info.push(`<p><b>${esc(tr("caduca_dos"))}</b> ${esc(textoCaduca(t))} ${cls ? `<span class="${cls}">${esc(t._caduca === "caducada" ? tr("caducada") : tr("caduca_pronto"))}</span>` : ""}</p>`);
  }
  if (t.nota) info.push(`<p class="nota">${esc(t.nota)}</p>`);
  $("#vinfo").innerHTML = info.join("");
  $("#vinfo").hidden = !info.length;
  pintarAvisosMal();

  // con código, la tarjeta enseña solo el código: el PDF o la imagen se abren en otra app desde el desplegable
  const adj = [];
  if (!hay) for (const a of t.adjuntos || []) {
    const paginas = a.tipo === "pdf" ? Math.max(1, a.paginas || 1) : 1;
    for (let p = 0; p < paginas; p++)
      adj.push(`<figure><img loading="lazy" alt="${esc(a.nombre || tr("adjunto"))}" src="${urlAdjunto(t.id, a.f, p)}">` +
        `<figcaption>${esc(a.nombre || (a.tipo === "pdf" ? tr("pdf") : tr("imagen")))}${paginas > 1 ? esc(tr("pagina_de", p + 1, paginas)) : ""}</figcaption></figure>`);
  }
  $("#vadj").innerHTML = adj.join("");
}

$("#vvolver").onclick = cerrarVer;

// pasar de un billete al siguiente del mismo viaje: botones ‹ › o deslizar a un lado
function tramoActual() {
  const l = actual && actual.viaje && nombreViaje(actual.viaje) ? tramosDe(actual.viaje) : [];
  return {l, i: l.findIndex(x => x.id === (actual && actual.id))};
}
function pintarBarraViaje() {
  const {l, i} = tramoActual();
  $("#vviaje").hidden = l.length < 1 || i < 0;
  if ($("#vviaje").hidden) return;
  $("#vvnombre").innerHTML = iconoTransp(transporteViaje(actual.viaje)) + esc(nombreViaje(actual.viaje));
  $("#vvpos").textContent = tr("viaje_tramo", i + 1, l.length);
  $("#vant").disabled = i <= 0;
  $("#vsig").disabled = i >= l.length - 1;
}
function irTramo(d) {
  const {l, i} = tramoActual();
  const n = l[i + d];
  if (n) abrirVer(n.id);
}
$("#vant").onclick = () => irTramo(-1);
$("#vsig").onclick = () => irTramo(1);
$("#vtodo").onclick = () => { if (actual && actual.viaje) abrirViaje(actual.viaje); };
let toque = null;
$("#ver").addEventListener("touchstart", e => { toque = e.touches.length === 1 ? {x: e.touches[0].clientX, y: e.touches[0].clientY} : null; }, {passive: true});
$("#ver").addEventListener("touchend", e => {
  if (!toque || !e.changedTouches.length) return;
  const dx = e.changedTouches[0].clientX - toque.x, dy = e.changedTouches[0].clientY - toque.y;
  toque = null;
  if (Math.abs(dx) > 70 && Math.abs(dy) < Math.abs(dx) * 0.6) irTramo(dx < 0 ? 1 : -1);   // a la izquierda = el siguiente
}, {passive: true});

// ---------------------------------------------------------------- añadir y editar

function pintarChecks(cont, opciones, seleccion) {
  const todas = opciones.slice();
  for (const d of seleccion) if (!todas.some(o => o[0] === d)) todas.push([d, tr("antes", d)]);
  todas.sort((a, b) => a[0] - b[0]);
  cont.innerHTML = todas.map(([d, n]) =>
    `<label class="calarma"><span>${esc(n)}</span><input type="checkbox" role="switch" data-d="${d}" ${seleccion.includes(d) ? "checked" : ""}></label>`).join("");
}
const leerChecks = cont => Array.from(cont.querySelectorAll("input:checked"), i => Number(i.dataset.d)).sort((a, b) => b - a);

function llenarSelects() {
  $("#etipo").innerHTML = (datos.formatos || []).map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("");
  const opts = OPC_PREVIO.map(([d, n]) => `<option value="${d}">${esc(n)}</option>`).join("");
  $("#eprevio").innerHTML = opts;
  $("#ajprevio").innerHTML = opts;
}

function pintarColores() {
  $("#ecolores").innerHTML = COLORES.map(c =>
    `<button type="button" data-c="${c}" class="${ed.color === c ? "on" : ""}" aria-label="${NOMBRES_COLOR[c]}" title="${NOMBRES_COLOR[c]}" ` +
    `style="background:${c || "#fff"};color:${contraste(c || "#ffffff")}">${c ? (ed.color === c ? "✓" : "") : "∅"}</button>`).join("");
}

function pintarClase() {
  document.querySelectorAll("#eclase button").forEach(b => b.classList.toggle("on", b.dataset.c === ed.clase));
  $("#eevento").hidden = ed.clase !== "entrada";
  $("#esaldo").hidden = ed.clase === "entrada";
  $("#ecobrosw").hidden = ed.clase === "entrada";
  document.querySelectorAll("#esaldouni button").forEach(b => b.classList.toggle("on", b.dataset.u === (ed.saldoUnidad === "puntos" ? "puntos" : "moneda")));
}

function pintarAdjuntos() {
  $("#eadj").innerHTML = (ed.adjuntos || []).map((a, i) =>
    `<div class="adjfila"><span>${a.tipo === "pdf" ? tr("pdf") : tr("imagen")}: ${esc(a.nombre || a.f)}${a.tipo === "pdf" ? esc(tr("n_pags", a.paginas || 1)) : ""}</span>` +
    `<button type="button" data-q="${i}" class="peligro">${esc(tr("quitar"))}</button></div>`).join("");
}

function abrirEditor(t) {
  const aj = datos.ajustes || {previo: 1, caduca: [30, 0]};
  const nueva = !t;
  ed = nueva
    ? {id: genId(), clase: seg === "entrada" ? "entrada" : "tarjeta", nombre: "", numero: "", codigo: "", tipo: "CODE_128", color: "", nota: "",
       favorita: false, caduca: "", caducaAvisos: (aj.caduca || [30, 0]).slice(), previo: aj.previo, evento: "", eventoHora: true, adjuntos: []}
    : JSON.parse(JSON.stringify(t));
  ed.adjuntos = ed.adjuntos || [];
  ed.caducaAvisos = ed.caducaAvisos || (aj.caduca || []).slice();
  edNumeroOrig = ed.numero || ""; edCodigoOrig = null;
  edNueva = nueva;
  $("#eleido").hidden = true; $("#epregunta").hidden = true; $("#pcuando").hidden = true;
  $("#etitulo").textContent = nueva ? tr("nueva_tarjeta") : tr("editar_titulo");
  $("#enombre").value = ed.nombre || "";
  $("#enumero").value = ed.numero || "";
  $("#etipo").value = ed.tipo || "NINGUNO";
  $("#enota").value = ed.nota || "";
  $("#esaldov").value = typeof ed.saldo === "number" ? String(ed.saldo).replace(".", (1.1).toLocaleString(navigator.language || IDIOMA)[1]) : "";   // 12,4 y no 12.4 donde se escribe con coma
  $("#efav").checked = !!ed.favorita;
  $("#ecobro").checked = Number(ed.cobro) > 0;
  $("#ecobrov").value = Number(ed.cobro) > 0 ? String(ed.cobro) : "";
  $("#ecobromin").value = String(typeof ed.cobroMin === "number" ? ed.cobroMin : ESPERA_COBRO_MIN);
  $("#ecobrocampo").hidden = !$("#ecobro").checked;
  $("#ecaduca").value = ed.caduca || "";
  pintarChecks($("#ecadchecks"), OPC_CADUCA, ed.caducaAvisos);
  $("#ecadavisos").hidden = !ed.caduca;
  $("#efecha").value = ed.evento ? ed.evento.slice(0, 10) : "";
  $("#ehora").value = ed.evento && ed.eventoHora !== false && ed.evento.length >= 16 ? ed.evento.slice(11, 16) : "";
  $("#eprevio").value = String(ed.previo != null ? ed.previo : aj.previo);
  pintarViajes();
  pintarTransp($("#etransp"), ed.transporte || "", k => { ed.transporte = k; });
  pintarClase(); pintarColores(); pintarAdjuntos();
  vistaPrevia();
  $("#editar").hidden = false;
  $("#editar").scrollTop = 0;
  bloquear();
  edInicial = fotoEditor();
}

/** Estado del editor (campos + código + adjuntos) para saber si hay cambios sin guardar. */
let edInicial = "";
function fotoEditor() {
  const v = [...$("#editar").querySelectorAll("input,textarea,select")].map(x => x.type === "checkbox" ? x.checked : x.value);
  return JSON.stringify([v, ed && ed.codigo, ed && ed.bruto, ed && (ed.adjuntos || []).length, ed && ed.color, ed && ed.transporte]);
}

/** El desplegable «Viaje» del editor: Ninguno, los que hay y «Crear un viaje nuevo…». */
function pintarViajes() {
  const vs = datos.viajes || [];
  $("#eviaje").innerHTML = `<option value="">${esc(tr("viaje_ninguno"))}</option>` +
    vs.map(v => `<option value="${esc(v.id)}">${esc(v.nombre)}</option>`).join("") +
    `<option value="__nuevo">${esc(tr("viaje_nuevo"))}</option>`;
  $("#eviaje").value = ed.viaje && vs.some(v => v.id === ed.viaje) ? ed.viaje : "";
  $("#eviajenuevo").value = "";
  $("#eviajenuevo").hidden = true;
}
$("#eviaje").addEventListener("change", () => {
  const nuevo = $("#eviaje").value === "__nuevo";
  $("#eviajenuevo").hidden = !nuevo;
  if (nuevo) $("#eviajenuevo").focus();
});

/** «Cancelar» y el botón atrás: con cambios sin guardar se pregunta antes (22-dic; antes se perdían sin avisar). */
async function salirEditor() {
  if (fotoEditor() !== edInicial && !(await preguntar(tr("descartar_solo"), tr("descartar")))) return;
  if (ed) cerrarEditor();
}
function cerrarEditor() {
  $("#editar").hidden = true;
  ed = null;
  bloquear();
}

let tPrev = 0;
function vistaPrevia() {
  clearTimeout(tPrev);
  tPrev = setTimeout(async () => {
    if (!ed) return;
    const tipo = $("#etipo").value;
    const c = ed.codigo || $("#enumero").value.trim();
    const bin = !!ed.bruto;
    const msj = $("#eprevmsj");
    if (tipo === "NINGUNO" || !c) { $("#eprev").hidden = true; msj.hidden = true; return; }
    try {
      const r = await api("/cartera/valido", "POST", {tipo, contenido: c, bin});
      if (!ed) return;
      if (r === "ok") {
        $("#eprevimg").src = urlCodigo(tipo, c, bin);
        $("#eprev").hidden = false;
        msj.hidden = true;
      } else {
        $("#eprev").hidden = true;
        msj.className = "msj-mal"; msj.textContent = r; msj.hidden = false;
      }
    } catch (e) { $("#eprev").hidden = true; }
  }, 250);
}

$("#enumero").addEventListener("input", () => {
  if ($("#enumero").value.trim() !== edNumeroOrig) {   // otro número: el código ya no lleva lo de antes
    if (!edCodigoOrig) edCodigoOrig = {codigo: ed.codigo, bruto: ed.bruto};
    ed.codigo = ""; ed.bruto = "";
  } else if (edCodigoOrig) {   // tecla de más y borrada: el código original vuelve (antes se perdía)
    ed.codigo = edCodigoOrig.codigo; ed.bruto = edCodigoOrig.bruto; edCodigoOrig = null;
  }
  vistaPrevia();
});
$("#etipo").addEventListener("change", vistaPrevia);
$("#ecobro").addEventListener("change", () => { $("#ecobrocampo").hidden = !$("#ecobro").checked; if (!$("#ecobrocampo").hidden) $("#ecobrov").focus(); });
$("#esaldouni").addEventListener("click", e => {
  const b = e.target.closest("button[data-u]");
  if (!b) return;
  ed.saldoUnidad = b.dataset.u;
  pintarClase();
});
$("#eclase").addEventListener("click", e => {
  const b = e.target.closest("button[data-c]");
  if (!b) return;
  ed.clase = b.dataset.c;
  pintarClase();
});
$("#ecolores").addEventListener("click", e => {
  const b = e.target.closest("button[data-c]");
  if (!b) return;
  ed.color = b.dataset.c;
  pintarColores();
});
$("#ecaduca").addEventListener("input", () => { $("#ecadavisos").hidden = !$("#ecaduca").value; });
$("#eadj").addEventListener("click", e => {
  const b = e.target.closest("button[data-q]");
  if (!b) return;
  ed.adjuntos.splice(Number(b.dataset.q), 1);
  pintarAdjuntos();
});
$("#escanear").onclick = () => { if (puente) puente.escanear(); else avisar(tr("solo_app")); };
$("#egaleria").onclick = () => { if (puente) puente.galeria(); else avisar(tr("solo_app")); };
$("#eadjuntar").onclick = () => { if (puente) puente.adjuntar(ed.id); else avisar(tr("solo_app")); };
$("#ecancelar").onclick = salirEditor;

async function guardar() {
  const nombre = $("#enombre").value.trim();
  if (!nombre) { avisar(tr("pon_nombre")); $("#enombre").focus(); return; }
  const o = {
    id: ed.id, clase: ed.clase, nombre, numero: $("#enumero").value.trim(), tipo: $("#etipo").value,
    codigo: ed.codigo || "", bruto: ed.bruto || "", color: ed.color || "", nota: $("#enota").value, favorita: $("#efav").checked,
    caduca: $("#ecaduca").value || "", caducaAvisos: leerChecks($("#ecadchecks")), adjuntos: ed.adjuntos,
  };
  if (ed.clase !== "entrada") {
    const txt = $("#esaldov").value.trim();
    const v = leerNumero(txt);
    if (txt && !isFinite(v)) { avisar(tr("importe_mal")); $("#esaldov").focus(); return; }
    o.saldo = txt ? v : "";   // vacío = sin saldo
    o.saldoUnidad = ed.saldoUnidad === "puntos" ? "puntos" : "moneda";
    // cobro automático al enseñar el código: precio > 0 y hace falta saldo; vacío = quitarlo
    if ($("#ecobro").checked) {
      const c = leerNumero($("#ecobrov").value.trim());
      if (!(c > 0)) { avisar(tr("importe_mal")); $("#ecobrov").focus(); return; }
      if (!txt) { avisar(tr("cobro_sin_saldo")); $("#esaldov").focus(); return; }
      o.cobro = Math.round(c * 100) / 100;
      const mt = $("#ecobromin").value.trim(), mn = mt === "" ? ESPERA_COBRO_MIN : Number(mt);
      if (!Number.isInteger(mn) || mn < 0 || mn > 1440) { avisar(tr("importe_mal")); $("#ecobromin").focus(); return; }
      o.cobroMin = mn;
    } else o.cobro = "";
    const orig = datos.tarjetas.find(x => x.id === ed.id) || {};
    if (!txt) o.movimientos = [];
    else if (!tieneSaldo(orig) || Math.round(v * 100) !== Math.round(orig.saldo * 100)) o.movimientos = conMovimiento(orig, tieneSaldo(orig) ? orig.saldo : undefined, Math.round(v * 100) / 100, "");
  }
  if (ed.clase === "entrada") {
    const dia = $("#efecha").value, hora = $("#ehora").value;
    if (!dia) { avisar(tr("pon_dia")); $("#efecha").focus(); return; }
    o.evento = hora ? `${dia}T${hora}` : dia;
    o.eventoHora = !!hora;
    o.previo = Number($("#eprevio").value) || 0;
    o.transporte = ed.transporte || "";
    if ($("#eviaje").value === "__nuevo") {   // viaje nuevo: la app lo crea al guardar (o usa el que ya tenga ese nombre)
      const nv = $("#eviajenuevo").value.trim();
      if (!nv) { avisar(tr("viaje_pon_nombre")); $("#eviajenuevo").focus(); return; }
      o.viajeNuevo = nv; o.viaje = "";
    } else o.viaje = $("#eviaje").value;
  }
  const veniaDeVer = !$("#ver").hidden;
  try {
    const id = await api("/cartera/guardar", "POST", o);
    // con fecha de evento o de caducidad hacen falta los avisos: el permiso se pide ahora, y solo la primera vez
    if ((o.evento || o.caduca) && puente) { try { puente.pedirAvisos(); } catch (e) {} }
    cerrarEditor();
    await cargar();
    if (veniaDeVer) {
      const n = datos.tarjetas.find(t => t.id === id);
      if (n) { actual = n; pintarVer(); } else cerrarVer();
    } else if (!seg.startsWith("arch")) avisar(tr("guardada"));
  } catch (e) { avisar(e.message); }
}
$("#eguardar").onclick = guardar;
$("#eguardar2").onclick = guardar;
$("#bnuevo").onclick = () => abrirEditor(null);

// ---------------------------------------------------------------- lo que lleva el código: reconocido, pregunta rápida y contenido

/** Rellena el formulario con lo que la app ha sacado del código (no se guarda hasta que la persona pulse Guardar). */
function aplicarReconocido(r) {
  ed.clase = "entrada";
  pintarClase();
  if (r.transporte && !ed.transporte) { ed.transporte = r.transporte; pintarTransp($("#etransp"), ed.transporte, k => { ed.transporte = k; }); }   // detectado por el código
  $("#efecha").value = r.evento.slice(0, 10);
  $("#ehora").value = r.eventoHora ? r.evento.slice(11, 16) : "";
  if (!$("#enombre").value.trim()) $("#enombre").value = r.nombre;
  if (r.numero) {   // billete que lleva un localizador (Renfe…): el código entero se dibuja y debajo se enseña solo el localizador
    if (!ed.codigo) ed.codigo = $("#enumero").value.trim();
    $("#enumero").value = r.numero;
    edNumeroOrig = r.numero; edCodigoOrig = null;   // lo ha puesto el código: no es «otro número»
    vistaPrevia();
  }
  const l = $("#eleido");
  l.textContent = tr("leido", r.resumen);
  l.hidden = false;
  $("#epregunta").hidden = true;
}

/** El código no lleva fecha: se pregunta si es una entrada o un billete, y si sí, se piden ya el día y la hora. */
function preguntaRapida() {
  $("#eleido").hidden = true;
  $("#pcuando").hidden = true;
  $("#epregunta").hidden = false;
}
$("#psi").onclick = () => {
  ed.clase = "entrada";
  pintarClase();
  $("#pfecha").value = $("#efecha").value;
  $("#phora").value = $("#ehora").value;
  $("#pcuando").hidden = false;
  $("#pfecha").focus();
};
$("#pno").onclick = () => { $("#epregunta").hidden = true; };
$("#pfecha").addEventListener("input", () => { $("#efecha").value = $("#pfecha").value; });
$("#phora").addEventListener("input", () => { $("#ehora").value = $("#phora").value; });

let textoCopiable = "";
/** El contenido del código en bruto: el texto y, si es binario, en hexadecimal con una vista previa. */
async function abrirContenido(t) {
  const c = contenido(t);
  let txt;
  // lo que reconoce la app del código (fecha, hora, estaciones, tren, coche, asiento), si lo reconoce
  let reco = "";
  try {
    const r = await api("/cartera/reconocer", "POST", t.id);
    if (r && r !== "no") reco = tr("codigo_leido") + ": " + JSON.parse(r).resumen + "\n\n";
  } catch (e) {}
  if (t.bruto) {
    let b = "";
    try { b = atob(t.bruto); } catch (e) {}
    const filas = [];
    for (let i = 0; i < b.length; i += 16) {
      const tr = b.slice(i, i + 16);
      filas.push(i.toString(16).padStart(4, "0") + "  " + Array.from(tr, ch => ch.charCodeAt(0).toString(16).padStart(2, "0")).join(" ").padEnd(47) +
        "  " + Array.from(tr, ch => { const k = ch.charCodeAt(0); return k >= 32 && k < 127 ? ch : "·"; }).join(""));
    }
    txt = tr("binario", b.length, t.tipo, filas.join("\n"), t.bruto);
  } else txt = tr("texto", c.length, t.tipo, c);
  txt = reco + txt;
  textoCopiable = txt;
  $("#conttxt").textContent = textoCopiable;
  $("#cont").hidden = false;
}
$("#contcerrar").onclick = () => { $("#cont").hidden = true; };
$("#contcopiar").onclick = async () => {
  try {
    if (puente && puente.copiar) puente.copiar(textoCopiable);
    else await navigator.clipboard.writeText(textoCopiable);
    avisar(tr("copiado"));
  } catch (e) { avisar(tr("err_copiar")); }
};

// ---------------------------------------------------------------- avisos desactivados

/** Enseña (o esconde) el aviso de «avisos desactivados» en Ajustes (solo ahí: en cada tarjeta era una pesadez). */
function pintarAvisosMal() {
  $("#ajavisosmal").hidden = avisosOk;
}
function refrescarAvisos() {
  try { if (puente) avisosOk = !!puente.avisosActivos(); } catch (e) {}
  pintarAvisosMal();
}
for (const b of document.querySelectorAll(".bavisos")) b.onclick = () => { if (puente) puente.ajustesAvisos(); };

// ---------------------------------------------------------------- ajustes

function abrirAjustes() {
  // iconos de sección: los mismos trazos finos que en los Ajustes de Recordatorios
  const T = c => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${c}</svg>`;
  $("#ajic1").innerHTML = T('<path d="M6 16v-5a6 6 0 0112 0v5l2 2H4z"/><path d="M10 20a2 2 0 004 0"/>');
  $("#ajic4").innerHTML = T('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>');
  $("#ajic2").innerHTML = T('<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>');
  $("#ajic3").innerHTML = T('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>');
  if (!$("#ajaspecto").firstChild) { $("#ajaspecto").innerHTML = Aspecto.html(tr); Aspecto.enlazar($("#ajaspecto")); }
  const a = datos.ajustes || {};
  $("#ajhora").value = a.hora || "09:00";
  $("#ajprevio").value = String(a.previo != null ? a.previo : 1);
  pintarChecks($("#ajcad"), OPC_CADUCA, a.caduca || [30, 0]);
  try { $("#ajversion").textContent = puente ? tr("version_n", puente.version()) : ""; } catch (e) {}
  refrescarAvisos();
  $("#ajustes").hidden = false;
  $("#ajustes .cuerpo").scrollTop = 0;
  bloquear();
}
function cerrarAjustes() { cerrarAcerca(); $("#ajustes").hidden = true; bloquear(); }
// «Acerca de»: su propia ventana encima de Ajustes (30-nov, D)
function abrirAcerca() { $("#acercadlg").hidden = false; }
function cerrarAcerca() { $("#acercadlg").hidden = true; }
$("#ajacerca").onclick = abrirAcerca;
$("#acercacerrar").onclick = cerrarAcerca;
$("#acercadlg").addEventListener("click", e => { if (e.target === $("#acercadlg")) cerrarAcerca(); });   // tocar fuera la cierra

async function guardarAjustes() {
  const a = {hora: $("#ajhora").value || "09:00", previo: Number($("#ajprevio").value) || 0, caduca: leerChecks($("#ajcad"))};
  datos.ajustes = a;
  try { await api("/cartera/ajustes-guardar", "POST", a); } catch (e) { avisar(e.message); }
}
for (const s of ["#ajhora", "#ajprevio"]) $(s).addEventListener("change", guardarAjustes);
$("#ajcad").addEventListener("change", guardarAjustes);
$("#bajustes").innerHTML = ICO.rueda;   // rueda SVG (conserva el aria-label)
$("#bajustes").onclick = abrirAjustes;
// lupa: abre/cierra el buscador; tocar fuera lo cierra si está vacío (29-nov, D, como en Recordatorios)
function cerrarBuscar() {
  const b = $("#buscar");
  b.hidden = true; $("#blupa").classList.remove("abierta");
  if (b.value) { b.value = ""; pintarLista(); }
  b.blur();
}
$("#blupa").innerHTML = ICO.lupa;
$("#blupa").onclick = () => {
  if ($("#buscar").hidden) { $("#buscar").hidden = false; $("#blupa").classList.add("abierta"); $("#buscar").focus(); }
  else cerrarBuscar();
};
document.addEventListener("click", ev => {
  if ($("#buscar").hidden || $("#buscar").value.trim()) return;
  if (ev.target.closest("#buscar, #blupa")) return;
  cerrarBuscar();
});
$("#ajvolver").onclick = cerrarAjustes;
$("#ajustes").addEventListener("click", e => { if (e.target === $("#ajustes")) cerrarAjustes(); });   // tocar fuera la cierra
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || $("#ajustes").hidden || !$("#dlg").hidden || !$("#expdlg").hidden || !$("#clavedlg").hidden) return;
  if (!$("#acercadlg").hidden) cerrarAcerca(); else cerrarAjustes();
});
// ojo de las contraseñas: alterna texto visible/oculto sin quitar el foco al campo (ni cerrar el teclado)
function ocultarClaves() {
  document.querySelectorAll(".pw").forEach(w => { w.classList.remove("ver"); w.querySelector("input").type = "password"; });
}
document.querySelectorAll(".pw .ojo").forEach(b => {
  b.addEventListener("mousedown", e => e.preventDefault());
  b.onclick = () => {
    const w = b.parentNode, i = w.querySelector("input"), ver = !w.classList.contains("ver");
    w.classList.toggle("ver", ver); i.type = ver ? "text" : "password";
    const p = i.selectionStart; i.focus(); try { i.setSelectionRange(p, p); } catch (_) {}
  };
});
// exportar: primero se pregunta si se protege con contraseña; la contraseña solo viaja a la app, no se guarda aquí
function abrirExportar() {
  $("#expsw").checked = false; $("#expcampos").hidden = true;
  $("#expc1").value = ""; $("#expc2").value = ""; ocultarClaves();
  $("#expdlg").hidden = false;
}
function cerrarExportar() { $("#expdlg").hidden = true; $("#expc1").value = ""; $("#expc2").value = ""; ocultarClaves(); }
$("#ajexportar").onclick = () => { if (puente) abrirExportar(); else avisar(tr("solo_app")); };
$("#expsw").onchange = () => { $("#expcampos").hidden = !$("#expsw").checked; if ($("#expsw").checked) $("#expc1").focus(); };
$("#expno").onclick = cerrarExportar;
$("#expdlg").addEventListener("click", e => { if (e.target === $("#expdlg")) cerrarExportar(); });   // tocar fuera la cierra
$("#expsi").onclick = () => {
  let clave = "";
  if ($("#expsw").checked) {
    clave = $("#expc1").value;
    if (!clave) { avisar(tr("exp_vacia")); return; }
    if (clave !== $("#expc2").value) { avisar(tr("exp_no_coinciden")); return; }
  }
  cerrarExportar();
  puente.exportar(clave);
};
// un .zip con contraseña: la app guarda el archivo y aquí se pide; «msj» no vacío = la anterior era incorrecta
function pedirClave(msj) {
  $("#clavec").value = ""; ocultarClaves();
  $("#clavedlg").hidden = false;
  if (msj) avisar(msj);
  $("#clavec").focus();
}
function cerrarClave(cancelar) {
  $("#clavedlg").hidden = true; $("#clavec").value = ""; ocultarClaves();
  if (cancelar && puente) puente.cancelarClave();
}
$("#claveno").onclick = () => cerrarClave(true);
$("#clavedlg").addEventListener("click", e => { if (e.target === $("#clavedlg")) cerrarClave(true); });
$("#clavesi").onclick = () => {
  const c = $("#clavec").value;
  if (!c) { avisar(tr("exp_vacia")); return; }
  cerrarClave(false);
  puente.abrirConClave(c);
};
$("#clavec").addEventListener("keydown", e => { if (e.key === "Enter") $("#clavesi").click(); });
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (!$("#clavedlg").hidden) cerrarClave(true); else if (!$("#expdlg").hidden) cerrarExportar();
});
$("#ajotras").onclick = () => { if (puente) puente.importarOtras(); else avisar(tr("solo_app")); };
$("#ajimportar").onclick = () => { if (puente) puente.importar(); else avisar(tr("solo_app")); };

// ---------------------------------------------------------------- lo que llega de la app y el botón atrás

function cerrarTodo() {
  if (selModo) salirSel();
  if (!$("#dlg").hidden) cerrarDlg(false);
  $("#cont").hidden = true; $("#vnomdlg").hidden = true; $("#viajedlg").hidden = true;
  if (!$("#saldodlg").hidden) cerrarSaldo();
  if (!$("#movdlg").hidden) cerrarMov();
  if (!$("#editar").hidden) cerrarEditor();
  if (!$("#ajustes").hidden) cerrarAjustes();
  if (!$("#ver").hidden) cerrarVer();
}

async function abrirDesdeAviso(id, recargar) {
  if (recargar) await cargar();   // por si la tarjeta es nueva desde la última vez
  cerrarTodo();
  if (!datos.tarjetas.some(t => t.id === id)) { avisar(tr("tarjeta_no_esta")); return; }
  const t = datos.tarjetas.find(x => x.id === id);
  if (t.archivada) { seg = "arch"; document.querySelectorAll("#seg button").forEach(b => b.classList.toggle("on", b.dataset.s === "arch")); pintarLista(); }
  abrirVer(id);
}

/** Aplica al editor un código leído (cámara, foto o PDF): lo que hacía antes la rama «codigo» de alNativo. */
function aplicarCodigoLeido(m, texto) {
  if (!ed) return;
  ed.codigo = ""; ed.bruto = "";
  if (m.bruto) {   // código binario (billete UIC…): no cabe en el número; se guarda aparte y se dibuja desde ahí
    ed.bruto = m.bruto; ed.codigo = m.numero || "";
    $("#enumero").value = "";
  } else $("#enumero").value = m.numero || "";
  edNumeroOrig = $("#enumero").value; edCodigoOrig = null;   // viene del código: no es «otro número»
  if ((datos.formatos || []).some(f => f[0] === m.formato)) $("#etipo").value = m.formato;
  vistaPrevia();
  avisar(texto || tr("codigo_leido"));
  if (m.reconocido) aplicarReconocido(m.reconocido);
  else if (edNueva && ed.clase !== "entrada") preguntaRapida();
}

window.alNativo = m => {
  if (!m) return;
  if (m.tipo === "codigo") {
    aplicarCodigoLeido(m);
  } else if (m.tipo === "adjunto") {
    if (!ed || m.tarjeta !== ed.id) return;
    ed.adjuntos.push(m.adjunto);
    pintarAdjuntos();
    // PDF con código dentro (billete…): se aplica si la tarjeta aún no tiene ninguno (el tipo da igual: una nueva
    // ya trae «Code 128» puesto)
    if (m.codigo && !ed.codigo && !ed.bruto && !$("#enumero").value.trim()) {
      aplicarCodigoLeido(m.codigo, tr("codigo_del_pdf"));
    } else if (m.adjunto.tipo === "pdf" && !m.codigo) avisar(tr("pdf_sin_codigo"));
  } else if (m.tipo === "aviso") {
    avisar(m.msj);
  } else if (m.tipo === "resumen") {
    informar(m.msj);
  } else if (m.tipo === "clave") {
    pedirClave(m.msj);
  } else if (m.tipo === "permisoBrillo") {   // falta el permiso para subir el brillo del sistema
    avisar(tr("brillo_permiso"), {texto: tr("brillo_permitir"), fn: () => { if (puente) puente.permisoBrillo(); }});
  } else if (m.tipo === "avisos") {
    avisosOk = !!m.activos;
    pintarAvisosMal();
  } else if (m.tipo === "abrir") {
    if (!cargado) pendienteAbrir = m.id;
    else if (ed && !$("#editar").hidden && fotoEditor() !== edInicial) {   // con cambios a medias, se pregunta antes de cerrar el editor
      preguntar(tr("descartar_solo"), tr("descartar")).then(si => { if (si) abrirDesdeAviso(m.id, true); });
    } else abrirDesdeAviso(m.id, true);
  } else if (m.tipo === "recargar") {
    if (cargado) cargar();
  }
};

/** Botón atrás de Android: cierra lo último que se abrió. Devuelve true si había algo que cerrar. */
window.atras = () => {
  if (selModo && $("#dlg").hidden) { salirSel(); return true; }
  if (!$("#dlg").hidden) { cerrarDlg(false); return true; }
  if (!$("#clavedlg").hidden) { cerrarClave(true); return true; }
  if (!$("#expdlg").hidden) { cerrarExportar(); return true; }
  if (!$("#saldodlg").hidden) { cerrarSaldo(); return true; }
  if (!$("#movdlg").hidden) { cerrarMov(); return true; }
  if (!$("#cont").hidden) { $("#cont").hidden = true; return true; }
  if (!$("#vnomdlg").hidden) { $("#vnomdlg").hidden = true; return true; }
  if (!$("#viajedlg").hidden) { $("#viajedlg").hidden = true; return true; }
  if (!$("#acercadlg").hidden) { cerrarAcerca(); return true; }
  if (!$("#editar").hidden) { salirEditor(); return true; }
  if (!$("#ajustes").hidden) { cerrarAjustes(); return true; }
  if (!$("#ver").hidden) { cerrarVer(); return true; }
  if (abierta) {   // desplegable de opciones de una tarjeta
    abierta = null;
    document.querySelectorAll("#lista .fila.abierta").forEach(x => {
      x.classList.remove("abierta");
      const fl = x.querySelector("[data-flecha]");
      if (fl) fl.setAttribute("aria-expanded", "false");
    });
    return true;
  }
  if (!$("#buscar").hidden) { cerrarBuscar(); return true; }
  return false;
};


// ---------------------------------------------------------------- selección múltiple en la lista del inicio
const sel = new Set();
let selModo = false, finLarga = false;
function actualizarSel() {
  if (selModo && !sel.size) { salirSel(); return; }
  document.querySelectorAll("#lista .fila").forEach(f => f.classList.toggle("sel", sel.has(f.dataset.id)));
  $("#selnum").textContent = sel.size; $("#selnum").setAttribute("aria-label", tr("sel_n", sel.size));   // solo el número: el texto entero no cabe junto a los botones
  const t = [...sel].map(id => datos.tarjetas.find(x => x.id === id)).filter(Boolean);
  const rest = t.length > 0 && t.every(x => x.archivada);
  $("#selarch").innerHTML = rest ? ICO.restaurar : ICO.archivar;
  $("#selarch").setAttribute("aria-label", tr(rest ? "restaurar" : "archivar"));
}
function entrarSel(id) {
  selModo = true; abierta = null;
  document.querySelectorAll("#lista .fila.abierta").forEach(x => x.classList.remove("abierta"));
  document.body.classList.add("selmodo");
  document.querySelector("#inicio > .cab:not(.selbar)").hidden = true; $("#selbar").hidden = false;
  sel.add(id); actualizarSel();
}
function salirSel() {
  selModo = false; sel.clear();
  document.body.classList.remove("selmodo");
  document.querySelector("#inicio > .cab:not(.selbar)").hidden = false; $("#selbar").hidden = true;
  document.querySelectorAll("#lista .fila.sel").forEach(f => f.classList.remove("sel"));
}
$("#selcerrar").innerHTML = ICO.cerrar; $("#seltodas").innerHTML = ICO.todas;
$("#selborrar").innerHTML = ICO.borrar;
$("#selcerrar").onclick = salirSel;
$("#seltodas").onclick = () => {
  document.querySelectorAll("#lista .fila").forEach(f => sel.add(f.dataset.id));
  actualizarSel();
};
$("#selarch").onclick = async () => {
  const t = [...sel].map(id => datos.tarjetas.find(x => x.id === id)).filter(Boolean);
  const rest = t.length > 0 && t.every(x => x.archivada);
  const ids = t.filter(x => !!x.archivada === rest).map(x => x.id);
  try {
    await api(rest ? "/cartera/restaurar-varias" : "/cartera/archivar-varias", "POST", ids.join("\n"));
    avisar(tr(rest ? "sel_rest_n" : "sel_arch_n", ids.length));
    salirSel(); await cargar();
  } catch (err) { avisar(err.message); }
};
$("#selborrar").onclick = async () => {
  const ids = [...sel];
  if (!ids.length || !(await preguntar(tr("sel_borrar_preg", ids.length), tr("borrar")))) return;
  try { await api("/cartera/borrar-varias", "POST", ids.join("\n")); salirSel(); await cargar(); } catch (err) { avisar(err.message); }
};
// pulsación larga (450 ms) en una tarjeta; se cancela si el dedo se mueve más de 10 px (es un desplazamiento)
(() => {
  const l = $("#lista"); let tim = 0, x0 = 0, y0 = 0, fila = null;
  const parar = () => { clearTimeout(tim); tim = 0; };
  l.addEventListener("pointerdown", e => {
    finLarga = false;   // si la pulsación larga de antes no acabó en clic, no se come el toque de ahora
    if (selModo || e.button > 0) return;
    const ff = e.target.closest(".fila-fila");
    if (!ff || e.target.closest("button")) return;
    fila = ff.closest(".fila"); x0 = e.clientX; y0 = e.clientY;
    parar();
    tim = setTimeout(() => { tim = 0; finLarga = true; entrarSel(fila.dataset.id); if (navigator.vibrate) try { navigator.vibrate(20); } catch (_) {} }, 450);
  });
  l.addEventListener("pointermove", e => { if (tim && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) parar(); });
  ["pointerup", "pointercancel", "pointerleave"].forEach(n => l.addEventListener(n, parar));
  l.addEventListener("contextmenu", e => e.preventDefault());
  // en el modo selección tocar marca/desmarca; y el clic que sigue a la pulsación larga no abre nada
  l.addEventListener("click", e => {
    if (finLarga) { finLarga = false; e.stopPropagation(); e.preventDefault(); return; }
    if (!selModo) return;
    const f = e.target.closest(".fila");
    e.stopPropagation(); e.preventDefault();
    if (!f) return;
    if (sel.has(f.dataset.id)) sel.delete(f.dataset.id); else sel.add(f.dataset.id);
    actualizarSel();
  }, true);
})();
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && selModo && $("#dlg").hidden) { salirSel(); e.stopImmediatePropagation(); }
}, true);

// ---------------------------------------------------------------- arranque

traducirPagina();   // textos fijos del HTML en el idioma elegido (textos.js)
refrescarAvisos();
cargar();
