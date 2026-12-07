#!/usr/bin/env python3
"""Utilidades del banco de preguntas tipo test.

Subcomandos (todos imprimen JSON por stdout salvo que se indique):

  asignatura <slug> [--nombre N] [--moodle-id ID]   crea/actualiza la ficha de una asignatura
  info <slug>                                        inventario de materiales/<slug> y su estado
  convertir <ruta>                                   PPT/PPTX/ODP/DOCX -> PDF (en .cache/pdf), imprime la ruta
  reparto <slug> --total N [--ficheros F ...]        reparte N preguntas en proporción al tamaño
  existentes <slug> <fichero>                        enunciados ya existentes para ese fichero
  anadir <slug> <fichero> <lote.json>                valida un lote y añade las preguntas válidas
  validar [slug]                                     valida todo el banco (o una asignatura)
  indice                                             regenera preguntas/index.json

Solo usa la librería estándar de Python.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
import zipfile
from datetime import datetime, timezone
from pathlib import Path

RAIZ = Path(os.environ.get("TESTGEN_RAIZ") or Path(__file__).resolve().parent.parent).resolve()
MATERIALES = RAIZ / "materiales"
PREGUNTAS = RAIZ / "preguntas"
CACHE = RAIZ / ".cache"

DIFICULTADES = ("facil", "media", "dificil")
N_DISTRACTORES = 4
EXT_SOPORTADAS = {".pdf", ".ppt", ".pptx", ".odp", ".doc", ".docx", ".odt", ".html", ".htm", ".txt", ".md", ".ipynb"}
EXT_CONVERTIR = {".ppt", ".pptx", ".odp", ".doc", ".docx", ".odt"}

# Opciones prohibidas: las opciones se recortan al azar, así que no pueden referirse a otras.
PROHIBIDAS = [
    r"todas las anteriores", r"ninguna de las anteriores", r"todas son correctas", r"ninguna es correcta",
    r"ambas son correctas", r"^\s*[a-e]\)? y [a-e]\)?\s*(son correctas)?\.?\s*$", r"las dos anteriores",
    r"all of the above", r"none of the above", r"both of the above", r"^\s*[a-e]\)? and [a-e]\)?\s*(are correct)?\.?\s*$",
]


# ---------------------------------------------------------------- utilidades

def salida(obj) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def slug(texto: str) -> str:
    t = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode()
    t = re.sub(r"[^a-zA-Z0-9]+", "-", t).strip("-").lower()
    return t or "x"


def normalizar(texto: str) -> str:
    t = unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode().lower()
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def sha256(ruta: Path) -> str:
    h = hashlib.sha256()
    with ruta.open("rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def id_pregunta(asig: str, enunciado: str) -> str:
    return hashlib.sha1(f"{asig}|{normalizar(enunciado)}".encode()).hexdigest()[:12]


def leer_json(ruta: Path, defecto=None):
    if not ruta.exists():
        return defecto
    return json.loads(ruta.read_text(encoding="utf-8"))


def escribir_json(ruta: Path, obj) -> None:
    ruta.parent.mkdir(parents=True, exist_ok=True)
    tmp = ruta.with_suffix(ruta.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(ruta)


def ruta_banco(asig: str, fichero: str) -> Path:
    return PREGUNTAS / asig / f"{slug(fichero)}.json"


def ficha_asignatura(asig: str) -> dict:
    return leer_json(PREGUNTAS / asig / "asignatura.json", {"id": asig, "nombre": asig})


def bancos(asig: str) -> list[Path]:
    d = PREGUNTAS / asig
    return sorted(p for p in d.glob("*.json") if p.name != "asignatura.json") if d.exists() else []


def tamano(ruta: Path) -> int:
    """Tamaño aproximado en 'páginas' (diapositivas, páginas o equivalente por texto)."""
    ext = ruta.suffix.lower()
    try:
        if ext == ".pdf":
            r = subprocess.run(["pdfinfo", str(ruta)], capture_output=True, text=True, timeout=30)
            m = re.search(r"^Pages:\s+(\d+)", r.stdout, re.M)
            if m:
                return int(m.group(1))
        elif ext in (".pptx", ".odp"):
            with zipfile.ZipFile(ruta) as z:
                patron = r"ppt/slides/slide\d+\.xml$" if ext == ".pptx" else None
                if patron:
                    return max(1, sum(1 for n in z.namelist() if re.match(patron, n)))
                contenido = z.read("content.xml").decode("utf-8", "ignore")
                return max(1, contenido.count("<draw:page "))
        elif ext == ".docx":
            with zipfile.ZipFile(ruta) as z:
                texto = re.sub(r"<[^>]+>", " ", z.read("word/document.xml").decode("utf-8", "ignore"))
                return max(1, len(texto.split()) // 400)
        elif ext == ".ipynb":
            celdas = json.loads(ruta.read_text(encoding="utf-8")).get("cells", [])
            texto = " ".join("".join(c.get("source", [])) for c in celdas)
            return max(1, len(texto) // 3000)
        elif ext in (".html", ".htm", ".txt", ".md"):
            texto = ruta.read_text(encoding="utf-8", errors="ignore")
            if ext in (".html", ".htm"):
                texto = re.sub(r"(?is)<(script|style).*?</\1>", " ", texto)
                texto = re.sub(r"<[^>]+>", " ", texto)
            return max(1, len(" ".join(texto.split())) // 3000)
    except Exception:
        pass
    return max(1, ruta.stat().st_size // 100_000)


# ---------------------------------------------------------------- validación

def validar_pregunta(p: dict, fichero: str) -> tuple[list[str], list[str]]:
    errores, avisos = [], []
    for campo in ("enunciado", "correcta", "explicacion"):
        if not isinstance(p.get(campo), str) or not p[campo].strip():
            errores.append(f"falta '{campo}' o está vacío")
    d = p.get("distractores")
    if not isinstance(d, list) or len(d) != N_DISTRACTORES or not all(isinstance(x, str) and x.strip() for x in d):
        errores.append(f"'distractores' debe ser una lista de {N_DISTRACTORES} textos no vacíos")
        d = []
    if p.get("dificultad") not in DIFICULTADES:
        errores.append(f"'dificultad' debe ser una de {DIFICULTADES}")
    f = p.get("fuente")
    if not isinstance(f, dict):
        errores.append("falta 'fuente'")
    else:
        if f.get("fichero") != fichero:
            errores.append(f"fuente.fichero debe ser '{fichero}'")
        pag = f.get("pagina")
        if pag is not None and (not isinstance(pag, int) or pag < 1):
            errores.append("fuente.pagina debe ser un entero >= 1 o null")
    if errores:
        return errores, avisos

    opciones = [p["correcta"], *d]
    norm = [normalizar(o) for o in opciones]
    if len(set(norm)) != len(norm):
        errores.append("hay opciones repetidas (o un distractor igual a la correcta)")
    for o in opciones:
        for patron in PROHIBIDAS:
            if re.search(patron, o.lower()):
                errores.append(f"opción prohibida (se refiere a otras opciones): «{o}»")
                break
    media = sum(len(x) for x in d) / len(d)
    if media and len(p["correcta"]) > 1.8 * media and len(p["correcta"]) - media > 25:
        avisos.append("la correcta es mucho más larga que los distractores (se delata)")
    return errores, avisos


def limpiar(p: dict, asig: str) -> dict:
    return {
        "id": id_pregunta(asig, p["enunciado"]),
        "enunciado": p["enunciado"].strip(),
        "correcta": p["correcta"].strip(),
        "distractores": [x.strip() for x in p["distractores"]],
        "dificultad": p["dificultad"],
        "explicacion": p["explicacion"].strip(),
        "fuente": {"fichero": p["fuente"]["fichero"], "pagina": p["fuente"].get("pagina")},
    }


# ---------------------------------------------------------------- comandos

def cmd_asignatura(a) -> None:
    ficha = ficha_asignatura(a.slug)
    if a.nombre:
        ficha["nombre"] = a.nombre
    if a.moodle_id is not None:
        ficha["moodle_id"] = a.moodle_id
    ficha["id"] = a.slug
    escribir_json(PREGUNTAS / a.slug / "asignatura.json", ficha)
    (MATERIALES / a.slug).mkdir(parents=True, exist_ok=True)
    salida(ficha)


def cmd_info(a) -> None:
    d = MATERIALES / a.slug
    ficheros = []
    for ruta in sorted(d.rglob("*")) if d.exists() else []:
        if not ruta.is_file() or ruta.suffix.lower() not in EXT_SOPORTADAS:
            continue
        nombre = str(ruta.relative_to(d))
        banco = leer_json(ruta_banco(a.slug, nombre))
        h = sha256(ruta)
        if banco is None:
            estado = "sin-preguntas"
        elif banco.get("hash") != h:
            estado = "modificado"
        else:
            estado = "ok"
        ficheros.append({
            "fichero": nombre,
            "ruta": str(ruta.relative_to(RAIZ)),
            "tipo": ruta.suffix.lower().lstrip("."),
            "paginas": tamano(ruta),
            "estado": estado,
            "preguntas": len(banco["preguntas"]) if banco else 0,
            "necesita_conversion": ruta.suffix.lower() in EXT_CONVERTIR,
        })
    salida({"asignatura": ficha_asignatura(a.slug), "ficheros": ficheros})


def cmd_convertir(a) -> None:
    ruta = Path(a.ruta).resolve()
    if ruta.suffix.lower() not in EXT_CONVERTIR:
        print(str(ruta))
        return
    base = ruta.parent.relative_to(MATERIALES) if ruta.is_relative_to(MATERIALES) else Path(slug(str(ruta.parent)))
    destino_dir = CACHE / "pdf" / base
    destino = destino_dir / (ruta.stem + ".pdf")
    if destino.exists() and destino.stat().st_mtime >= ruta.stat().st_mtime:
        print(str(destino))
        return
    destino_dir.mkdir(parents=True, exist_ok=True)
    oficina = shutil.which("libreoffice") or shutil.which("soffice")
    if not oficina:
        sys.exit("No se encontró LibreOffice para convertir a PDF")
    r = subprocess.run([oficina, "--headless", "--convert-to", "pdf", "--outdir", str(destino_dir), str(ruta)],
                       capture_output=True, text=True, timeout=300)
    if not destino.exists():
        sys.exit(f"Falló la conversión: {r.stderr or r.stdout}")
    print(str(destino))


def cmd_reparto(a) -> None:
    d = MATERIALES / a.slug
    nombres = a.ficheros or [str(p.relative_to(d)) for p in sorted(d.rglob("*"))
                             if p.is_file() and p.suffix.lower() in EXT_SOPORTADAS]
    pesos = {n: tamano(d / n) for n in nombres}
    total_pesos = sum(pesos.values()) or 1
    exactos = {n: a.total * w / total_pesos for n, w in pesos.items()}
    reparto = {n: int(x) for n, x in exactos.items()}
    resto = a.total - sum(reparto.values())
    for n in sorted(exactos, key=lambda n: exactos[n] - reparto[n], reverse=True)[:resto]:
        reparto[n] += 1
    salida([{"fichero": n, "paginas": pesos[n], "preguntas": reparto[n]} for n in nombres])


def cmd_existentes(a) -> None:
    banco = leer_json(ruta_banco(a.slug, a.fichero), {"preguntas": []})
    salida({
        "fichero": a.fichero,
        "total": len(banco["preguntas"]),
        "por_dificultad": {d: sum(p["dificultad"] == d for p in banco["preguntas"]) for d in DIFICULTADES},
        "enunciados": [p["enunciado"] for p in banco["preguntas"]],
    })


def cmd_anadir(a) -> None:
    ruta_material = MATERIALES / a.slug / a.fichero
    if not ruta_material.exists():
        sys.exit(f"No existe {ruta_material.relative_to(RAIZ)}")
    lote = leer_json(Path(a.lote))
    if isinstance(lote, dict):
        lote = lote.get("preguntas", [])
    if not isinstance(lote, list):
        sys.exit("El lote debe ser una lista de preguntas (o {\"preguntas\": [...]})")

    ruta = ruta_banco(a.slug, a.fichero)
    banco = leer_json(ruta) or {"asignatura": a.slug, "fichero": a.fichero, "preguntas": []}
    vistos = {normalizar(p["enunciado"]) for b in bancos(a.slug) for p in leer_json(b)["preguntas"]}

    anadidas, rechazadas, avisos = 0, [], []
    for i, p in enumerate(lote):
        if not isinstance(p, dict):
            rechazadas.append({"indice": i, "errores": ["no es un objeto"]})
            continue
        errores, av = validar_pregunta(p, a.fichero)
        if not errores and normalizar(p["enunciado"]) in vistos:
            errores.append("enunciado duplicado (ya existe en la asignatura)")
        if errores:
            rechazadas.append({"indice": i, "enunciado": p.get("enunciado"), "errores": errores})
            continue
        if av:
            avisos.append({"indice": i, "enunciado": p["enunciado"], "avisos": av})
        banco["preguntas"].append(limpiar(p, a.slug))
        vistos.add(normalizar(p["enunciado"]))
        anadidas += 1

    banco["hash"] = sha256(ruta_material)
    banco["actualizado"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if anadidas or not ruta.exists():
        escribir_json(ruta, banco)
        construir_indice()
    salida({"anadidas": anadidas, "total_fichero": len(banco["preguntas"]),
            "rechazadas": rechazadas, "avisos": avisos})
    if rechazadas:
        sys.exit(1)


def validar_todo(asigs: list[str]) -> dict:
    errores, avisos = [], []
    total = 0
    for asig in asigs:
        enunciados: dict[str, str] = {}
        ids: set[str] = set()
        for b in bancos(asig):
            banco = leer_json(b)
            fichero = banco.get("fichero", "")
            if not (MATERIALES / asig / fichero).exists():
                avisos.append(f"{b.relative_to(RAIZ)}: el material '{fichero}' no está en materiales/ (normal en otra máquina)")
            for p in banco.get("preguntas", []):
                total += 1
                donde = f"{b.relative_to(RAIZ)} [{p.get('id', '?')}]"
                e, av = validar_pregunta(p, fichero)
                errores += [f"{donde}: {x}" for x in e]
                avisos += [f"{donde}: {x}" for x in av]
                if e:
                    continue
                if p.get("id") != id_pregunta(asig, p["enunciado"]):
                    errores.append(f"{donde}: id no coincide con el hash del enunciado")
                if p["id"] in ids:
                    errores.append(f"{donde}: id repetido")
                ids.add(p["id"])
                n = normalizar(p["enunciado"])
                if n in enunciados:
                    errores.append(f"{donde}: enunciado duplicado (también en {enunciados[n]})")
                enunciados[n] = donde
    return {"preguntas": total, "errores": errores, "avisos": avisos}


def cmd_validar(a) -> None:
    asigs = [a.slug] if a.slug else sorted(p.name for p in PREGUNTAS.iterdir() if p.is_dir()) if PREGUNTAS.exists() else []
    r = validar_todo(asigs)
    salida(r)
    if r["errores"]:
        sys.exit(1)


def construir_indice() -> dict:
    asignaturas = []
    for d in sorted(p for p in PREGUNTAS.iterdir() if p.is_dir()) if PREGUNTAS.exists() else []:
        ficheros = []
        for b in bancos(d.name):
            banco = leer_json(b)
            ps = banco.get("preguntas", [])
            ficheros.append({
                "fichero": banco["fichero"],
                "archivo": str(b.relative_to(PREGUNTAS)),
                "total": len(ps),
                "por_dificultad": {x: sum(p["dificultad"] == x for p in ps) for x in DIFICULTADES},
            })
        ficha = ficha_asignatura(d.name)
        asignaturas.append({"id": d.name, "nombre": ficha.get("nombre", d.name),
                            "total": sum(f["total"] for f in ficheros), "ficheros": ficheros})
    indice = {"generado": datetime.now(timezone.utc).isoformat(timespec="seconds"), "asignaturas": asignaturas}
    escribir_json(PREGUNTAS / "index.json", indice)
    return indice


def cmd_indice(_a) -> None:
    i = construir_indice()
    salida({"asignaturas": [(x["id"], x["total"]) for x in i["asignaturas"]]})


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("asignatura"); s.add_argument("slug"); s.add_argument("--nombre"); s.add_argument("--moodle-id", type=int)
    s.set_defaults(f=cmd_asignatura)
    s = sub.add_parser("info"); s.add_argument("slug"); s.set_defaults(f=cmd_info)
    s = sub.add_parser("convertir"); s.add_argument("ruta"); s.set_defaults(f=cmd_convertir)
    s = sub.add_parser("reparto"); s.add_argument("slug"); s.add_argument("--total", type=int, required=True)
    s.add_argument("--ficheros", nargs="*"); s.set_defaults(f=cmd_reparto)
    s = sub.add_parser("existentes"); s.add_argument("slug"); s.add_argument("fichero"); s.set_defaults(f=cmd_existentes)
    s = sub.add_parser("anadir"); s.add_argument("slug"); s.add_argument("fichero"); s.add_argument("lote")
    s.set_defaults(f=cmd_anadir)
    s = sub.add_parser("validar"); s.add_argument("slug", nargs="?"); s.set_defaults(f=cmd_validar)
    s = sub.add_parser("indice"); s.set_defaults(f=cmd_indice)

    a = ap.parse_args(argv)
    a.f(a)


if __name__ == "__main__":
    main()
