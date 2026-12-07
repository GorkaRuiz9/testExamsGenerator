---
name: generar-preguntas
description: Genera preguntas tipo test para una asignatura a partir de sus materiales (PDF, PPT/PPTX, HTML...), descargándolos de Moodle o desde materiales/. Úsala cuando el usuario quiera generar, ampliar o regenerar preguntas de examen.
argument-hint: "[asignatura] [--moodle ID] [--ficheros a.pdf b.pptx] [--total N] [--mezcla 30/50/20] [--no-interactivo] [--paralelo]"
---

# Generar preguntas tipo test

Generas un banco de preguntas tipo test a partir de los materiales de una asignatura. Las preguntas se responden luego en la app web (`web/`). Todo el trabajo con ficheros del banco pasa por `scripts/preguntas.py`: **nunca edites a mano los JSON de `preguntas/`**.

Argumentos recibidos: `$ARGUMENTS`

## Modos

- **Interactivo** (por defecto): pregunta al usuario lo que falte con la herramienta AskUserQuestion (o en texto si no está disponible) y pide confirmación del reparto antes de generar.
- **No interactivo** (`--no-interactivo`, lo usa el servidor web): no preguntes nada. Usa los argumentos y los valores por defecto. Si falta algo imprescindible (la asignatura), termina explicando qué falta. El servidor pasa detrás de `--no-interactivo` un JSON como este:
  `{"asignatura": "<slug>", "reparto": {"Tema1.pdf": 40, "Tema2.pptx": 25}, "mezcla": [30, 50, 20]}`
  En ese caso el material ya está en `materiales/<slug>/`: sáltate la descarga y la elección y genera exactamente ese reparto. Ve escribiendo líneas cortas de progreso que empiecen por `PROGRESO:`, por ejemplo `PROGRESO: Tema3.pdf lote 2/4 (50/100 preguntas)`, porque la web las muestra.

Valores por defecto: todos los ficheros en estado `sin-preguntas` o `modificado`; total = 1,5 × páginas, redondeado (mínimo 10 por fichero); mezcla `30/50/20` (fácil/media/difícil).

## Paso 1. Asignatura y material

1. Identifica la asignatura. El *slug* es el nombre de la carpeta en `materiales/<slug>/` (minúsculas y guiones, por ejemplo `redes-neuronales`).
   - Si viene `--moodle ID` o el usuario quiere sacarla de Moodle: usa `mcp__moodle__list_courses` (si no hay ID) y `mcp__moodle__get_course_contents` para listar los ficheros del curso.
   - Registra la asignatura: `python3 scripts/preguntas.py asignatura <slug> --nombre "<nombre legible>" [--moodle-id ID]`.
2. **Descarga de Moodle** (si procede): enseña al usuario la lista de ficheros del curso (PDF, PPT/PPTX, ODP, DOC/DOCX, HTML, páginas) y que elija cuáles descargar (en modo no interactivo, los indicados en `--ficheros`, o todos los de contenido si no se indica ninguno). Descarta por defecto las guías docentes, los calendarios y los enunciados de entregas. Para cada fichero elegido, llama a `mcp__moodle__get_file`, que devuelve la ruta en una caché, y cópialo con `cp` a `materiales/<slug>/` **manteniendo su nombre original**. Las páginas de Moodle (tipo "page") guárdalas como `.html`. No descargues lo que ya esté en `materiales/<slug>/` con el mismo nombre, salvo que el usuario quiera actualizarlo.
3. Ejecuta `python3 scripts/preguntas.py info <slug>` para ver el inventario: páginas, estado (`sin-preguntas` / `ok` / `modificado`) y preguntas que ya existen.

## Paso 2. Qué se genera

1. Elección de ficheros: en modo interactivo, enséñale el inventario y deja que elija. Un fichero en estado `ok` solo entra si el usuario quiere **más** preguntas de él. Si un fichero está `modificado`, pregúntale si quiere añadir preguntas sobre lo nuevo; las preguntas que ya existen no se borran.
2. Total de preguntas (sin límite: 300 es un valor válido) y mezcla de dificultad.
3. Reparto: `python3 scripts/preguntas.py reparto <slug> --total N --ficheros <f1> <f2> ...` (proporcional al tamaño). En modo interactivo, enséñalo en una tabla y deja que lo ajuste.

## Paso 3. Generación por lotes

Por cada fichero, en orden:

