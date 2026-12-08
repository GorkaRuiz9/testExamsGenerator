import { cargarIndice, asignatura, preguntasDe } from './banco.js';
import { estado, guardar, registrar, stat, idsEnRepaso, borrarAsignatura, ACIERTOS_PARA_SALIR } from './estado.js';

const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const LETRAS = 'ABCDE';
const DIFS = { facil: 'Fácil', media: 'Media', dificil: 'Difícil' };
let reloj = null; // setInterval del temporizador
let teclas = null; // manejador de teclado de la vista actual

// ------------------------------------------------------------------ utilidades

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function barajar(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const fecha = (t) => new Date(t).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
const mmss = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const fuenteTxt = (f) => `${esc(f.fichero)}${f.pagina ? ` · pág. ${f.pagina}` : ''}`;
const etiqueta = (d) => `<span class="etiqueta ${d}">${DIFS[d] ?? d}</span>`;

function confirmar(titulo, texto, { si = 'Aceptar', no = 'Cancelar', peligro = false } = {}) {
  return new Promise((resolver) => {
    $modal.innerHTML = `
      <div class="tarjeta" role="dialog" aria-modal="true">
        <h3>${esc(titulo)}</h3><p class="suave">${texto}</p>
        <div class="fila" style="justify-content:flex-end">
          <button data-r="0">${esc(no)}</button>
          <button data-r="1" class="${peligro ? 'peligro' : 'primario'}">${esc(si)}</button>
        </div>
      </div>`;
    $modal.hidden = false;
    $modal.querySelector('[data-r="1"]').focus();
    const cerrar = (v) => { $modal.hidden = true; $modal.innerHTML = ''; resolver(v); };
    $modal.onclick = (e) => {
      if (e.target === $modal) cerrar(false);
      const b = e.target.closest('[data-r]');
      if (b) cerrar(b.dataset.r === '1');
    };
  });
}

function actualizarContadorRepaso() {
  const n = Object.values(idsEnRepaso()).reduce((s, l) => s + l.length, 0);
  const el = document.getElementById('contador-repaso');
  el.textContent = n;
  el.hidden = n === 0;
}

// ------------------------------------------------------------------ router

const rutas = [
  [/^#?\/?$/, vistaInicio],
  [/^#\/config\/([^/?]+)(?:\?(.*))?$/, vistaConfig],
  [/^#\/examen$/, vistaExamen],
  [/^#\/resultados$/, vistaResultados],
  [/^#\/repaso(?:\/([^/?]+))?$/, vistaRepaso],
  [/^#\/estadisticas(?:\/([^/?]+))?$/, vistaEstadisticas],
  [/^#\/generar$/, async () => (await import('./generar.js')).vistaGenerar($app)],
];

async function navegar() {
  clearInterval(reloj);
  teclas = null;
  const h = location.hash || '#/';
  const seccion = (h.match(/^#\/(repaso|estadisticas|generar)/) ?? [, 'inicio'])[1];
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('activo', a.dataset.nav === seccion));
  await cargarIndice();
  for (const [re, vista] of rutas) {
    const m = h.match(re);
    if (m) {
      await vista(...m.slice(1).map((x) => (x === undefined ? x : decodeURIComponent(x))));
      actualizarContadorRepaso();
      window.scrollTo(0, 0);
      return;
    }
  }
  location.hash = '#/';
}

window.addEventListener('hashchange', navegar);
document.addEventListener('keydown', (e) => {
  if (teclas && $modal.hidden && !e.ctrlKey && !e.metaKey && !e.altKey && e.target.tagName !== 'INPUT') teclas(e);
});

// ------------------------------------------------------------------ inicio

async function vistaInicio() {
  const { asignaturas } = await cargarIndice(true);
  const d = estado();
  const repaso = idsEnRepaso();
  const sesion = d.sesion && !d.sesion.terminado ? d.sesion : null;

  if (!asignaturas.length) {
    $app.innerHTML = `
      <div class="tarjeta vacio">
        <h1>Aún no hay preguntas</h1>
        <p class="suave">Genera el banco de una asignatura desde Claude Code con <code>/generar-preguntas</code>
        ${document.getElementById('nav-generar').hidden ? '' : 'o desde la pestaña <a href="#/generar">Generar</a>'}.</p>
      </div>`;
    return;
  }

  $app.innerHTML = `
    <div class="cabecera"><div><h1>Asignaturas</h1><p class="suave">Elige una asignatura para hacer un examen o practicar.</p></div></div>
    ${sesion ? `
      <div class="tarjeta fila entre" style="margin-bottom:1rem">
        <div><b>Tienes un ${sesion.modo === 'examen' ? 'examen' : 'test de práctica'} a medias</b>
        <div class="suave peq">${esc(asignatura(sesion.asig)?.nombre ?? sesion.asig)} · ${sesion.respuestas.filter((r) => r !== null).length}/${sesion.preguntas.length} respondidas</div></div>
        <div class="fila"><button id="descartar" class="chico">Descartar</button><a class="boton primario chico" href="#/examen">Continuar</a></div>
      </div>` : ''}
    <div class="rejilla">
      ${asignaturas.map((a) => {
        const ids = Object.keys(d.stats).filter((k) => k.startsWith(a.id + ':'));
        const vistas = ids.length;
        const int = ids.reduce((s, k) => s + d.stats[k].intentos, 0);
        const ac = ids.reduce((s, k) => s + d.stats[k].aciertos, 0);
        const nRep = repaso[a.id]?.length ?? 0;
        return `
        <div class="tarjeta asig">
          <h3>${esc(a.nombre)}</h3>
          <div class="suave peq">${a.ficheros.length} fichero${a.ficheros.length === 1 ? '' : 's'}</div>
          <div class="cifras">
            <div class="cifra"><b>${a.total}</b><span>preguntas</span></div>
            <div class="cifra"><b>${pct(vistas, a.total)}%</b><span>vistas</span></div>
            <div class="cifra"><b>${int ? pct(ac, int) + '%' : '—'}</b><span>aciertos</span></div>
          </div>
          <div class="fila">
            <a class="boton primario" href="#/config/${encodeURIComponent(a.id)}">Nuevo test</a>
            ${nRep ? `<a class="boton" href="#/config/${encodeURIComponent(a.id)}?origen=repaso">Repaso <span class="pildora">${nRep}</span></a>` : ''}
          </div>
        </div>`;
      }).join('')}
    </div>`;
  document.getElementById('descartar')?.addEventListener('click', async () => {
    if (await confirmar('Descartar el test', 'Se perderán las respuestas de este test sin corregir.', { si: 'Descartar', peligro: true })) {
      d.sesion = null;
      guardar();
      navegar();
    }
  });
}

// ------------------------------------------------------------------ configuración

async function vistaConfig(asigId, query = '') {
  const a = asignatura(asigId);
  if (!a) return (location.hash = '#/');
  const todas = await preguntasDe(asigId);
  const d = estado();
  const params = new URLSearchParams(query);
  const previa = d.config[asigId] ?? {};
  const cfg = {
    modo: previa.modo ?? 'examen',
    n: previa.n ?? 20,
    opciones: previa.opciones ?? 3,
    difs: previa.difs ?? Object.keys(DIFS),
    ficheros: (previa.ficheros ?? a.ficheros.map((f) => f.fichero)).filter((f) => a.ficheros.some((x) => x.fichero === f)),
    minutos: previa.minutos ?? 0,
    origen: params.get('origen') ?? 'todas',
  };
  if (!cfg.ficheros.length) cfg.ficheros = a.ficheros.map((f) => f.fichero);
  const nRepaso = idsEnRepaso(asigId).length;

  const seg = (nombre, valores, actual) => `
    <div class="segmentado">${valores.map(([v, t]) => `
      <label><input type="radio" name="${nombre}" value="${v}" ${String(v) === String(actual) ? 'checked' : ''}><span>${t}</span></label>`).join('')}
    </div>`;

  $app.innerHTML = `
    <div class="cabecera"><div><a href="#/" class="peq">← Asignaturas</a><h1>${esc(a.nombre)}</h1><p class="suave">Configura el test</p></div></div>
    <form class="tarjeta" id="form">
      <div class="campo"><span class="titulo">Modo</span>
        ${seg('modo', [['examen', 'Examen'], ['practica', 'Práctica']], cfg.modo)}
        <div class="suave peq" id="desc-modo" style="margin-top:.35rem"></div>
      </div>
      <div class="campo"><span class="titulo">Preguntas</span>
        ${seg('origen', [['todas', 'Todas'], ['nuevas', 'No vistas'], ['repaso', `Repaso (${nRepaso})`]], cfg.origen)}
      </div>
      <div class="fila" style="gap:2rem; align-items:flex-start">
        <div class="campo"><label for="n">Número de preguntas</label><input type="number" id="n" min="1" value="${cfg.n}"></div>
        <div class="campo"><span class="titulo">Opciones por pregunta</span>${seg('opciones', [[2, '2'], [3, '3'], [4, '4'], [5, '5']], cfg.opciones)}</div>
        <div class="campo" id="campo-min"><label for="min">Tiempo (min, 0 = sin límite)</label><input type="number" id="min" min="0" value="${cfg.minutos}"></div>
      </div>
      <div class="campo"><span class="titulo">Dificultad</span>
        <div class="fila">${Object.entries(DIFS).map(([k, t]) => `
          <label class="fila" style="gap:.3rem; margin-right:1rem"><input type="checkbox" name="dif" value="${k}" ${cfg.difs.includes(k) ? 'checked' : ''}> ${t}</label>`).join('')}
        </div>
      </div>
      <div class="campo"><div class="fila entre"><span class="titulo">Ficheros</span>
        <span class="peq"><a href="#" id="todos">todos</a> · <a href="#" id="ninguno">ninguno</a></span></div>
        <div class="lista-check">${a.ficheros.map((f) => `
          <label><input type="checkbox" name="fich" value="${esc(f.fichero)}" ${cfg.ficheros.includes(f.fichero) ? 'checked' : ''}>
          ${esc(f.fichero)}<span class="n">${f.total}</span></label>`).join('')}
        </div>
      </div>
      <div class="fila entre">
        <span class="suave">Disponibles con estos filtros: <span class="disponibles" id="disp"></span></span>
        <button class="primario" id="empezar">Empezar</button>
      </div>
    </form>`;

  const form = document.getElementById('form');
  const leer = () => ({
    modo: form.modo.value,
    origen: form.origen.value,
    n: Math.max(1, parseInt(form.querySelector('#n').value) || 1),
    opciones: parseInt(form.opciones.value),
    minutos: Math.max(0, parseInt(form.querySelector('#min').value) || 0),
    difs: [...form.querySelectorAll('[name=dif]:checked')].map((x) => x.value),
    ficheros: [...form.querySelectorAll('[name=fich]:checked')].map((x) => x.value),
  });
  const filtrar = (c) => todas.filter((q) => {
    if (!c.ficheros.includes(q.fichero) || !c.difs.includes(q.dificultad)) return false;
    const s = stat(asigId, q.id);
    if (c.origen === 'repaso') return s?.repaso;
    if (c.origen === 'nuevas') return !s;
    return true;
  });
  const refrescar = () => {
    const c = leer();
    const n = filtrar(c).length;
    document.getElementById('disp').textContent = n;
    document.getElementById('empezar').disabled = n === 0;
    document.getElementById('campo-min').style.visibility = c.modo === 'examen' ? 'visible' : 'hidden';
    document.getElementById('desc-modo').textContent = c.modo === 'examen'
      ? 'Respondes todo y se corrige al entregar. Puedes dejar preguntas en blanco.'
      : 'Corrección inmediata con explicación después de cada pregunta.';
  };
  form.addEventListener('input', refrescar);
  const marcar = (v) => (e) => {
    e.preventDefault();
    form.querySelectorAll('[name=fich]').forEach((x) => (x.checked = v));
    refrescar();
  };
  document.getElementById('todos').onclick = marcar(true);
  document.getElementById('ninguno').onclick = marcar(false);
  refrescar();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const c = leer();
    const pool = filtrar(c);
    if (!pool.length) return;
    const { origen, ...guardable } = c;
    d.config[asigId] = guardable;
    iniciarSesion(asigId, barajar(pool).slice(0, c.n), { ...c });
  });
}

function iniciarSesion(asig, preguntas, { modo, opciones, minutos = 0, origen = 'todas' }) {
  const d = estado();
  d.sesion = {
    asig, modo, origen, opciones,
    inicio: Date.now(),
    limite: modo === 'examen' && minutos > 0 ? Date.now() + minutos * 60000 : null,
    actual: 0,
    preguntas: preguntas.map((q) => {
      const opts = barajar([q.correcta, ...barajar(q.distractores).slice(0, opciones - 1)]);
      return {
        id: q.id, enunciado: q.enunciado, dificultad: q.dificultad, explicacion: q.explicacion,
        fuente: q.fuente, opciones: opts, correcta: opts.indexOf(q.correcta),
      };
    }),
    respuestas: preguntas.map(() => null),
    corregidas: preguntas.map(() => false), // práctica: ya respondida y mostrada
    terminado: false,
  };
  guardar();
  location.hash = '#/examen';
}

// ------------------------------------------------------------------ examen / práctica

function vistaExamen() {
  const d = estado();
  const s = d.sesion;
  if (!s || s.terminado) return (location.hash = s ? '#/resultados' : '#/');
  const a = asignatura(s.asig);
  const practica = s.modo === 'practica';

  const pintar = () => {
    const i = s.actual;
    const q = s.preguntas[i];
    const r = s.respuestas[i];
    const revelada = practica && s.corregidas[i];
    const respondidas = s.respuestas.filter((x) => x !== null).length;
    const hechas = practica ? s.corregidas.filter(Boolean).length : respondidas;

    const clase = (j) => {
      if (revelada) {
        if (j === q.correcta) return 'correcta';
        if (j === r) return 'incorrecta';
        return '';
      }
      return j === r ? 'elegida' : '';
    };

    $app.innerHTML = `
      <div class="fila entre">
        <span class="suave peq">${esc(a?.nombre ?? s.asig)} · ${practica ? 'Práctica' : 'Examen'}${s.origen === 'repaso' ? ' · Repaso' : ''}</span>
        ${s.limite ? `<span class="reloj" id="reloj"></span>` : ''}
      </div>
      <div class="progreso"><div style="width:${pct(hechas, s.preguntas.length)}%"></div></div>
      <div class="tarjeta">
        <div class="fila entre"><b>Pregunta ${i + 1} de ${s.preguntas.length}</b>${etiqueta(q.dificultad)}</div>
        <div class="enunciado">${esc(q.enunciado)}</div>
        <div class="opciones">${q.opciones.map((o, j) => `
          <button class="opcion ${clase(j)}" data-j="${j}" ${revelada ? 'disabled' : ''}>
            <span class="letra">${LETRAS[j]}</span><span>${esc(o)}</span>
          </button>`).join('')}
        </div>
        ${revelada ? `
          <div class="explicacion ${r === q.correcta ? 'ok' : 'mal'}">
            <b>${r === null ? 'En blanco.' : r === q.correcta ? '¡Correcto!' : 'Incorrecto.'}</b>
            ${r !== q.correcta ? `La respuesta es <b>${LETRAS[q.correcta]}</b>.` : ''}
            <div>${esc(q.explicacion)}</div>
            <div class="fuente">📄 ${fuenteTxt(q.fuente)}</div>
          </div>` : ''}
        <div class="fila entre" style="margin-top:1.25rem">
          ${practica
            ? `<span></span><div class="fila">
                 ${revelada ? '' : `<button id="saltar">No lo sé</button>`}
                 ${revelada ? `<button class="primario" id="sig">${i === s.preguntas.length - 1 ? 'Ver resultado' : 'Siguiente →'}</button>` : ''}
               </div>`
            : `<button id="ant" ${i === 0 ? 'disabled' : ''}>← Anterior</button>
               <div class="fila">
                 ${r !== null ? `<button id="limpiar">Dejar en blanco</button>` : ''}
                 ${i < s.preguntas.length - 1 ? `<button class="primario" id="sig">Siguiente →</button>` : ''}
               </div>`}
        </div>
      </div>
      ${practica ? `
        <div class="fila entre" style="margin-top:1rem"><span class="suave peq"><span class="teclas">Teclas: 1-${q.opciones.length} para responder · Enter para seguir</span></span>
        <button class="chico" id="terminar">Terminar ahora</button></div>` : `
        <div class="tarjeta" style="margin-top:1rem">
          <div class="fila entre"><span class="suave peq">${respondidas}/${s.preguntas.length} respondidas<span class="teclas"> · teclas 1-${q.opciones.length}, ← →</span></span>
          <button class="primario" id="entregar">Entregar</button></div>
          <div class="navegador">${s.preguntas.map((_, k) => `
            <button class="${s.respuestas[k] !== null ? 'respondida' : ''} ${k === i ? 'actual' : ''}" data-ir="${k}">${k + 1}</button>`).join('')}
          </div>
        </div>`}`;

    $app.querySelectorAll('.opcion').forEach((b) => (b.onclick = () => responder(+b.dataset.j)));
    $app.querySelectorAll('[data-ir]').forEach((b) => (b.onclick = () => ir(+b.dataset.ir)));
    const on = (id, f) => { const el = document.getElementById(id); if (el) el.onclick = f; };
    on('ant', () => ir(i - 1));
    on('sig', () => (practica && i === s.preguntas.length - 1 ? finalizar() : ir(i + 1)));
    on('limpiar', () => { s.respuestas[i] = null; guardar(); pintar(); });
    on('saltar', () => responder(null));
    on('entregar', entregar);
    on('terminar', async () => {
      if (await confirmar('Terminar la práctica', 'Se corregirán solo las preguntas que ya has respondido.', { si: 'Terminar' })) finalizar();
    });
    tic();
  };

  const ir = (k) => {
    if (k < 0 || k >= s.preguntas.length) return;
    s.actual = k;
    guardar();
    pintar();
  };

  const responder = (j) => {
    const i = s.actual;
    if (practica) {
      if (s.corregidas[i]) return;
      s.respuestas[i] = j;
      s.corregidas[i] = true;
      const q = s.preguntas[i];
      registrar(s.asig, q.id, j === null ? 'blanco' : j === q.correcta ? 'ok' : 'mal');
      actualizarContadorRepaso();
    } else {
      s.respuestas[i] = s.respuestas[i] === j ? null : j;
    }
    guardar();
    pintar();
  };

  const entregar = async () => {
    const blancos = s.respuestas.filter((x) => x === null).length;
    const ok = await confirmar('Entregar examen',
      blancos ? `Tienes <b>${blancos}</b> pregunta${blancos === 1 ? '' : 's'} en blanco (irán a Repaso).` : 'Has respondido todas las preguntas.',
      { si: 'Entregar' });
    if (ok) finalizar();
  };

  const finalizar = () => {
    clearInterval(reloj);
    let aciertos = 0, fallos = 0, blancos = 0, evaluadas = 0;
    s.preguntas.forEach((q, k) => {
      if (practica && !s.corregidas[k]) return; // práctica terminada antes de tiempo
      evaluadas++;
      const r = s.respuestas[k];
      const res = r === null ? 'blanco' : r === q.correcta ? 'ok' : 'mal';
      if (!practica) registrar(s.asig, q.id, res);
      if (res === 'ok') aciertos++; else if (res === 'mal') fallos++; else blancos++;
    });
    if (practica) {
      // descarta las no respondidas para que el resultado solo muestre lo hecho
      const mantener = s.corregidas.map(Boolean);
      for (const campo of ['preguntas', 'respuestas', 'corregidas']) s[campo] = s[campo].filter((_, k) => mantener[k]);
    }
    s.terminado = true;
    s.fin = Date.now();
    s.resumen = { aciertos, fallos, blancos, total: evaluadas };
    if (evaluadas) {
      d.historial.push({
        fecha: s.fin, asig: s.asig, modo: s.modo, origen: s.origen, opciones: s.opciones,
        total: evaluadas, aciertos, fallos, blancos, duracion: s.fin - s.inicio,
      });
    }
    guardar();
    location.hash = '#/resultados';
  };

  const tic = () => {
    clearInterval(reloj);
    if (!s.limite) return;
    const act = () => {
      const el = document.getElementById('reloj');
      const queda = s.limite - Date.now();
      if (el) {
        el.textContent = '⏱ ' + mmss(queda);
        el.classList.toggle('urgente', queda < 60000);
      }
      if (queda <= 0) finalizar();
    };
    act();
    reloj = setInterval(act, 1000);
  };

  teclas = (e) => {
    const q = s.preguntas[s.actual];
    const n = '12345'.indexOf(e.key) >= 0 ? '12345'.indexOf(e.key) : 'abcde'.indexOf(e.key.toLowerCase());
    if (n >= 0 && n < q.opciones.length && e.key.length === 1) return responder(n);
    if (e.key === 'ArrowRight' || (e.key === 'Enter' && (!practica || s.corregidas[s.actual]))) {
      e.preventDefault();
      if (practica && s.actual === s.preguntas.length - 1) return finalizar();
      return ir(s.actual + 1);
    }
    if (e.key === 'ArrowLeft' && !practica) return ir(s.actual - 1);
  };

  pintar();
}

// ------------------------------------------------------------------ resultados

function vistaResultados() {
  const d = estado();
  const s = d.sesion;
  if (!s?.terminado) return (location.hash = '#/');
  const { aciertos, fallos, blancos, total } = s.resumen;
  const falladas = s.preguntas.filter((q, k) => s.respuestas[k] !== q.correcta);

  $app.innerHTML = `
    <div class="cabecera"><div><a href="#/" class="peq">← Asignaturas</a><h1>Resultado</h1>
      <p class="suave">${esc(asignatura(s.asig)?.nombre ?? s.asig)} · ${s.modo === 'examen' ? 'Examen' : 'Práctica'} · ${mmss(s.fin - s.inicio)}</p></div></div>
    <div class="tarjeta fila entre">
      <div><div class="nota">${aciertos}<small> / ${total}</small></div><div class="suave">${pct(aciertos, total)}% de aciertos</div></div>
      <div class="cifras fila" style="gap:1.5rem">
        <div class="cifra"><b style="color:var(--ok)">${aciertos}</b><span>correctas</span></div>
        <div class="cifra"><b style="color:var(--mal)">${fallos}</b><span>incorrectas</span></div>
        <div class="cifra"><b>${blancos}</b><span>en blanco</span></div>
      </div>
    </div>
    <div class="fila" style="margin:1rem 0">
      ${falladas.length ? `<button class="primario" id="otra">Practicar las ${falladas.length} falladas</button>` : ''}
      <a class="boton" href="#/config/${encodeURIComponent(s.asig)}">Nuevo test</a>
      <a class="boton" href="#/repaso/${encodeURIComponent(s.asig)}">Ir a Repaso</a>
    </div>
    <h2>Revisión</h2>
    ${s.preguntas.map((q, k) => {
      const r = s.respuestas[k];
      const est = r === null ? 'blanco' : r === q.correcta ? 'ok' : 'mal';
      return `
      <div class="tarjeta revision ${est}">
        <div class="fila entre"><b>${k + 1}. ${est === 'ok' ? '✅' : est === 'mal' ? '❌' : '⬜ En blanco'}</b>${etiqueta(q.dificultad)}</div>
        <div style="margin-top:.35rem">${esc(q.enunciado)}</div>
        <ul>${q.opciones.map((o, j) => `
          <li class="${j === q.correcta ? 'correcta' : j === r ? 'incorrecta' : ''}"><b>${LETRAS[j]}.</b> ${esc(o)}${j === r ? ' <span class="suave peq">(tu respuesta)</span>' : ''}</li>`).join('')}
        </ul>
        <div class="suave peq">${esc(q.explicacion)}</div>
        <div class="fuente">📄 ${fuenteTxt(q.fuente)}</div>
      </div>`;
    }).join('')}`;

  document.getElementById('otra')?.addEventListener('click', async () => {
    const todas = await preguntasDe(s.asig);
    const ids = new Set(falladas.map((q) => q.id));
    iniciarSesion(s.asig, barajar(todas.filter((q) => ids.has(q.id))), { modo: 'practica', opciones: s.opciones, origen: 'repaso' });
  });
}

// ------------------------------------------------------------------ repaso

async function vistaRepaso(asigId) {
  const { asignaturas } = await cargarIndice();
  const rep = idsEnRepaso();

  if (!asigId) {
    const con = asignaturas.filter((a) => rep[a.id]?.length);
    $app.innerHTML = `
      <div class="cabecera"><div><h1>Repaso</h1>
      <p class="suave">Aquí van las preguntas falladas o dejadas en blanco. Salen al acertarlas ${ACIERTOS_PARA_SALIR} veces seguidas.</p></div></div>
      ${con.length ? `<div class="rejilla">${con.map((a) => `
        <div class="tarjeta asig"><h3>${esc(a.nombre)}</h3>
          <div class="cifras"><div class="cifra"><b>${rep[a.id].length}</b><span>en repaso</span></div></div>
          <div class="fila"><a class="boton primario" href="#/config/${encodeURIComponent(a.id)}?origen=repaso">Practicar</a>
          <a class="boton" href="#/repaso/${encodeURIComponent(a.id)}">Ver preguntas</a></div>
        </div>`).join('')}</div>`
      : `<div class="tarjeta vacio"><h3>Nada que repasar 🎉</h3><p class="suave">Cuando falles una pregunta aparecerá aquí.</p></div>`}`;
    return;
  }

  const a = asignatura(asigId);
  if (!a) return (location.hash = '#/repaso');
  const ids = new Set(rep[asigId] ?? []);
  const qs = (await preguntasDe(asigId)).filter((q) => ids.has(q.id));
  $app.innerHTML = `
    <div class="cabecera"><div><a href="#/repaso" class="peq">← Repaso</a><h1>${esc(a.nombre)}</h1>
      <p class="suave">${qs.length} pregunta${qs.length === 1 ? '' : 's'} en repaso</p></div>
      ${qs.length ? `<div class="fila"><button class="primario" id="ya">Repasar todas ya</button>
      <a class="boton" href="#/config/${encodeURIComponent(asigId)}?origen=repaso">Configurar…</a></div>` : ''}
    </div>
    ${qs.length ? `<div class="tarjeta"><table>
      <thead><tr><th>Pregunta</th><th>Fichero</th><th class="num">Progreso</th></tr></thead>
      <tbody>${qs.map((q) => {
        const s = stat(asigId, q.id);
        return `<tr><td>${esc(q.enunciado)} ${etiqueta(q.dificultad)}</td><td class="suave peq">${fuenteTxt(q.fuente)}</td>
          <td class="num racha" title="${s.racha}/${ACIERTOS_PARA_SALIR} aciertos seguidos">${'●'.repeat(s.racha)}${'○'.repeat(ACIERTOS_PARA_SALIR - s.racha)}</td></tr>`;
      }).join('')}</tbody></table></div>`
    : `<div class="tarjeta vacio"><h3>Nada que repasar 🎉</h3></div>`}`;
  document.getElementById('ya')?.addEventListener('click', () => {
    const cfg = estado().config[asigId];
    iniciarSesion(asigId, barajar(qs), { modo: 'practica', opciones: cfg?.opciones ?? 3, origen: 'repaso' });
  });
}

// ------------------------------------------------------------------ estadísticas

async function vistaEstadisticas(asigId) {
  const { asignaturas } = await cargarIndice();
  if (!asignaturas.length) {
    $app.innerHTML = `<div class="tarjeta vacio"><h3>Sin datos todavía</h3></div>`;
    return;
  }
  const d = estado();
  const a = asignatura(asigId) ?? asignaturas[0];
  const qs = await preguntasDe(a.id);
  const hist = d.historial.filter((h) => h.asig === a.id).reverse();

  const porFichero = a.ficheros.map((f) => {
    const deF = qs.filter((q) => q.fichero === f.fichero);
    let vistas = 0, int = 0, ac = 0, rep = 0;
    for (const q of deF) {
      const s = stat(a.id, q.id);
      if (!s) continue;
      vistas++; int += s.intentos; ac += s.aciertos; rep += s.repaso ? 1 : 0;
    }
    return { fichero: f.fichero, total: deF.length, vistas, int, ac, rep };
  });
  const tot = porFichero.reduce((t, f) => ({ total: t.total + f.total, vistas: t.vistas + f.vistas, int: t.int + f.int, ac: t.ac + f.ac, rep: t.rep + f.rep }),
    { total: 0, vistas: 0, int: 0, ac: 0, rep: 0 });

  $app.innerHTML = `
    <div class="cabecera"><div><h1>Estadísticas</h1></div>
      ${asignaturas.length > 1 ? `<select id="sel" style="width:auto">${asignaturas.map((x) => `<option value="${esc(x.id)}" ${x.id === a.id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>` : `<b>${esc(a.nombre)}</b>`}
    </div>
    <div class="tarjeta"><div class="cifras fila" style="gap:2rem">
      <div class="cifra"><b>${hist.length}</b><span>tests hechos</span></div>
      <div class="cifra"><b>${tot.vistas}/${tot.total}</b><span>preguntas vistas</span></div>
      <div class="cifra"><b>${tot.int ? pct(tot.ac, tot.int) + '%' : '—'}</b><span>aciertos (respuestas)</span></div>
      <div class="cifra"><b>${tot.rep}</b><span>en repaso</span></div>
    </div></div>
    <h2>Por fichero</h2>
    <div class="tarjeta"><table>
      <thead><tr><th>Fichero</th><th class="num">Vistas</th><th class="num">Aciertos</th><th></th><th class="num">Repaso</th></tr></thead>
      <tbody>${porFichero.map((f) => `
        <tr><td>${esc(f.fichero)}</td><td class="num">${f.vistas}/${f.total}</td>
        <td class="num">${f.int ? pct(f.ac, f.int) + '%' : '—'}</td>
        <td><div class="barra-pct"><div style="width:${pct(f.ac, f.int)}%"></div></div></td>
        <td class="num">${f.rep || ''}</td></tr>`).join('')}
      </tbody></table></div>
    <h2>Historial</h2>
    ${hist.length ? `<div class="tarjeta"><table>
      <thead><tr><th>Fecha</th><th>Modo</th><th class="num">Opciones</th><th class="num">Resultado</th><th class="num">%</th><th class="num">Tiempo</th></tr></thead>
      <tbody>${hist.slice(0, 100).map((h) => `
        <tr><td>${fecha(h.fecha)}</td><td>${h.modo === 'examen' ? 'Examen' : 'Práctica'}${h.origen === 'repaso' ? ' · repaso' : ''}</td>
        <td class="num">${h.opciones}</td><td class="num">${h.aciertos}/${h.total}${h.blancos ? ` <span class="suave peq">(${h.blancos} en blanco)</span>` : ''}</td>
        <td class="num">${pct(h.aciertos, h.total)}%</td><td class="num">${mmss(h.duracion)}</td></tr>`).join('')}
      </tbody></table></div>` : `<p class="suave">Aún no has hecho ningún test de esta asignatura.</p>`}
    <div style="margin-top:2rem"><button class="peligro chico" id="borrar">Borrar el progreso de esta asignatura</button></div>`;

  document.getElementById('sel')?.addEventListener('change', (e) => (location.hash = '#/estadisticas/' + encodeURIComponent(e.target.value)));
  document.getElementById('borrar').onclick = async () => {
    if (await confirmar('Borrar progreso', `Se borrarán el historial, las estadísticas y el Repaso de <b>${esc(a.nombre)}</b>. Las preguntas no se tocan.`, { si: 'Borrar', peligro: true })) {
      borrarAsignatura(a.id);
      navegar();
    }
  };
}

// ------------------------------------------------------------------ arranque

fetch('/api/estado').then((r) => r.ok && r.json()).then((j) => {
  if (j?.servidor) document.getElementById('nav-generar').hidden = false;
}).catch(() => {});
navegar();
