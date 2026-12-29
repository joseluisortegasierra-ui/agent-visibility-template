import importlib.util, io, os, tempfile, unittest
from contextlib import redirect_stdout
spec = importlib.util.spec_from_file_location("kit", os.path.join(os.path.dirname(os.path.abspath(__file__)), "kit.py"))
kit = importlib.util.module_from_spec(spec); spec.loader.exec_module(kit)

class T(unittest.TestCase):
    def test_ids(self):
        self.assertTrue(kit.dni_ok("12345678Z")); self.assertFalse(kit.dni_ok("12345678A"))
        self.assertTrue(kit.iban_ok("ES91 2100 0418 4502 0005 1332")); self.assertFalse(kit.iban_ok("ES92 2100 0418 4502 0005 1332"))

    def test_grants(self):
        self.assertTrue(kit.grant_open({"fechaFinSolicitud": "2027-01-01"}, "2026-12-29"))
        self.assertFalse(kit.grant_open({"fechaFinSolicitud": "2026-12-28"}, "2026-12-29"))
        self.assertIsNone(kit.grant_open({"abierto": False}, "2026-12-29"))
        self.assertTrue(kit.for_person({"tiposBeneficiarios": [{"descripcion": "PERSONAS FÍSICAS QUE NO DESARROLLAN ACTIVIDAD ECONÓMICA"}]}))
        self.assertFalse(kit.for_person({"tiposBeneficiarios": [{"descripcion": "PERSONAS JURÍDICAS QUE NO DESARROLLAN ACTIVIDAD ECONÓMICA"}]}))

    def run_review(self, text, *words):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "a.txt"); open(p, "w").write(text)
            out = io.StringIO()
            with redirect_stdout(out), self.assertRaises(SystemExit) as e:
                kit.revisar(p, *words)
            return e.exception.code, out.getvalue()

    def test_review(self):
        self.assertEqual(self.run_review("Texto limpio.")[0], 0)
        code, out = self.run_review("Un diagnóstico y 12345678Z", "diagnostico")
        self.assertEqual(code, 1); self.assertNotIn("12345678Z", out); self.assertNotIn("diagnostico", out)

    def test_index_ignores_accents(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, "a.txt"), "w").write("Reclamación previa")
            db = os.path.join(d, "i.db"); out = io.StringIO()
            with redirect_stdout(out):
                kit.indexar(db, d); kit.indexar(db, d); kit.buscar(db, "reclamacion")
            self.assertEqual(out.getvalue().count("pág."), 1)

    def test_changes(self):
        c = list(kit.changes("plazo de diez días hábiles", "plazo de veinte días hábiles"))
        self.assertEqual([x[1:] for x in c], [("diez", "veinte")]); self.assertEqual(list(kit.changes("a b", "a  b")), [])

    def test_reads_mail(self):
        from email.message import EmailMessage
        m = EmailMessage(); m["Subject"] = "Citación"; m.set_content("Día 7"); m.add_attachment(b"x", maintype="application", subtype="pdf", filename="cita.pdf")
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "a.eml"); open(p, "wb").write(bytes(m)); t = kit.document(p)
        for w in ("Citación", "Día 7", "ADJUNTOS: cita.pdf"): self.assertIn(w, t)

    def test_review_refuses_unknown_binary(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "a.doc"); open(p, "wb").write(b"\xd0\xcf\0\0")
            with self.assertRaises(SystemExit) as e: kit.revisar(p)
            self.assertNotEqual(e.exception.code, 0)

    def test_a2a(self):
        self.assertIn("hola", kit.a2a_text({"parts": [{"kind": "text", "text": "hola"}]}))
        self.assertIn("COMPLETED", kit.a2a_text({"id": "1", "status": {"state": "TASK_STATE_COMPLETED"}, "artifacts": [{"parts": [{"text": "x"}]}]}))
        old = kit.card_of, kit.a2a_call
        sent = []
        kit.card_of = lambda u: ({}, ("https://x", "JSONRPC", "1.0", None)); kit.a2a_call = lambda *a: sent.append(a) or {"parts": []}
        try:
            with self.assertRaises(SystemExit): kit.a2a("enviar", "https://x", "Soy 12345678Z")
            self.assertEqual(sent, [])
            with redirect_stdout(io.StringIO()): kit.a2a("enviar", "https://x", "Hola")
            self.assertEqual(len(sent), 1)
        finally: kit.card_of, kit.a2a_call = old

if __name__ == "__main__":
    unittest.main()
