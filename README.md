# TestGen: exámenes tipo test a partir del material de clase

A partir de los PDFs, PPTs y HTMLs de una asignatura, **Claude Code** genera un banco de preguntas tipo test, que luego respondes desde el navegador en modo examen o práctica. Las preguntas que fallas pasan a una sección de **Repaso** y salen de ella cuando las aciertas 2 veces seguidas.

## Uso rápido

```bash
python3 server.py --abrir        # http://127.0.0.1:8000/web/
```

- **Generar** (pestaña de la web): eliges asignatura (desde Moodle o a mano), descargas o subes el material, marcas los ficheros, indicas cuántas preguntas quieres y la mezcla de dificultad, y pulsas *Generar*. El servidor lanza `claude -p` en segundo plano con tu suscripción y muestra el progreso en directo.
- **Desde la terminal**: abre Claude Code en este repo y ejecuta `/generar-preguntas` (modo interactivo).
- **Sin servidor**: `python3 -m http.server` en la raíz del repo y abre `/web/`. Puedes hacer exámenes, pero no generar.

## En la app

- **Configuración del test**: modo *Examen* (se corrige al entregar, con temporizador opcional y preguntas en blanco permitidas) o *Práctica* (corrección y explicación después de cada pregunta), número de preguntas, **2-5 opciones**, dificultad, ficheros, y si quieres todas las preguntas, solo las no vistas o solo las de Repaso.
- **Nota** = número de aciertos (no se resta por fallo).
- **Repaso**: los fallos y las preguntas en blanco entran aquí, y salen con 2 aciertos seguidos.
- **Estadísticas**: historial de tests y % de aciertos por fichero.
- Atajos de teclado: `1-5` o `A-E` para responder, `← →` para moverte, `Enter` para seguir.
- El progreso se guarda en el `localStorage` del navegador, así que en otro navegador empiezas de cero.

## Cómo funciona

```
materiales/<asignatura>/        # material original (no se versiona)
preguntas/<asignatura>/         # banco: un JSON por fichero de origen + asignatura.json
preguntas/index.json            # índice que lee la app (generado)
scripts/preguntas.py            # inventario, conversión, reparto, añadir lotes con validación, índice
.claude/skills/generar-preguntas/SKILL.md   # instrucciones de generación para Claude
server.py                       # servidor local opcional (Moodle + claude -p + SSE)
web/                            # app estática (HTML/CSS/JS sin build)
```

- Cada pregunta tiene **1 correcta + 4 distractores**. La app elige al azar los distractores que necesite según el número de opciones. Por eso están prohibidas las opciones del tipo "todas las anteriores".
- Cada pregunta guarda dificultad (`facil`/`media`/`dificil`), explicación y fuente (fichero y página o diapositiva).
- El `id` es un hash del enunciado: es estable, así que el progreso no se pierde cuando añades preguntas.
- `scripts/preguntas.py anadir` valida cada lote (esquema, opciones repetidas o prohibidas, enunciados duplicados en toda la asignatura) y avisa si la correcta destaca por ser mucho más larga que los distractores.
- Los PPT/PPTX/DOCX se convierten a PDF con LibreOffice para que Claude pueda leerlos.
- El servidor habla directamente con el MCP de Moodle que tengas configurado en Claude Code (`~/.claude.json`) para listar cursos y descargar ficheros. Claude solo interviene para generar las preguntas.

### Limitaciones

- Los materiales enlazados desde Moodle a Google Slides o Docs no se pueden descargar desde Moodle: expórtalos a PDF y súbelos en la pestaña Generar.
- El servidor escucha solo en `127.0.0.1` y rechaza peticiones de otros orígenes.

## Comandos útiles

```bash
python3 scripts/preguntas.py info <asignatura>     # estado del material
python3 scripts/preguntas.py validar               # valida todo el banco
python3 -m unittest discover tests                 # tests
```
