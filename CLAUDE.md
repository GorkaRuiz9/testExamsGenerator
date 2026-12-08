# CLAUDE.md

Generador de exámenes tipo test: Claude Code genera preguntas a partir del material de las asignaturas, y la app web estática (`web/`) las sirve en modo examen o práctica. Lee el README para la visión general.

## Reglas

- Para generar preguntas usa la skill `/generar-preguntas` (`.claude/skills/generar-preguntas/SKILL.md`), que contiene las reglas de calidad.
- **Nunca edites a mano los JSON de `preguntas/`**: todo pasa por `scripts/preguntas.py`. El `id` es un hash del enunciado y `validar` lo comprueba.
- `materiales/` y `.cache/` no se versionan (derechos de autor y tamaño). `preguntas/` sí.
- Solo librería estándar en Python y JS vanilla sin build. No añadas dependencias sin preguntar.
- La UI está en castellano. Las preguntas, en el idioma del material.
- `TESTGEN_RAIZ` permite apuntar los scripts y el servidor a otra raíz de datos (se usa en los tests).

## Decisiones de diseño

- 1 correcta + 4 distractores por pregunta. La app recorta a 2-5 opciones al azar, así que no se permiten opciones que hagan referencia a otras.
- Nota = número de aciertos, sin penalización.
- Repaso: entra al fallar o dejar en blanco, y sale con 2 aciertos seguidos (`ACIERTOS_PARA_SALIR` en `web/estado.js`).
- El progreso se guarda solo en `localStorage`, sin sincronización.
- `server.py` es opcional: llama al MCP de Moodle directamente por stdio para listar y descargar, y usa `claude -p` (stream-json) solo para generar, con una lista cerrada de herramientas permitidas.

- `android/` envuelve `web/` en un WebView que sirve web/ y preguntas/ desde los assets bajo `https://testgen.local/` (origen fijo para que `localStorage` sobreviva a las reinstalaciones). Se compila sin Gradle con `android/instalar.sh`, que excluye `generar.js`.

## Pruebas

```bash
python3 -m unittest discover tests
```
