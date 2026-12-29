#!/usr/bin/env python3
"""JLOSIC kit: local document tools and official-source search for agents.

  kit ocr FILE.pdf [OUT.pdf]        searchable copy (spa+cat+eng); original untouched
  kit texto FILE.pdf                text per page, flags pages with no text layer
  kit firma FILE.pdf                signatures: integrity, signer, chain (asks the issuer's
                                    servers for certificates and revocation, not the document)
  kit boe "words" [n]               search consolidated law (BOE open data)
  kit articulo BOE-A-2015-10565 53  exact text of one article, version in force
  kit ayudas "words" [region] [n]   grants a private person can apply for, not closed yet (BDNS);
                                    region 55 Alicante (default, adds Valencia region and Spain)
  kit web URL [--enlaces] [--foto out.png] [--pasos steps.json]
                                    open a page in real Chromium, run its JavaScript, read it
  kit onion "words" [n]             search the Ahmia index of .onion sites
  kit gitlab "words" [n]            search public GitLab projects
  kit revisar FILE [WORD ...]       personal data and forbidden words before sending
  kit indexar DB DIR                full-text index of pdf/txt/md/json/csv/html
  kit buscar DB "words" [n]         search that index

Documents never leave the machine. Network use: boe, articulo, ayudas, web, onion, gitlab send the
words searched; firma contacts the certificate issuer.
"""
import html, json, os, re, shutil, sqlite3, subprocess, sys, unicodedata
import urllib.error, urllib.parse, urllib.request

UA = {"User-Agent": "jlosic-kit/1.0"}
BOE = "https://www.boe.es/datosabiertos/api/legislacion-consolidada"


