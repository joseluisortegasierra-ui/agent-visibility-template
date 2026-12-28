# Comprobador de citas con recibo firmado

Recibe una dirección pública y una cita. Responde si la cita aparece en la
página, la huella SHA-256 de lo recibido, la hora y un recibo Ed25519.

- `POST /` con `{"task":"https://… \"cita\""}` o `{"url":"…","quote":"…"}`
- `POST /paid` hace lo mismo por 21 sats (L402): primero factura, luego trabajo.
  `POST /` es la prueba gratuita, con un límite pequeño compartido.
- `POST /verify` comprueba un recibo; `GET /key` da la clave pública.

Límites: una página, 2 MB, sin JavaScript, sin sesiones ni muros de pago. De un
PDF solo se guarda la huella. El recibo acredita lo que este servicio recibió a
esa hora, no que el contenido sea cierto.

Worker `jlosic-evidencia`. La clave privada (`SIGNING_JWK`) solo está en Cloudflare
y no tiene copia. El archivo desplegado exporta únicamente `default`.

Pruebas: `node --test evidencia/test/evidencia.test.mjs`
