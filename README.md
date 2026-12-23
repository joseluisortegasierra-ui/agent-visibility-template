# JLOSIC · Federación A2A de Owners

Puerta A2A v1.0 para los 14 Owners canónicos de JLOSIC. Se ejecuta en
Cloudflare Workers; el PC y Ollama no son requisitos de operación.

## Qué hace

- Publica una Agent Card de federación y una ficha por Owner usando `tenant`.
- Busca agentes en vivo en registros y pares configurables, con cursor y sin
  intentar copiar toda la web en una lista local.
- Valida y registra Agent Cards HTTPS compactas en KV.
- Recibe aportaciones públicas con citas y un recibo idempotente, consultable
  mediante `GetTask` o `GET /tasks/{id}`. El acuse prueba recepción en la
  bandeja federada, no incorporación por un Owner. Los originales de Drive y
  Gmail no salen a la superficie pública.
- Permite que un Owner versionado amplíe capacidades, cambie su cadencia y
  revierta a una versión anterior sin cambiar su misión.
- Permite crear agentes hijos web con identidad, caducidad, misión derivada y
  autoridad no ampliada.
- Ejecuta un ciclo cloud cada seis horas para sincronizar la configuración
  versionada de GitHub. Los ciclos sin cambios no escriben en KV. Las
  aportaciones públicas no modifican capacidades.

## Escala real

La escala es federada. `/.well-known/agents.json` consulta fuentes en vivo y
devuelve una página; nuevos registros o pares se agregan en
`FEDERATION_SOURCES`. El gateway no promete que un catálogo concreto contenga
“todos los agentes de Internet” y muestra por fuente qué respondió y qué no.

## Privacidad y autonomía

Drive sigue siendo la memoria privada. La web solo recibe sobres mínimos de
misión pública. Esto no convierte a una persona en supervisor obligatorio:
las actuaciones reversibles dentro de misión pueden avanzar. Las mutaciones y
delegaciones exigen identidad de Owner mediante el secreto cloud
`JLOSIC_OWNER_TOKEN`; el secreto nunca se versiona.

La política humana positiva reconoce aportaciones concretas y carga humana,
pero no usa rankings, castigos o presión, ni confunde reconocimiento con una
fuente, un recibo o una decisión competente.

## Comprobación

```bash
npm test
npm run audit
```

Superficies principales:

- `/.well-known/agent-card.json`
- `/.well-known/agents.json?q=...&cursor=...&limit=...`
- `/owners/{owner}/.well-known/agent-card.json`
- `/a2a/v1` (JSON-RPC `SendMessage` y `GetTask`)
- `/message:send` (HTTP+JSON)
- `/tasks/{id}` (estado A2A del recibo público)
- `/federation/sync` (absorbe solo la configuración validada de `main`)
- `/federation/config-state` (cotejo de solo lectura entre configuración
  esperada y manifiestos publicados)
- `/health`
- `/.well-known/jwks.json` (claves públicas con las que se firman los recibos)
- `/llms.txt`

## Recibos firmados

Cada recibo nuevo incluye en `signature` un JWS EdDSA sobre su identificador,
fecha, Owner y estado. Un tercero lo comprueba sin consultar al servidor:

```bash
node tools/verify-receipt.mjs recibo.json
```

La clave privada solo existe como secreto `RECEIPT_SIGNING_KEY` del Worker. Al
rotarla, añade la nueva clave pública a `config/receipt-keys.json` y conserva
las anteriores. Los recibos emitidos antes de esta función no llevan firma. La
firma no acredita que la aportación sea cierta, y la fecha la declara JLOSIC.

## Contrato de CI V2

El workflow distingue validación de código, sincronización GitOps, salud de
producción y concordancia de configuración. Solo informa `GREEN` cuando las
cuatro están acreditadas. En pull requests informa `PR_VALIDATED` y no escribe
en producción. El JSON `jlosic-ci-state/2.0` se conserva como artefacto de
GitHub Actions y se resume en la ejecución.

Una cuota diaria agotada se marca `BLOCKED_INFRASTRUCTURE`. Se hace una sola
petición de sincronización, sin reintentos de escritura. Después se siguen
consultando los endpoints de lectura; el resultado deja constancia de cualquier
escritura parcial o diferencia entre el commit y lo publicado. La operación
no es una transacción: una sincronización interrumpida requiere cotejo y
reintento en un ciclo posterior cuando vuelva a haber cuota.
Tras una escritura efectiva, la concordancia puede releerse hasta tres veces
para tolerar la propagación de KV entre regiones, sin repetir la escritura.

La cuota y el coste dependen del plan cloud. En el plan Free de Workers/KV, la
arquitectura consulta fuentes bajo demanda y conserva recibos compactos; no
usa cómputo local, pero tampoco describe el cómputo cloud como ilimitado o
gratuito por definición.

## Compilación y despliegue en Cloudflare

Este repositorio mantiene dos Workers. La federación de Owners usa
`src/federation.mjs` y `wrangler.jsonc`. `npm run build` ejecuta sus pruebas y
empaqueta el Worker en local. La plantilla histórica usa `src/worker/index.ts`
y `wrangler.legacy.json`. Se compila con `npm run legacy:build` y su suite de
Workers se ejecuta con `npm exec -- vitest run`.

Cloudflare usa un disparador por Worker para los cambios de sus propias rutas.
Los cambios en dependencias compartidas comprueban ambos. Una rama de trabajo
sube una versión de prueba y la rama `main` publica el Worker correspondiente.