1. **Lectura del material**: los PDF, HTML, TXT y MD se leen directamente con la herramienta Read; los PDF largos, por rangos de páginas (`pages`, máximo 20 por llamada). Los PPT/PPTX/ODP/DOC/DOCX se convierten primero: `python3 scripts/preguntas.py convertir materiales/<slug>/<fichero>` imprime la ruta del PDF convertido, que es la que se lee. Las páginas de ese PDF son las diapositivas. Si una diapositiva es sobre todo un diagrama o una imagen, interprétala visualmente.
2. **Preguntas existentes**: `python3 scripts/preguntas.py existentes <slug> <fichero>`. No repitas enunciados ni preguntes lo mismo con otras palabras.
3. **Lotes**: genera las preguntas en lotes de unas 25. Escribe cada lote como lista JSON en `.cache/lotes/<slug>-<n>.json` y añádelo con
   `python3 scripts/preguntas.py anadir <slug> <fichero> .cache/lotes/<slug>-<n>.json`.
   El comando valida y añade las preguntas válidas. Si rechaza alguna, corrígela según el motivo, escríbela en un lote nuevo y vuelve a añadirla. Atiende también a los avisos.
   Reparte los lotes a lo largo de todo el documento (no te quedes en las primeras páginas) y cumple la mezcla de dificultad que se pidió.
4. Con `--paralelo` (solo si el usuario lo pide), lanza un subagente por fichero con estas mismas instrucciones. Varios agentes nunca deben escribir en el mismo fichero de banco a la vez.

### Formato de cada pregunta del lote

```json
{
  "enunciado": "¿Qué función de activación ...?",
  "correcta": "ReLU",
  "distractores": ["Sigmoide", "Tangente hiperbólica", "Softmax", "Función escalón"],
  "dificultad": "media",
  "explicacion": "ReLU ... porque ... (2-3 frases, citando la idea del material).",
  "fuente": { "fichero": "Tema3.pdf", "pagina": 14 }
}
```

- `fuente.fichero` es exactamente el nombre que da `info` (el original, aunque se haya leído el PDF convertido). `pagina` es la página o diapositiva donde se apoya la pregunta. En HTML se pone `null`.
- No pongas `id`: lo calcula el script.

### Reglas de calidad (obligatorias)

- **Exactamente 1 respuesta correcta y 4 distractores.** La app enseña solo 2-5 opciones elegidas al azar, así que cualquier subconjunto de distractores tiene que funcionar.
- **Prohibido** "todas las anteriores", "ninguna de las anteriores", "A y B son correctas" y cualquier opción que haga referencia a otras.
- Las opciones han de ser **homogéneas**: misma categoría, longitud y estilo parecidos y la misma forma gramatical. La correcta no puede delatarse por ser la más larga, la más precisa o la única que repite palabras del enunciado.
- Los distractores tienen que ser **plausibles**: confusiones típicas, conceptos vecinos del propio temario, cifras cercanas. Nada absurdo ni chistoso.
- La respuesta tiene que ser **inequívoca** según el material. Si un distractor podría ser también correcto, cámbialo.
- Enunciados autocontenidos, sin "según la diapositiva", "en el ejemplo anterior" ni similares. Evita las negaciones; si las usas, resáltalas en MAYÚSCULAS ("¿Cuál NO es...?").
- Pregunta sobre conceptos que importan (definiciones, propiedades, comparaciones, causas y efectos, aplicación), no sobre detalles triviales como el autor de la diapositiva o el número de tema.
- **Idioma**: el del material.
- **Dificultad**:
  - `facil`: recordar una definición o un dato que aparece de forma literal en el material.
  - `media`: relacionar dos conceptos, reconocer un ejemplo, entender un porqué.
  - `dificil`: aplicar a un caso nuevo, comparar alternativas con matices, deducir una consecuencia o detectar el error en un razonamiento.

## Paso 4. Cierre

1. `python3 scripts/preguntas.py validar <slug>`. Si hay errores, corrígelos. Para cambiar una pregunta ya guardada, explícaselo al usuario; no edites los JSON a mano.
2. Haz un resumen: preguntas añadidas por fichero y por dificultad, y el total del banco. Recuerda que las nuevas aparecen al recargar la app (`python3 server.py`, o `python3 -m http.server` y abrir `/web/`).
3. No hagas commit salvo que el usuario lo pida.
