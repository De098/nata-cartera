/* Aspecto (1-dic-2026): TEMA y TAMAÑO DE LA LETRA, copiados tal cual de los Ajustes de Recordatorios
   (mismos botones con sol y luna, mismas cuatro «A», mismos textos). Archivo igual en todas las apps Nata.
   - Tema: localStorage «tema» ("claro" | "oscuro"; sin nada = el del móvil). Pone <html data-tema="claro|oscuro">;
     cada página pinta el oscuro con :root[data-tema="oscuro"]. Avisa a la app (puente.tema) para las barras del sistema.
   - Letra: localStorage «letra» (0.9 / 1 / 1.15 / 1.3). La página lo multiplica por la letra de Android en su zoom.
   Uso: <script src="aspecto.js" data-puente="NombreDelPuente"></script> en <head>, después de <meta name="theme-color">.
   En Ajustes: Aspecto.html(tr) da el apartado «Aspecto» entero y Aspecto.enlazar(caja) lo hace funcionar.
   Aspecto.alCambiar(fn) avisa cuando cambia algo (para rehacer el zoom). */
"use strict";
(function () {
  const html = document.documentElement;
  const puente = (document.currentScript && document.currentScript.dataset.puente) || "";
  const FONDO = { claro: "#f6f5f4", oscuro: "#1e1e22" };
  const sistema = window.matchMedia("(prefers-color-scheme: dark)");
  const leer = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const guardar = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {} };
  const tema = () => { const t = leer("tema"); return t === "claro" || t === "oscuro" ? t : ""; };
  const oscuro = () => { const t = tema(); return t ? t === "oscuro" : sistema.matches; };
  // [factor, clave del texto, tamaño de la «A» del botón]: los mismos que Recordatorios
  const LETRAS = [[0.9, "l_peq", ".95rem"], [1, "l_normal", "1.15rem"], [1.15, "l_grande", "1.35rem"], [1.3, "l_muygrande", "1.6rem"]];
  const letra = () => { const n = Number(leer("letra")); return LETRAS.some(l => l[0] === n) ? n : 1; };
  const oyentes = [];
  const avisar = () => oyentes.forEach(f => { try { f(); } catch (e) {} });

  function aplicar() {
    const o = oscuro(), fondo = o ? FONDO.oscuro : FONDO.claro;
    html.dataset.tema = o ? "oscuro" : "claro";
    let m = document.querySelector('meta[name="theme-color"]');
    if (!m) { m = document.createElement("meta"); m.name = "theme-color"; document.head.append(m); }
    m.content = fondo;
    try { const p = puente && window[puente]; if (p && p.tema) p.tema(o, fondo); } catch (e) {}
  }
  aplicar();
  sistema.addEventListener("change", () => { aplicar(); avisar(); });

  // iconos con el mismo estilo que los logos (sol = claro, luna = oscuro), los de Recordatorios
  const G = "#78858F", C = "#81D4FA";
  const SOL = `<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true"><g stroke="${C}" stroke-width="3.2" stroke-linecap="round">`
    + [0, 45, 90, 135, 180, 225, 270, 315].map(a => { const r = a * Math.PI / 180, c = Math.cos(r), n = Math.sin(r);
        return `<line x1="${(24 + 14.5 * c).toFixed(1)}" y1="${(24 + 14.5 * n).toFixed(1)}" x2="${(24 + 19.5 * c).toFixed(1)}" y2="${(24 + 19.5 * n).toFixed(1)}"/>`; }).join("")
    + `</g><circle cx="24" cy="24" r="8.5" fill="#FFFFFF" stroke="${G}" stroke-width="3.2"/></svg>`;
  const LUNA = `<svg viewBox="3 3 42 42" width="40" height="40" aria-hidden="true">`
    + `<path d="M30.5,8.5 A16,16 0 1 0 39.5,33 A13,13 0 0 1 30.5,8.5 Z" fill="#FFFFFF" stroke="${G}" stroke-width="3.2" stroke-linejoin="round"/>`
    + `<g stroke="${C}" stroke-width="2.6" stroke-linecap="round"><line x1="37" y1="12" x2="37" y2="20"/><line x1="33" y1="16" x2="41" y2="16"/></g>`
    + `<circle cx="42" cy="25" r="1.8" fill="${C}"/></svg>`;
  // icono del apartado (paleta), el de «Aspecto» en Recordatorios
  const ICONO = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + `<path d="M12 3a9 9 0 100 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a3 3 0 003-3A9 9 0 0012 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="11" r="1"/></svg>`;

  // los mismos estilos que #acaja .aseg de Recordatorios («html .agrupo» delante para ganar a los button generales de cada app)
  const CSS = `
html .agrupo .asp-campo { display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding: 12px 0; margin: 0; min-height: 0; }
html .agrupo .asp-campo + .asp-campo { border-top: 1px solid var(--linea); }
html .agrupo .asp-campo > span { font-weight: 800; }
html .agrupo .asp-nota { margin: -2px 2px 0; padding: 0; font-size: .8rem; color: var(--suave); }
html .agrupo .aseg { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 4px; padding: 4px; border-radius: 12px; background: var(--fondo); }
html .agrupo .aseg button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; width: auto;
  min-width: 0; min-height: 46px; margin: 0; padding: 6px 2px; border: 0; border-radius: 9px; background: none; color: var(--suave); box-shadow: none;
  font: inherit; font-size: .88rem; font-weight: 600; line-height: 1.15; cursor: pointer; overflow-wrap: anywhere; }
html .agrupo .aseg button.este { background: var(--tarjeta); color: var(--acento-letra, var(--acento)); font-weight: 800; box-shadow: 0 1px 4px rgba(0,0,0,.2); }
html .agrupo .aseg button { letter-spacing: -.02em; }   /* «Automatique» entero en su sitio */
/* letra grande: «Automático» y «Pequeña» no se parten por la mitad */
html.estrecho .agrupo .aseg button { font-size: .72rem; overflow-wrap: normal; hyphens: none; padding-left: 2px; padding-right: 2px; }
html.estrecho .agrupo .aseg small { font-size: .64rem; }
html .agrupo .aseg b { line-height: 1; font-weight: 800; }
html .agrupo .aseg small { font-size: .72rem; }
html .agrupo .aseg i { display: flex; gap: 2px; height: 26px; align-items: center; }
html .agrupo .aseg i svg { width: 26px; height: 26px; }
html .agrupo .aseg i.dos svg { width: 21px; height: 21px; }`;
  let conCss = false;

  function html_(tr) {
    if (!conCss) { const st = document.createElement("style"); st.textContent = CSS; document.head.append(st); conCss = true; }
    return `<h3 class="asec"><span class="aico">${ICONO}</span><span>${tr("a_aspecto")}</span></h3>
      <div class="agrupo">
        <div class="asp-campo"><span>${tr("a_tema")}</span>
          <div class="aseg" data-asp="tema"><button type="button" data-v=""><i class="dos">${SOL}${LUNA}</i>${tr("a_auto")}</button><button type="button" data-v="claro"><i>${SOL}</i>${tr("a_claro")}</button><button type="button" data-v="oscuro"><i>${LUNA}</i>${tr("a_oscuro")}</button></div>
          <p class="asp-nota">${tr("a_tema_nota")}</p></div>
        <div class="asp-campo"><span>${tr("a_letra")}</span>
          <div class="aseg" data-asp="letra">${LETRAS.map(([v, k, t]) => `<button type="button" data-v="${v}"><b style="font-size:${t}">A</b><small>${tr(k)}</small></button>`).join("")}</div>
          <p class="asp-nota">${tr("a_letra_nota")}</p></div>
      </div>`;
  }
  function pintar(caja) {
    const t = tema(), l = letra();
    for (const b of caja.querySelectorAll('[data-asp="tema"] button')) { const si = b.dataset.v === t; b.classList.toggle("este", si); b.setAttribute("aria-pressed", si); }
    for (const b of caja.querySelectorAll('[data-asp="letra"] button')) { const si = Number(b.dataset.v) === l; b.classList.toggle("este", si); b.setAttribute("aria-pressed", si); }
  }
  function enlazar(caja) {
    for (const b of caja.querySelectorAll('[data-asp="tema"] button')) b.onclick = () => { guardar("tema", b.dataset.v); aplicar(); pintar(caja); avisar(); };
    for (const b of caja.querySelectorAll('[data-asp="letra"] button')) b.onclick = () => { guardar("letra", b.dataset.v === "1" ? "" : b.dataset.v); pintar(caja); avisar(); };
    pintar(caja);
  }
  window.Aspecto = { tema, oscuro, letra, aplicar, html: html_, enlazar, alCambiar: f => oyentes.push(f) };
})();
