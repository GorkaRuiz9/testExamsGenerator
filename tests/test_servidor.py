"""Tests de server.py (sin Moodle real ni Claude). Ejecutar: python3 -m unittest discover tests"""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

TMP = tempfile.TemporaryDirectory()
os.environ["TESTGEN_RAIZ"] = TMP.name
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

CONTENIDO = """Contents of course 1. Download any "file:" URL with get_file.

## Section 1: UNIDAD 1
- [cmid 1, resource 2] resource: Unidad 1 — https://moodle/mod/resource/view.php?id=1
  · file: Unidad 1 con espacios.pdf (572.6 KB, application/pdf) https://moodle/pluginfile.php/1/Unidad%201.pdf
- [cmid 3, url 4] url: Slides — https://moodle/mod/url/view.php?id=3
  · link: https://docs.google.com/presentation/d/abc/edit
## Section 2: Otra
  · file: datos.zip (12.4 KB, application/zip) https://moodle/pluginfile.php/2/datos.zip
"""


class TestServidor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Manejador)
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def pedir(self, ruta, cuerpo=None, cabeceras=None):
        datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
        req = urllib.request.Request(self.base + ruta, data=datos, headers={"Content-Type": "application/json", **(cabeceras or {})})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_parseo_moodle(self):
        orig = server.moodle.herramienta
        server.moodle.herramienta = lambda nombre, args=None: CONTENIDO
        try:
            r = server.moodle_ficheros(1)
        finally:
            server.moodle.herramienta = orig
        self.assertEqual([f["nombre"] for f in r["ficheros"]], ["Unidad 1 con espacios.pdf", "datos.zip"])
        self.assertEqual([f["soportado"] for f in r["ficheros"]], [True, False])
        self.assertEqual(r["ficheros"][0]["seccion"], "Section 1: UNIDAD 1")
        self.assertEqual(len(r["enlaces"]), 1)

    def test_estaticos_y_traversal(self):
        self.assertEqual(self.pedir("/web/")[0], 200)
        self.assertEqual(self.pedir("/web/../server.py")[0], 404)
        self.assertEqual(self.pedir("/scripts/preguntas.py")[0], 404)

    def test_csrf(self):
        codigo, _ = self.pedir("/api/asignatura", {"nombre": "X"}, {"Origin": "https://malo.example"})
        self.assertEqual(codigo, 403)

    def test_asignatura_y_subida(self):
        codigo, cuerpo = self.pedir("/api/asignatura", {"nombre": "Visión por Computador"})
        self.assertEqual(codigo, 200)
        self.assertEqual(json.loads(cuerpo)["id"], "vision-por-computador")
        req = urllib.request.Request(self.base + "/api/subir?asig=vision-por-computador&nombre=..%2F..%2Fapuntes.txt",
                                     data=b"hola " * 100, method="POST")
        with urllib.request.urlopen(req) as r:
            self.assertEqual(json.loads(r.read())["fichero"], "apuntes.txt")
        self.assertTrue((Path(TMP.name) / "materiales" / "vision-por-computador" / "apuntes.txt").exists())
        codigo, cuerpo = self.pedir("/api/ficheros?asig=vision-por-computador")
        self.assertEqual(json.loads(cuerpo)["ficheros"][0]["estado"], "sin-preguntas")


if __name__ == "__main__":
    unittest.main()
