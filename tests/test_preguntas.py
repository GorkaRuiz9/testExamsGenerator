"""Tests de scripts/preguntas.py. Ejecutar: python3 -m unittest discover tests"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "preguntas.py"


def pregunta(enunciado, fichero="tema1.html", **extra):
    p = {
        "enunciado": enunciado,
        "correcta": "Respuesta correcta",
        "distractores": ["Distractor uno", "Distractor dos", "Distractor tres", "Distractor cuatro"],
        "dificultad": "media",
        "explicacion": "Porque sí.",
        "fuente": {"fichero": fichero, "pagina": None},
    }
    p.update(extra)
    return p


class TestPreguntas(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.raiz = Path(self.tmp.name)
        mat = self.raiz / "materiales" / "demo"
        mat.mkdir(parents=True)
        (mat / "tema1.html").write_text("<html><body>" + "texto " * 2000 + "</body></html>")
        (mat / "tema2.txt").write_text("hola " * 6000)

    def tearDown(self):
        self.tmp.cleanup()

    def run_cmd(self, *args, ok=True):
        r = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True,
                           env={**os.environ, "TESTGEN_RAIZ": str(self.raiz)})
        if ok:
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        return r

    def lote(self, preguntas):
        f = self.raiz / "lote.json"
        f.write_text(json.dumps(preguntas))
        return str(f)

    def test_info_y_reparto(self):
        self.run_cmd("asignatura", "demo", "--nombre", "Demo")
        info = json.loads(self.run_cmd("info", "demo").stdout)
        self.assertEqual(info["asignatura"]["nombre"], "Demo")
        self.assertEqual({f["estado"] for f in info["ficheros"]}, {"sin-preguntas"})
        rep = json.loads(self.run_cmd("reparto", "demo", "--total", "301").stdout)
        self.assertEqual(sum(x["preguntas"] for x in rep), 301)

    def test_anadir_valida_y_deduplica(self):
        malas = [
            pregunta("Válida 1"),
            pregunta("Válida 2"),
            pregunta("Con 3 distractores", distractores=["a", "b", "c"]),
            pregunta("Prohibida", distractores=["Todas las anteriores", "x", "y", "z"]),
            pregunta("Repetida", distractores=["Respuesta correcta", "x", "y", "z"]),
            pregunta("Mal fichero", fichero="otro.pdf"),
            pregunta("Dificultad", dificultad="extrema"),
            pregunta("válida   1!"),  # duplicado normalizado
        ]
        r = self.run_cmd("anadir", "demo", "tema1.html", self.lote(malas), ok=False)
        self.assertEqual(r.returncode, 1)
        out = json.loads(r.stdout)
        self.assertEqual(out["anadidas"], 2)
        self.assertEqual(len(out["rechazadas"]), 6)

        # segunda tanda: el duplicado se detecta contra lo ya guardado
        r = self.run_cmd("anadir", "demo", "tema1.html", self.lote([pregunta("VALIDA 2"), pregunta("Nueva")]), ok=False)
        self.assertEqual(json.loads(r.stdout)["anadidas"], 1)

        idx = json.loads((self.raiz / "preguntas" / "index.json").read_text())
        self.assertEqual(idx["asignaturas"][0]["total"], 3)
        self.assertEqual(json.loads(self.run_cmd("validar").stdout)["errores"], [])
        info = json.loads(self.run_cmd("info", "demo").stdout)
        estados = {f["fichero"]: f["estado"] for f in info["ficheros"]}
        self.assertEqual(estados, {"tema1.html": "ok", "tema2.txt": "sin-preguntas"})

    def test_modificado_y_existentes(self):
        self.run_cmd("anadir", "demo", "tema1.html", self.lote([pregunta("Una")]))
        (self.raiz / "materiales" / "demo" / "tema1.html").write_text("cambiado")
        info = json.loads(self.run_cmd("info", "demo").stdout)
        self.assertIn("modificado", {f["estado"] for f in info["ficheros"]})
        ex = json.loads(self.run_cmd("existentes", "demo", "tema1.html").stdout)
        self.assertEqual(ex["enunciados"], ["Una"])

    def test_validar_detecta_edicion_manual(self):
        self.run_cmd("anadir", "demo", "tema1.html", self.lote([pregunta("Una")]))
        banco = self.raiz / "preguntas" / "demo" / "tema1-html.json"
        datos = json.loads(banco.read_text())
        datos["preguntas"][0]["enunciado"] = "Otra"
        banco.write_text(json.dumps(datos))
        r = self.run_cmd("validar", ok=False)
        self.assertEqual(r.returncode, 1)
        self.assertIn("id no coincide", r.stdout)

    def test_aviso_correcta_larga(self):
        p = pregunta("Larga", correcta="Una respuesta correcta muchísimo más larga y detallada que los distractores")
        out = json.loads(self.run_cmd("anadir", "demo", "tema1.html", self.lote([p])).stdout)
        self.assertEqual(len(out["avisos"]), 1)


if __name__ == "__main__":
    unittest.main()
