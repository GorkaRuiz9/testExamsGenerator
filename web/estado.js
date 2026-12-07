// Progreso del usuario guardado en localStorage (un solo objeto versionado).
const CLAVE = 'testgen:v1';
export const ACIERTOS_PARA_SALIR = 2; // aciertos seguidos para salir de Repaso

function vacio() {
  return { version: 1, stats: {}, historial: [], config: {}, sesion: null };
}

function cargar() {
  try {
    const d = JSON.parse(localStorage.getItem(CLAVE));
    if (d && d.version === 1) return { ...vacio(), ...d };
  } catch { /* datos corruptos: se empieza de cero */ }
  return vacio();
}

let datos = cargar();

export const estado = () => datos;

export function guardar() {
  localStorage.setItem(CLAVE, JSON.stringify(datos));
}

const clave = (asig, id) => `${asig}:${id}`;

export function stat(asig, id) {
  return datos.stats[clave(asig, id)];
}

/** resultado: 'ok' | 'mal' | 'blanco'. Fallos y blancos van a Repaso. */
export function registrar(asig, id, resultado) {
  const s = (datos.stats[clave(asig, id)] ??= { intentos: 0, aciertos: 0, repaso: false, racha: 0 });
  s.intentos++;
  s.ultima = Date.now();
  if (resultado === 'ok') {
    s.aciertos++;
    if (s.repaso && ++s.racha >= ACIERTOS_PARA_SALIR) {
      s.repaso = false;
      s.racha = 0;
    }
  } else {
    s.repaso = true;
    s.racha = 0;
  }
}

/** ids en Repaso de una asignatura (o de todas: devuelve {asig: [ids]}). */
export function idsEnRepaso(asig) {
  const res = {};
  for (const [k, s] of Object.entries(datos.stats)) {
    if (!s.repaso) continue;
    const i = k.indexOf(':');
    (res[k.slice(0, i)] ??= []).push(k.slice(i + 1));
  }
  return asig ? res[asig] ?? [] : res;
}

export function borrarAsignatura(asig) {
  for (const k of Object.keys(datos.stats)) if (k.startsWith(asig + ':')) delete datos.stats[k];
  datos.historial = datos.historial.filter((h) => h.asig !== asig);
  delete datos.config[asig];
  if (datos.sesion?.asig === asig) datos.sesion = null;
  guardar();
}