def get(url, accept="*/*"):
    req = urllib.request.Request(url, headers={**UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=40) as r:
        return r.read().decode("utf-8", "replace")


def plain(s):
    return "".join(c for c in unicodedata.normalize("NFD", s.lower()) if not unicodedata.combining(c))


def scanned(path):
    """Pages that are mostly an image and carry little text (a seal or footer does not count as text)."""
    import pymupdf
    bad = []
    with pymupdf.open(path) as d:
        for i, p in enumerate(d, 1):
            n = len(p.get_text().strip())
            area = sum(abs(pymupdf.Rect(x["bbox"]) & p.rect) for x in p.get_image_info())
            if n < 40 or (n < 700 and area > 0.4 * abs(p.rect)):
                bad.append(i)
    return bad


def pages(path):
    import pymupdf
    with pymupdf.open(path) as d:
        return [p.get_text() for p in d]


def ocr(src, out=None):
    out = out or os.path.splitext(src)[0] + ".ocr.pdf"
    if os.path.realpath(src) == os.path.realpath(out):
        sys.exit("El original no se sobrescribe: indica otro nombre.")
    exe = os.path.join(os.path.dirname(sys.executable), "ocrmypdf")
    subprocess.run([exe, "-l", "spa+cat+eng", "--rotate-pages", "--deskew", "--mode", "force",
                    "--invalidate-digital-signatures", "--output-type", "pdf", "-q", src, out], check=True)
    print(out)


def texto(src):
    for i, t in enumerate(pages(src), 1):
        print(f"\n--- página {i} ---\n{t.strip()}")
    bad = scanned(src)
    if bad:
        print(f"\nPÁGINAS ESCANEADAS O SIN TEXTO: {bad}. Usa 'kit ocr'.")


def firma(src):
    import logging, warnings
    warnings.filterwarnings("ignore")
    logging.disable(logging.CRITICAL)
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature
    from pyhanko_certvalidator import ValidationContext
    with open(src, "rb") as f:
        r = PdfFileReader(f, strict=False)
        sigs = r.embedded_regular_signatures
        for s in r.embedded_timestamp_signatures:
            print("sello de tiempo del documento:", s.field_name, "(no es una firma de autor)")
        if not sigs:
            print("SIN FIRMA ELECTRÓNICA INCRUSTADA (no prueba que sea falso: puede llevar CSV).")
        for s in sigs:
            vc = ValidationContext(allow_fetching=True, revocation_mode="soft-fail")
            st = validate_pdf_signature(s, signer_validation_context=vc)
            print("firma:", s.field_name)
            print("  firmante:", st.signing_cert.subject.human_friendly)
            print("  emisor:", st.signing_cert.issuer.human_friendly)
            print("  fecha declarada:", st.signer_reported_dt)
            print("  íntegra:", st.intact, "| criptografía válida:", st.valid,
                  "| cadena de confianza:", st.trusted)
            whole = st.coverage.name == "ENTIRE_FILE"
            print("  cobertura:", "todo el archivo" if whole else
                  "la revisión firmada; hay añadidos posteriores (sellos o datos de validación): revisar")
    text = " ".join(pages(src))
    for c in dict.fromkeys(re.findall(r"CSV\s*:?\s*([A-Z0-9][A-Z0-9:\-]{11,})", text)):
        print("CSV para cotejar en la sede:", c)


def boe(q, n=8):
    words = " AND ".join(re.findall(r"\w+", q))
    query = json.dumps({"query": {"query_string": {"query": f"titulo:({words})"}}})
    d = json.loads(get(f"{BOE}?" + urllib.parse.urlencode({"query": query, "limit": n}), "application/json"))
    for x in d.get("data") or []:
        print(x["identificador"], "|", x["titulo"], "| derogada:", x.get("estatus_derogacion", "no consta en la búsqueda"))
    if not d.get("data"):
        print("Sin resultados por título.")


def articulo(ley, num):
    import xml.etree.ElementTree as ET
    idx = json.loads(get(f"{BOE}/id/{ley}/texto/indice", "application/json"))
    want = re.compile(rf"^art(?:[ií]culo|\.)\s*{re.escape(num)}(\.|\s|$)", re.I)
    for g in idx["data"]:
        for b in g["bloque"]:
            b["titulo"] = b["titulo"].replace("\xa0", " ")
    blocks = [b for g in idx["data"] for b in g["bloque"]
              if want.match(b["titulo"]) and (" " in num or not re.match(
                  rf"^art[ií]culo {re.escape(num)} (bis|ter|qu[aá]ter)", b["titulo"], re.I))]
    if not blocks:
        sys.exit("Artículo no encontrado.")
    for b in blocks:
        root = ET.fromstring(get(b["url"], "application/xml"))
        import datetime
        today = datetime.date.today().strftime("%Y%m%d")
        vs = root.findall(".//version")
        cur = [v for v in vs if (v.get("fecha_vigencia") or v.get("fecha_publicacion") or "0") <= today] or vs
        v = max(cur, key=lambda v: v.get("fecha_vigencia") or v.get("fecha_publicacion") or "0")
        print(f"{ley} · {b['titulo']} · publicada {v.get('fecha_publicacion')} · vigente desde {v.get('fecha_vigencia')}")
        for p in v:
            if p.tag != "blockquote":
                print("".join(p.itertext()).strip())


def web(*args):
    here = os.path.dirname(os.path.realpath(__file__))
    sys.exit(subprocess.run(["node", os.path.join(here, "web.cjs"), *args]).returncode)


def grant_open(d, today):
    """True/False when the dates decide it; None when only free text is published."""
    if d.get("fechaFinSolicitud"):
        return d["fechaFinSolicitud"] >= today
    return True if d.get("abierto") else None


def for_person(d):
    return any("PERSONAS F" in b["descripcion"].upper() and "NO DESARROLLAN" in b["descripcion"].upper()
               for b in d.get("tiposBeneficiarios") or [])


def ayudas(q, region="55", n=60):
    import datetime
    from concurrent.futures import ThreadPoolExecutor
    base = "https://www.infosubvenciones.es/bdnstrans/api/convocatorias"
    today = datetime.date.today()
    regions = {"55": "55,54,1"}.get(region, region)
    d = json.loads(get(f"{base}/busqueda?" + urllib.parse.urlencode({
        "vpd": "GE", "page": 0, "pageSize": min(int(n), 100), "descripcion": q, "descripcionTipoBusqueda": 1,
        "regiones": regions, "fechaDesde": (today - datetime.timedelta(days=400)).strftime("%d/%m/%Y"),
        "order": "fechaRecepcion", "direccion": "desc"})))
    nums = [x["numeroConvocatoria"] for x in d.get("content") or []]
    with ThreadPoolExecutor(4) as ex:
        full = list(ex.map(lambda i: json.loads(get(f"{base}?vpd=GE&numConv={i}")), nums))
    shown = 0
    for x in full:
        state = grant_open(x, today.isoformat())
        if not for_person(x) or state is False:
            continue
        shown += 1
        o = x["organo"]
        print(f"- {x['descripcion'].strip()}\n  {o['nivel2']} · {o['nivel3']}\n  plazo: "
              f"{x.get('fechaInicioSolicitud') or x.get('textInicio') or '?'} a "
              f"{x.get('fechaFinSolicitud') or x.get('textFin') or '?'}"
              f"{'' if state else ' (PLAZO EN TEXTO: comprobar)'}\n"
              f"  https://www.infosubvenciones.es/bdnstrans/GE/es/convocatorias/{x['codigoBDNS']}")
    print(f"{shown} de {len(nums)} revisadas (hay {d.get('totalElements', 0)} en 400 días). "
          "Requisitos: leer siempre la convocatoria.")


def onion(q, n=10):
    home = get("https://ahmia.fi/")
    hidden = dict(re.findall(r'<input type="hidden" name="([^"]+)" value="([^"]*)"', home))
    page = get("https://ahmia.fi/search/?" + urllib.parse.urlencode({"q": q, **hidden}))
    items = re.findall(r'<li class="result">(.*?)</li>', page, re.S)
    clean = lambda s: re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()
    for it in items[:n]:
        addr = re.search(r"[a-z2-7]{56}\.onion", it)
        head = re.search(r"<h4>(.*?)</h4>", it, re.S)
        desc = re.search(r"<p>(.*?)</p>", it, re.S)
        print(f"- {clean(head[1]) if head else '?'}\n  {addr[0] if addr else '?'}\n  {clean(desc[1])[:240] if desc else ''}")
    if not items:
        print("Sin resultados, o Ahmia ha cambiado su página.")


def gitlab(q, n=10):
    u = "https://gitlab.com/api/v4/projects?" + urllib.parse.urlencode(
        {"search": q, "order_by": "star_count", "sort": "desc", "per_page": n})
    try:
        found = json.loads(get(u))
    except urllib.error.HTTPError as e:
        if e.code == 429:
            sys.exit("GitLab limita las búsquedas desde aquí; probar más tarde o con el buscador web (site:gitlab.com).")
        raise
    for p in found:
        print(p["star_count"], p["web_url"], p["last_activity_at"][:10], (p["description"] or "")[:120].replace("\n", " "))


def dni_ok(s):
    s = s.upper().replace("-", "").replace(" ", "")
    n = s[:-1].translate(str.maketrans("XYZ", "012"))
    return n.isdigit() and "TRWAGMYFPDXBNJZSQVHLCKE"[int(n) % 23] == s[-1]


def iban_ok(s):
    s = re.sub(r"\s", "", s)
    return int("".join(str(int(c, 36)) for c in s[4:] + s[:4])) % 97 == 1


def read_any(path):
    if path.lower().endswith(".pdf"):
        ps = pages(path)
        return "\n".join(ps), scanned(path)
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read(), []


def revisar(path, *words):
    t, blank = read_any(path)
    env = [w for w in os.environ.get("KIT_VETOS", "").split(",") if w.strip()]
    hits = 0
    found = {
        "DNI/NIE": {m for m in re.findall(r"\b(?:\d{8}|[XYZ]\d{7})[- ]?[A-Z]\b", t) if dni_ok(m)},
        "IBAN": {m for m in re.findall(r"\bES\d{2}(?:\s?\d{4}){5}\b", t) if iban_ok(m)},
        "teléfono": set(re.findall(r"(?<!\d)(?:\+34\s?)?[679]\d{2}[ .]?\d{3}[ .]?\d{3}(?!\d)", t)),
        "correo": set(re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+\w", t)),
    }
    for k, v in found.items():
        if v:
            hits += len(v)
            print(f"{k}: {len(v)} · " + ", ".join(m[:3] + "…" + m[-2:] for m in sorted(v)))
    pt = plain(t)
    for w in [*words, *env]:
        c = len(re.findall(rf"\b{re.escape(plain(w.strip()))}\b", pt))
        if c:
            hits += c
            print(f"PALABRA VETADA ({w.strip()[:1]}…): {c} veces")
    if blank:
        print(f"NO REVISABLE: páginas escaneadas o sin texto {blank}. Pasa OCR antes de enviar.")
    print("RESULTADO:", "NO ENVIAR SIN REVISAR" if hits or blank else "sin coincidencias (no sustituye la lectura)")
    sys.exit(1 if hits or blank else 0)


def indexar(db, folder):
    c = sqlite3.connect(db)
    c.execute("create virtual table if not exists d using fts5(path unindexed, page unindexed, body, tokenize='unicode61 remove_diacritics 2')")
    n = 0
    for root, _, files in os.walk(folder):
        for f in files:
            p = os.path.join(root, f)
            ext = f.lower().rsplit(".", 1)[-1]
            if ext not in ("pdf", "txt", "md", "json", "csv", "html"):
                continue
            c.execute("delete from d where path=?", (p,))
            try:
                ps = pages(p) if ext == "pdf" else [read_any(p)[0]]
            except Exception as e:
                print("omitido:", p, type(e).__name__)
                continue
            c.executemany("insert into d values(?,?,?)", [(p, i, t) for i, t in enumerate(ps, 1) if t.strip()])
            n += 1
    c.commit()
    os.chmod(db, 0o600)
    print(n, "archivos indexados")


def buscar(db, q, n=10):
    c = sqlite3.connect(db)
    m = " ".join(f'"{w}"' for w in re.findall(r"\w+", q))
    for p, pg, s in c.execute("select path,page,snippet(d,2,'[',']','…',24) from d where d match ? order by rank limit ?", (m, int(n))):
        print(f"{p} · pág. {pg}\n  {' '.join(s.split())}")


CMD = {f.__name__: f for f in (ocr, texto, firma, boe, articulo, ayudas, web, onion, gitlab, revisar, indexar, buscar)}
if __name__ == "__main__":
    a = sys.argv[1:]
    if not a or a[0] not in CMD:
        sys.exit(__doc__)
    fn = CMD[a[0]]
    args = a[1:]
    if a[0] in ("boe", "onion", "gitlab") and len(args) > 1:
        args[1] = int(args[1])
    fn(*args)
