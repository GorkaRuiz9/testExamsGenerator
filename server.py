#!/usr/bin/env python3
"""Servidor local opcional: sirve la app y permite generar preguntas desde el navegador.

    python3 server.py [--puerto 8000] [--abrir]

- Sirve web/ en /web/ y preguntas/ en /preguntas/.
- Habla directamente con el MCP de Moodle configurado en Claude Code (~/.claude.json)
  para listar cursos y descargar ficheros, sin gastar cuota.
- Lanza Claude Code en modo headless (`claude -p`) para generar preguntas con la skill
  /generar-preguntas y retransmite el progreso al navegador por SSE.

Solo librería estándar. Escucha únicamente en 127.0.0.1.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

RAIZ = Path(os.environ.get("TESTGEN_RAIZ") or Path(__file__).resolve().parent).resolve()
APP = Path(__file__).resolve().parent  # código (web/, scripts/, skill)
SERVIDAS = {"web": APP / "web", "preguntas": RAIZ / "preguntas"}
MAX_SUBIDA = 300 * 1024 * 1024

_spec = importlib.util.spec_from_file_location("preguntas", APP / "scripts" / "preguntas.py")
bp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bp)

# Herramientas que puede usar Claude en modo headless (nada más).
HERRAMIENTAS_CLAUDE = [
    "Read", "Write", "Edit", "Glob", "Grep", "Skill",
    "Bash(python3 scripts/preguntas.py:*)", "Bash(mkdir:*)", "Bash(cp:*)", "Bash(ls:*)",
    "mcp__moodle__list_courses", "mcp__moodle__get_course_contents", "mcp__moodle__get_file",
]


# ====================================================================== MCP Moodle

class ClienteMCP:
    """Cliente MCP mínimo por stdio (JSON-RPC por líneas) para el servidor 'moodle'."""

    def __init__(self, nombre: str = "moodle"):
        self.nombre = nombre
        self.proc: subprocess.Popen | None = None
        self.lock = threading.Lock()
        self.siguiente = 0

    def _config(self) -> dict:
        cfg_path = Path.home() / ".claude.json"
        cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
        srv = cfg.get("mcpServers", {}).get(self.nombre) \
            or cfg.get("projects", {}).get(str(APP), {}).get("mcpServers", {}).get(self.nombre)
        if not srv and (APP / ".mcp.json").exists():
            srv = json.loads((APP / ".mcp.json").read_text()).get("mcpServers", {}).get(self.nombre)
        if not srv or srv.get("type", "stdio") != "stdio":
            raise RuntimeError("No encuentro un MCP 'moodle' de tipo stdio en la configuración de Claude Code")
        return srv

    def _arrancar(self) -> None:
        srv = self._config()
        self.proc = subprocess.Popen(
            [srv["command"], *srv.get("args", [])], env={**os.environ, **srv.get("env", {})},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1,
        )
        self._pedir("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                   "clientInfo": {"name": "testgen", "version": "1.0"}})
        self._enviar({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _enviar(self, msg: dict) -> None:
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def _pedir(self, metodo: str, params: dict) -> dict:
        self.siguiente += 1
        mid = self.siguiente
        self._enviar({"jsonrpc": "2.0", "id": mid, "method": metodo, "params": params})
        while True:
            linea = self.proc.stdout.readline()
            if not linea:
                raise RuntimeError("El MCP de Moodle se ha cerrado")
            try:
                msg = json.loads(linea)
            except json.JSONDecodeError:
                continue
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(msg["error"].get("message", "error MCP"))
                return msg["result"]

    def herramienta(self, nombre: str, args: dict | None = None) -> str:
        with self.lock:
            for intento in range(2):
                try:
                    if not self.proc or self.proc.poll() is not None:
                        self._arrancar()
                    res = self._pedir("tools/call", {"name": nombre, "arguments": args or {}})
                    texto = "\n".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
                    if res.get("isError"):
                        raise RuntimeError(texto or "error en la herramienta")
                    return texto
                except (BrokenPipeError, OSError):
                    self.proc = None
                    if intento:
                        raise


moodle = ClienteMCP()


def moodle_cursos() -> list[dict]:
    txt = moodle.herramienta("list_courses", {"filter": "all"})
    return [{"id": int(m.group(1)), "nombre": m.group(2).strip()}
            for m in re.finditer(r"^- \[course (\d+)\] (.+?)(?: — progress.*)?$", txt, re.M)]


def moodle_ficheros(curso: int) -> dict:
    txt = moodle.herramienta("get_course_contents", {"course_id": curso})
    ficheros, enlaces, seccion = [], [], ""
    for linea in txt.splitlines():
        if m := re.match(r"^## (.+)$", linea):
            seccion = m.group(1).strip()
        elif m := re.match(r"^\s*· file: (.+?) \(([^,]+), ([^)]+)\) (\S+)$", linea):
            nombre = m.group(1).strip()
            ficheros.append({
                "seccion": seccion, "nombre": nombre, "tamano": m.group(2), "mime": m.group(3), "url": m.group(4),
                "soportado": Path(nombre).suffix.lower() in bp.EXT_SOPORTADAS,
            })
        elif m := re.match(r"^\s*· link: (\S+)$", linea):
            enlaces.append({"seccion": seccion, "url": m.group(1)})
    return {"ficheros": ficheros, "enlaces": enlaces}


def moodle_descargar(url: str, asig: str, nombre: str) -> str:
    txt = moodle.herramienta("get_file", {"url": url})
    m = re.search(r"^Saved to: (.+)$", txt, re.M)
    candidatos = [m.group(1).strip()] if m else []
    candidatos += [c.rstrip(".,;:)") for c in re.findall(r"(/[^\s\"'`]+)", txt)]
    origen = next((Path(c) for c in candidatos if Path(c).is_file()), None)
    if not origen:
        raise RuntimeError(f"No encontré la ruta del fichero descargado en la respuesta: {txt[:200]}")
    destino = bp.MATERIALES / asig / nombre_seguro(nombre)
    destino.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(origen, destino)
    return destino.name


def nombre_seguro(nombre: str) -> str:
    nombre = Path(unquote(nombre)).name.strip()
    if not nombre or nombre.startswith("."):
        raise ValueError("nombre de fichero no válido")
    return nombre


# ====================================================================== trabajos (claude -p)

class Trabajo:
    def __init__(self, tipo: str, descripcion: str, cmd: list[str]):
        self.id = uuid.uuid4().hex[:8]
        self.tipo, self.descripcion, self.cmd = tipo, descripcion, cmd
        self.eventos: list[dict] = []
        self.estado = "en-curso"
        self.inicio = time.time()
        self.cond = threading.Condition()
        self.proc: subprocess.Popen | None = None

    def emitir(self, tipo: str, texto: str, **extra) -> None:
        with self.cond:
            self.eventos.append({"n": len(self.eventos), "t": round(time.time() - self.inicio, 1),
                                 "tipo": tipo, "texto": texto, **extra})
            self.cond.notify_all()

    def resumen(self) -> dict:
        return {"id": self.id, "tipo": self.tipo, "descripcion": self.descripcion, "estado": self.estado,
                "inicio": self.inicio, "eventos": len(self.eventos)}


trabajos: dict[str, Trabajo] = {}
lock_trabajos = threading.Lock()


def describir_herramienta(nombre: str, entrada: dict) -> str:
    if nombre == "Bash":
        return f"$ {entrada.get('command', '')}"
    if nombre in ("Read", "Write", "Edit"):
        extra = f" (págs. {entrada['pages']})" if entrada.get("pages") else ""
        return f"{nombre} {entrada.get('file_path', '')}{extra}"
    if nombre.startswith("mcp__moodle__"):
        return f"Moodle · {nombre.removeprefix('mcp__moodle__')} {json.dumps(entrada, ensure_ascii=False)[:120]}"
    return f"{nombre} {json.dumps(entrada, ensure_ascii=False)[:120]}"


def ejecutar(trabajo: Trabajo) -> None:
    try:
        trabajo.proc = subprocess.Popen(trabajo.cmd, cwd=APP, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                        stdin=subprocess.DEVNULL, text=True, bufsize=1,
                                        env={**os.environ, "TESTGEN_RAIZ": str(RAIZ)})
    except FileNotFoundError:
        trabajo.estado = "error"
        trabajo.emitir("error", "No se encuentra el comando 'claude' en el PATH")
        trabajo.emitir("fin", "error")
        return
    trabajo.emitir("info", "Claude Code arrancado")
    for linea in trabajo.proc.stdout:
        try:
            ev = json.loads(linea)
        except json.JSONDecodeError:
            continue
        tipo = ev.get("type")
        if tipo == "assistant":
            for b in ev.get("message", {}).get("content", []):
                if b.get("type") == "text" and b["text"].strip():
                    for l in b["text"].strip().splitlines():
                        if l.strip().startswith("PROGRESO:"):
                            trabajo.emitir("progreso", l.strip().removeprefix("PROGRESO:").strip())
                        elif l.strip():
                            trabajo.emitir("texto", l)
                elif b.get("type") == "tool_use":
                    trabajo.emitir("herramienta", describir_herramienta(b.get("name", ""), b.get("input", {})))
        elif tipo == "user":
            for b in ev.get("message", {}).get("content", []) if isinstance(ev.get("message", {}).get("content"), list) else []:
                if b.get("type") == "tool_result" and b.get("is_error"):
                    c = b.get("content")
                    texto = c if isinstance(c, str) else " ".join(x.get("text", "") for x in c or [])
                    trabajo.emitir("aviso", texto[:400])
        elif tipo == "result":
            coste = ev.get("total_cost_usd")
            trabajo.emitir("resultado", ev.get("result", ""), error=bool(ev.get("is_error")),
                           duracion=ev.get("duration_ms"), coste=coste)
    err = trabajo.proc.stderr.read()
    codigo = trabajo.proc.wait()
    if trabajo.estado == "cancelado":
        pass
    elif codigo == 0:
        trabajo.estado = "ok"
    else:
        trabajo.estado = "error"
        trabajo.emitir("error", (err or f"Claude terminó con código {codigo}").strip()[-2000:])
    try:
        bp.construir_indice()
    except Exception as e:  # noqa: BLE001
        trabajo.emitir("aviso", f"No se pudo regenerar el índice: {e}")
    trabajo.emitir("fin", trabajo.estado)


def lanzar_generacion(spec: dict) -> Trabajo:
    with lock_trabajos:
        if any(t.estado == "en-curso" and t.tipo == "generar" for t in trabajos.values()):
            raise RuntimeError("Ya hay una generación en curso")
        claude = shutil.which("claude")
        if not claude:
            raise RuntimeError("No se encuentra el comando 'claude' en el PATH")
        prompt = "/generar-preguntas --no-interactivo " + json.dumps(spec, ensure_ascii=False)
        cmd = [claude, "-p", prompt, "--output-format", "stream-json", "--verbose",
               "--allowedTools", *HERRAMIENTAS_CLAUDE]
        if RAIZ != APP:
            cmd += ["--add-dir", str(RAIZ), "--append-system-prompt",
                    f"Los datos (materiales/, preguntas/, .cache/) están en {RAIZ}, no en el directorio actual."]
        if spec.get("modelo"):
            cmd += ["--model", spec["modelo"]]
        total = sum(spec.get("reparto", {}).values())
        t = Trabajo("generar", f"{spec['asignatura']}: {total} preguntas", cmd)
        trabajos[t.id] = t
    threading.Thread(target=ejecutar, args=(t,), daemon=True).start()
    return t


# ====================================================================== HTTP

class Manejador(SimpleHTTPRequestHandler):
    server_version = "TestGen/1.0"

    def log_message(self, fmt, *args):  # menos ruido: solo errores
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)

    # ---- utilidades
    def json(self, obj, codigo=200):
        cuerpo = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(cuerpo)

    def error_json(self, msg, codigo=400):
        self.json({"error": str(msg)}, codigo)

    def cuerpo_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def mismo_origen(self) -> bool:
        """Evita que otras webs abiertas en el navegador lancen trabajos (CSRF)."""
        origen = self.headers.get("Origin")
        return origen is None or urlparse(origen).hostname in ("127.0.0.1", "localhost")

    # ---- estáticos
    def translate_path(self, path):
        partes = [p for p in unquote(urlparse(path).path).split("/") if p]
        if not partes or partes[0] not in SERVIDAS or any(p in ("..", ".") for p in partes):
            return str(APP / "__no_existe__")
        return str(SERVIDAS[partes[0]].joinpath(*partes[1:]))

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    # ---- rutas
    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path in ("/", ""):
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Location", "/web/")
            self.end_headers()
            return
        if not u.path.startswith("/api/"):
            return super().do_GET()
        try:
            if u.path == "/api/estado":
                return self.json({"servidor": True, "claude": bool(shutil.which("claude"))})
            if u.path == "/api/asignaturas":
                slugs = sorted({p.name for d in (bp.MATERIALES, bp.PREGUNTAS) if d.exists() for p in d.iterdir() if p.is_dir()})
                return self.json([bp.ficha_asignatura(s) for s in slugs])
            if u.path == "/api/ficheros":
                return self.json(self.capturar(bp.cmd_info, slug=q["asig"]))
            if u.path == "/api/moodle/cursos":
                return self.json(moodle_cursos())
            if u.path == "/api/moodle/ficheros":
                return self.json(moodle_ficheros(int(q["curso"])))
            if u.path == "/api/trabajos":
                return self.json([t.resumen() for t in sorted(trabajos.values(), key=lambda t: -t.inicio)])
            if m := re.fullmatch(r"/api/trabajos/(\w+)/eventos", u.path):
                return self.sse(trabajos[m.group(1)], int(q.get("desde", 0)))
            return self.error_json("no encontrado", 404)
        except KeyError as e:
            return self.error_json(f"falta o no existe: {e}", 404)
        except Exception as e:  # noqa: BLE001
            return self.error_json(e, 500)

    def do_POST(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if not self.mismo_origen():
            return self.error_json("origen no permitido", 403)
        try:
            if u.path == "/api/asignatura":
                b = self.cuerpo_json()
                slug = bp.slug(b.get("slug") or b["nombre"])
                ns = argparse.Namespace(slug=slug, nombre=b.get("nombre"), moodle_id=b.get("moodle_id"))
                return self.json(self.capturar(bp.cmd_asignatura, ns=ns))
            if u.path == "/api/subir":
                n = int(self.headers.get("Content-Length") or 0)
                if n > MAX_SUBIDA:
                    return self.error_json("fichero demasiado grande", 413)
                nombre = nombre_seguro(q["nombre"])
                if Path(nombre).suffix.lower() not in bp.EXT_SOPORTADAS:
                    return self.error_json(f"tipo no soportado: {nombre}")
                destino = bp.MATERIALES / bp.slug(q["asig"]) / nombre
                destino.parent.mkdir(parents=True, exist_ok=True)
                with destino.open("wb") as f:
                    restante = n
                    while restante:
                        trozo = self.rfile.read(min(restante, 1 << 20))
                        if not trozo:
                            break
                        f.write(trozo)
                        restante -= len(trozo)
                return self.json({"ok": True, "fichero": nombre})
            if u.path == "/api/borrar-material":
                b = self.cuerpo_json()
                ruta = bp.MATERIALES / bp.slug(b["asig"]) / nombre_seguro(b["fichero"])
                if ruta.is_file():
                    ruta.unlink()
                return self.json({"ok": True})
            if u.path == "/api/moodle/descargar":
                b = self.cuerpo_json()
                asig = bp.slug(b["asig"])
                hechos, errores = [], []
                for f in b["ficheros"]:
                    try:
                        hechos.append(moodle_descargar(f["url"], asig, f["nombre"]))
                    except Exception as e:  # noqa: BLE001
                        errores.append({"fichero": f.get("nombre"), "error": str(e)})
                return self.json({"descargados": hechos, "errores": errores})
            if u.path == "/api/reparto":
                b = self.cuerpo_json()
                ns = argparse.Namespace(slug=bp.slug(b["asig"]), total=int(b["total"]), ficheros=b.get("ficheros"))
                return self.json(self.capturar(bp.cmd_reparto, ns=ns))
            if u.path == "/api/generar":
                b = self.cuerpo_json()
                reparto = {k: int(v) for k, v in b["reparto"].items() if int(v) > 0}
                if not reparto:
                    return self.error_json("no hay preguntas que generar")
                mezcla = [int(x) for x in b.get("mezcla", [30, 50, 20])]
                spec = {"asignatura": bp.slug(b["asig"]), "reparto": reparto, "mezcla": mezcla}
                if b.get("modelo"):
                    spec["modelo"] = b["modelo"]
                return self.json(lanzar_generacion(spec).resumen())
            if m := re.fullmatch(r"/api/trabajos/(\w+)/cancelar", u.path):
                t = trabajos[m.group(1)]
                if t.proc and t.proc.poll() is None:
                    t.estado = "cancelado"
                    t.proc.terminate()
                return self.json(t.resumen())
            return self.error_json("no encontrado", 404)
        except KeyError as e:
            return self.error_json(f"falta o no existe: {e}", 404)
        except (ValueError, RuntimeError) as e:
            return self.error_json(e, 400)
        except Exception as e:  # noqa: BLE001
            return self.error_json(e, 500)

    def capturar(self, funcion, ns=None, **kw):
        """Ejecuta un subcomando de scripts/preguntas.py y devuelve su JSON."""
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            try:
                funcion(ns or argparse.Namespace(**kw))
            except SystemExit as e:
                if e.code not in (0, None, 1):
                    raise RuntimeError(str(e.code))
        return json.loads(buf.getvalue())

    def sse(self, t: Trabajo, desde: int):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        i = desde
        try:
            while True:
                with t.cond:
                    while i >= len(t.eventos) and t.estado == "en-curso":
                        if not t.cond.wait(timeout=15):
                            break
                    nuevos = t.eventos[i:]
                for ev in nuevos:
                    self.wfile.write(f"data: {json.dumps(ev, ensure_ascii=False)}\n\n".encode())
                    i += 1
                if not nuevos:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                if t.estado != "en-curso" and i >= len(t.eventos):
                    return
        except (BrokenPipeError, ConnectionResetError):
            return


def main() -> None:
    ap = argparse.ArgumentParser(description="Servidor local de TestGen")
    ap.add_argument("--puerto", type=int, default=8000)
    ap.add_argument("--abrir", action="store_true", help="abrir el navegador")
    a = ap.parse_args()
    bp.PREGUNTAS.mkdir(exist_ok=True)
    if not (bp.PREGUNTAS / "index.json").exists():
        bp.construir_indice()
    srv = ThreadingHTTPServer(("127.0.0.1", a.puerto), Manejador)
    srv.daemon_threads = True
    url = f"http://127.0.0.1:{a.puerto}/web/"
    print(f"TestGen en {url}  (Ctrl+C para parar)")
    if a.abrir:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        for t in trabajos.values():
            if t.proc and t.proc.poll() is None:
                t.proc.terminate()


if __name__ == "__main__":
    main()
