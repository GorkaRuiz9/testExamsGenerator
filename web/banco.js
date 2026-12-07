// Carga del banco de preguntas (preguntas/index.json y un JSON por fichero de origen).
const BASE = '../preguntas/';
let indice = null;
const cache = new Map(); // asig -> Promise<preguntas[]>

export async function cargarIndice(forzar = false) {
  if (indice && !forzar) return indice;
  try {
    const r = await fetch(BASE + 'index.json', { cache: 'no-store' });
    indice = r.ok ? await r.json() : { asignaturas: [] };
  } catch {
    indice = { asignaturas: [] };
  }
  if (forzar) cache.clear();
  return indice;
}

export function asignatura(id) {
  return indice?.asignaturas.find((a) => a.id === id);
}

/** Todas las preguntas de una asignatura, con `asig` y `fichero` añadidos. */
export function preguntasDe(asigId) {
  if (!cache.has(asigId)) {
    const a = asignatura(asigId);
    const p = Promise.all(
      (a?.ficheros ?? []).map(async (f) => {
        const r = await fetch(BASE + f.archivo, { cache: 'no-store' });
        if (!r.ok) return [];
        const banco = await r.json();
        return banco.preguntas.map((q) => ({ ...q, asig: asigId, fichero: banco.fichero }));
      }),
    ).then((listas) => listas.flat());
    cache.set(asigId, p);
  }
  return cache.get(asigId);
}
