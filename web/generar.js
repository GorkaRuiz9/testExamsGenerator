// Vista "Generar" (requiere server.py): material, descarga de Moodle y lanzamiento de Claude Code.
import { cargarIndice } from './banco.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ESTADOS = { 'sin-preguntas': ['Sin preguntas', 'media'], ok: ['Con preguntas', 'facil'], modificado: ['Modificado', 'dificil'] };
const ACEPTA = '.pdf,.ppt,.pptx,.odp,.doc,.docx,.odt,.html,.htm,.txt,.md,.ipynb';

async function api(ruta, cuerpo) {
  const r = await fetch('/api/' + ruta, cuerpo === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}

const limpiarNombreCurso = (n) => n.replace(/^\d{4}-\d{2}\s+/, '').replace(/\s*(\([a-z]{2}\))?(\(\d+\))*\s*$/i, '').trim();

let fuente = null; // EventSource activo

export async function vistaGenerar($app) {
  fuente?.close();
  const st = { asig: sessionStorage.getItem('gen-asig') || '', info: null, moodle: null, reparto: null };

  $app.innerHTML = `
    <div class="cabecera"><div><h1>Generar preguntas</h1>
      <p class="suave">Elige el material y Claude Code generará las preguntas en segundo plano.</p></div></div>
    <div id="trabajo"></div>
    <div class="tarjeta" id="sec-asig"></div>
    <div class="tarjeta" id="sec-material" hidden></div>
    <div class="tarjeta" id="sec-gen" hidden></div>`;
  const $ = (id) => document.getElementById(id);

  // ---------------------------------------------------------------- 1. asignatura
  async function pintarAsignaturas() {
    const lista = await api('asignaturas');
    if (st.asig && !lista.some((a) => a.id === st.asig)) st.asig = '';
    $('sec-asig').innerHTML = `
      <h3>1. Asignatura</h3>
      <div class="fila">
        <select id="sel-asig" style="width:auto; min-width:16rem">
          <option value="">— Elige —</option>
          ${lista.map((a) => `<option value="${esc(a.id)}" ${a.id === st.asig ? 'selected' : ''}>${esc(a.nombre)}</option>`).join('')}
        </select>
        <button id="nueva-moodle">＋ Desde Moodle</button>
        <button id="nueva-manual">＋ Manual</button>
      </div>
      <div id="nueva" style="margin-top:1rem"></div>`;
    $('sel-asig').onchange = (e) => elegirAsig(e.target.value);
    $('nueva-manual').onclick = () => {
      $('nueva').innerHTML = `<div class="fila"><input type="text" id="nombre-nueva" placeholder="Nombre de la asignatura" style="width:20rem">
        <button class="primario" id="crear">Crear</button></div>`;
      $('nombre-nueva').focus();
      $('crear').onclick = async () => {
        const nombre = $('nombre-nueva').value.trim();
        if (nombre) crearAsig({ nombre });
      };
    };
    $('nueva-moodle').onclick = async () => {
      $('nueva').innerHTML = `<span class="suave">Cargando cursos de Moodle…</span>`;
      try {
        const cursos = await api('moodle/cursos');
        $('nueva').innerHTML = `<div class="lista-check">${cursos.map((c) => `
          <label><input type="radio" name="curso" value="${c.id}" data-nombre="${esc(limpiarNombreCurso(c.nombre))}"> ${esc(c.nombre)}</label>`).join('')}</div>
          <div class="fila" style="margin-top:.5rem"><button class="primario" id="crear">Usar este curso</button></div>`;
        $('crear').onclick = () => {
          const r = document.querySelector('[name=curso]:checked');
          if (r) crearAsig({ nombre: r.dataset.nombre, moodle_id: +r.value });
        };
      } catch (e) {
        $('nueva').innerHTML = `<span style="color:var(--mal)">No se pudo hablar con Moodle: ${esc(e.message)}</span>`;
      }
    };
  }

  async function crearAsig(datos) {
    const ficha = await api('asignatura', datos);
    await elegirAsig(ficha.id);
    await pintarAsignaturas();
  }

  async function elegirAsig(id) {
    st.asig = id;
    st.moodle = null;
    st.reparto = null;
    sessionStorage.setItem('gen-asig', id);
    $('sec-material').hidden = $('sec-gen').hidden = !id;
    if (id) await pintarMaterial();
  }

  // ---------------------------------------------------------------- 2. material
  async function pintarMaterial() {
    st.info = await api('ficheros?asig=' + encodeURIComponent(st.asig));
    const { asignatura, ficheros } = st.info;
    const marcados = new Set(ficheros.filter((f) => f.estado !== 'ok').map((f) => f.fichero));
    $('sec-material').innerHTML = `
      <div class="fila entre"><h3>2. Material de ${esc(asignatura.nombre)}</h3>
        <div class="fila">
          ${asignatura.moodle_id ? `<button id="ver-moodle" class="chico">Traer de Moodle</button>` : ''}
          <label class="boton chico">Subir ficheros<input type="file" id="subir" multiple accept="${ACEPTA}" hidden></label>
        </div>
      </div>
      <div id="moodle"></div>
      ${ficheros.length ? `
        <table style="margin-top:.5rem"><thead><tr><th></th><th>Fichero</th><th class="num">Págs.</th><th>Estado</th><th class="num">Preguntas</th><th></th></tr></thead>
        <tbody>${ficheros.map((f) => `
          <tr><td><input type="checkbox" name="mat" value="${esc(f.fichero)}" ${marcados.has(f.fichero) ? 'checked' : ''}></td>
          <td>${esc(f.fichero)}</td><td class="num">${f.paginas}</td>
          <td><span class="etiqueta ${ESTADOS[f.estado][1]}">${ESTADOS[f.estado][0]}</span></td>
          <td class="num">${f.preguntas || ''}</td>
          <td class="num"><button class="chico peligro" data-borrar="${esc(f.fichero)}" title="Quitar de materiales/">✕</button></td></tr>`).join('')}
        </tbody></table>
        <p class="suave peq">Marca los ficheros que entran en esta generación. Los que ya tienen preguntas solo se marcan si quieres <b>más</b>.</p>`
      : `<div class="vacio suave" id="soltar">Arrastra aquí PDFs, PPTs o HTMLs, súbelos o tráelos de Moodle.</div>`}`;

    $('subir').onchange = (e) => subir([...e.target.files]);
    $('sec-material').ondragover = (e) => e.preventDefault();
    $('sec-material').ondrop = (e) => { e.preventDefault(); subir([...e.dataTransfer.files]); };
    $('ver-moodle')?.addEventListener('click', pintarMoodle);
    $('sec-material').querySelectorAll('[data-borrar]').forEach((b) => (b.onclick = async () => {
      await api('borrar-material', { asig: st.asig, fichero: b.dataset.borrar });
      pintarMaterial();
    }));
    $('sec-material').querySelectorAll('[name=mat]').forEach((c) => (c.onchange = () => { st.reparto = null; pintarGen(); }));
    pintarGen();
  }

  async function subir(files) {
    for (const f of files) {
      const r = await fetch(`/api/subir?asig=${encodeURIComponent(st.asig)}&nombre=${encodeURIComponent(f.name)}`, { method: 'POST', body: f });
      if (!r.ok) alertaEn('moodle', `${f.name}: ${(await r.json()).error}`);
    }
    pintarMaterial();
  }

  function alertaEn(id, texto) {
    $(id).insertAdjacentHTML('beforeend', `<p style="color:var(--mal)" class="peq">${esc(texto)}</p>`);
  }

  async function pintarMoodle() {
    $('moodle').innerHTML = `<p class="suave">Leyendo el curso en Moodle…</p>`;
    try {
      st.moodle ??= await api('moodle/ficheros?curso=' + st.info.asignatura.moodle_id);
    } catch (e) {
      $('moodle').innerHTML = `<p style="color:var(--mal)">${esc(e.message)}</p>`;
      return;
    }
    const locales = new Set(st.info.ficheros.map((f) => f.fichero));
    const fs = st.moodle.ficheros.filter((f) => f.soportado);
    const secciones = [...new Set(fs.map((f) => f.seccion))];
    const ext = st.moodle.enlaces.filter((l) => /docs\.google\.com\/(presentation|document)/.test(l.url));
    $('moodle').innerHTML = `
      <div class="tarjeta" style="background:var(--fondo); margin:.75rem 0">
        ${fs.length ? secciones.map((s) => `
          <div class="peq suave" style="margin-top:.5rem"><b>${esc(s)}</b></div>
          ${fs.filter((f) => f.seccion === s).map((f) => `
            <label class="fila" style="gap:.4rem"><input type="checkbox" name="mdl" value="${esc(f.url)}" data-nombre="${esc(f.nombre)}"
              ${locales.has(f.nombre) ? 'disabled' : 'checked'}> ${esc(f.nombre)} <span class="suave peq">${esc(f.tamano)}${locales.has(f.nombre) ? ' · ya descargado' : ''}</span></label>`).join('')}`).join('')
          : '<p class="suave">No hay ficheros descargables con formato soportado.</p>'}
        ${ext.length ? `<p class="suave peq" style="margin-top:.75rem">⚠️ ${ext.length} material(es) enlazados a Google Docs/Slides no se pueden descargar desde Moodle.
          Descárgalos como PDF y súbelos a mano:<br>${ext.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.seccion)}</a>`).join(' · ')}</p>` : ''}
        <div class="fila" style="margin-top:.75rem"><button class="primario chico" id="descargar">Descargar seleccionados</button>
        <button class="chico" id="cerrar-moodle">Cerrar</button></div>
      </div>`;
    $('cerrar-moodle').onclick = () => ($('moodle').innerHTML = '');
    $('descargar').onclick = async (e) => {
      const sel = [...document.querySelectorAll('[name=mdl]:checked')].map((c) => ({ url: c.value, nombre: c.dataset.nombre }));
      if (!sel.length) return;
      e.target.disabled = true;
      e.target.textContent = `Descargando ${sel.length}…`;
      const r = await api('moodle/descargar', { asig: st.asig, ficheros: sel });
      await pintarMaterial();
      r.errores.forEach((x) => alertaEn('moodle', `${x.fichero}: ${x.error}`));
    };
  }

  // ---------------------------------------------------------------- 3. generación
  function marcados() {
    return [...document.querySelectorAll('[name=mat]:checked')].map((c) => c.value);
  }

  function pintarGen() {
    const sel = marcados();
    const paginas = st.info.ficheros.filter((f) => sel.includes(f.fichero)).reduce((s, f) => s + f.paginas, 0);
    const total = st.reparto ? st.reparto.reduce((s, r) => s + r.preguntas, 0) : Math.max(10, Math.round(paginas * 1.5));
    const mezcla = JSON.parse(localStorage.getItem('testgen:mezcla') || '[30,50,20]');
    $('sec-gen').innerHTML = `
      <h3>3. Generación</h3>
      ${!sel.length ? '<p class="suave">Marca al menos un fichero.</p>' : `
      <div class="fila" style="gap:2rem; align-items:flex-start">
        <div class="campo"><label for="total">Total de preguntas</label><input type="number" id="total" min="1" value="${total}"></div>
        <div class="campo"><span class="titulo">Mezcla % (fácil / media / difícil)</span>
          <div class="fila">${mezcla.map((v, k) => `<input type="number" class="mezcla" min="0" max="100" value="${v}" style="width:4.5rem" aria-label="${['fácil', 'media', 'difícil'][k]}">`).join(' ')}</div></div>
        <div class="campo"><label for="modelo">Modelo</label>
          <select id="modelo" style="width:auto"><option value="">Por defecto</option><option value="opus">Opus</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option></select></div>
      </div>
      <div id="reparto"></div>
      <div class="fila"><button id="calc">Calcular reparto</button><button class="primario" id="lanzar">Generar</button></div>`}`;
    if (!sel.length) return;
    if (st.reparto) pintarReparto();
    $('total').oninput = () => { st.reparto = null; $('reparto').innerHTML = ''; };
    $('calc').onclick = async () => {
      st.reparto = await api('reparto', { asig: st.asig, total: +$('total').value, ficheros: sel });
      pintarReparto();
    };
    $('lanzar').onclick = async (e) => {
      if (!st.reparto) st.reparto = await api('reparto', { asig: st.asig, total: +$('total').value, ficheros: sel });
      const mez = [...document.querySelectorAll('.mezcla')].map((x) => +x.value || 0);
      localStorage.setItem('testgen:mezcla', JSON.stringify(mez));
      const reparto = Object.fromEntries(st.reparto.map((r) => [r.fichero, r.preguntas]));
      e.target.disabled = true;
      try {
        const t = await api('generar', { asig: st.asig, reparto, mezcla: mez, modelo: $('modelo').value });
        seguir(t);
      } catch (err) {
        alertaEn('sec-gen', err.message);
        e.target.disabled = false;
      }
    };
  }

  function pintarReparto() {
    $('reparto').innerHTML = `
      <table style="margin-bottom:1rem"><thead><tr><th>Fichero</th><th class="num">Págs.</th><th class="num">Preguntas</th></tr></thead>
      <tbody>${st.reparto.map((r, k) => `<tr><td>${esc(r.fichero)}</td><td class="num">${r.paginas}</td>
        <td class="num"><input type="number" min="0" value="${r.preguntas}" data-k="${k}" style="width:5.5rem"></td></tr>`).join('')}</tbody></table>`;
    $('reparto').querySelectorAll('[data-k]').forEach((i) => (i.oninput = () => {
      st.reparto[+i.dataset.k].preguntas = Math.max(0, +i.value || 0);
      $('total').value = st.reparto.reduce((s, r) => s + r.preguntas, 0);
    }));
  }

  // ---------------------------------------------------------------- 4. seguimiento
  function seguir(t) {
    fuente?.close();
    $('trabajo').innerHTML = `
      <div class="tarjeta" style="margin-bottom:1rem">
        <div class="fila entre"><div><b>Generando · ${esc(t.descripcion)}</b> <span class="suave peq" id="t-estado">en curso…</span></div>
          <button class="chico peligro" id="cancelar">Cancelar</button></div>
        <div class="suave peq" id="t-prog" style="margin:.5rem 0"></div>
        <div class="registro" id="registro"></div>
      </div>`;
    $('cancelar').onclick = () => api(`trabajos/${t.id}/cancelar`, {});
    const reg = $('registro');
    fuente = new EventSource(`/api/trabajos/${t.id}/eventos`);
    fuente.onmessage = async (m) => {
      const ev = JSON.parse(m.data);
      const abajo = reg.scrollTop + reg.clientHeight >= reg.scrollHeight - 20;
      const clase = { herramienta: 'herr', progreso: 'prog', error: 'err', aviso: 'err' }[ev.tipo] ?? '';
      if (ev.tipo === 'progreso') $('t-prog').textContent = ev.texto;
      if (ev.tipo !== 'fin') {
        const pre = ev.tipo === 'herramienta' ? '› ' : ev.tipo === 'progreso' ? '▶ ' : '';
        reg.insertAdjacentHTML('beforeend', `<div class="${clase}">${esc(pre + ev.texto)}</div>`);
      }
      if (abajo) reg.scrollTop = reg.scrollHeight;
      if (ev.tipo === 'fin') {
        fuente.close();
        const txt = { ok: '✅ terminado', error: '❌ error', cancelado: 'cancelado' }[ev.texto] ?? ev.texto;
        $('t-estado').textContent = txt;
        $('cancelar').remove();
        await cargarIndice(true);
        if (st.asig) await pintarMaterial();
        $('trabajo').querySelector('.tarjeta').insertAdjacentHTML('beforeend',
          `<div class="fila" style="margin-top:.75rem"><a class="boton primario chico" href="#/">Ir a los tests</a></div>`);
      }
    };
  }

  // ---------------------------------------------------------------- arranque
  await pintarAsignaturas();
  if (st.asig) await elegirAsig(st.asig);
  const enCurso = (await api('trabajos')).find((t) => t.estado === 'en-curso');
  if (enCurso) seguir(enCurso);
}
