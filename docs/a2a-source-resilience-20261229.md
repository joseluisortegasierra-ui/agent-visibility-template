# A2A Cards: consulta acotada al agente del editor (29/12/2026)

La comprobación de producción del 29/12 encontró que `registry/summary.json`
supera 10 MB. El límite local de 1,5 MB actuó correctamente y la URL anterior
de respaldo `registry/crawled/cards.json` responde 404. Subir el límite o
presentar el fallo como un directorio sano ocultaría el problema.

El editor publica una interfaz A2A v1.0 de búsqueda en
`https://a2acards.com/a2a/v1/message:send`, documentada en su `llms.txt` y en
`/guides/call-the-a2acards-agent/`. Una petición real devolvió HTTP 200 y dos
fichas para `accessibility`; una consulta vacía devolvió 50 fichas de 7.028
catalogadas con 42.616 bytes. JLOSIC usa ahora esa interfaz en lugar de
descargar el registro completo. Cada consulta queda limitada a 50 resultados,
256.000 bytes y 6,5 segundos. El resultado conserva `official-a2a-search`,
`first-50-matches` y el total comunicado por el editor. Los enlaces de fichas
siguen siendo declaraciones del directorio, con `verified: false`.

Si una configuración antigua aún apunta al resumen o al índice, un error de
transporte o `response-too-large` deriva a la misma búsqueda acotada y conserva
la URL y el error originales. Una respuesta mal formada, excesiva o no
disponible mantiene esa fuente en rojo. Las consultas que contienen referencias
privadas evidentes o direcciones de correo no se remiten al directorio público.

Cobertura: la búsqueda remota devuelve como máximo la primera página de 50
coincidencias. Un resultado verde acredita que el editor respondió y entregó
fichas válidas para esa consulta, no que se recorrieron las 7.028 fichas. Para
consultas amplias, el cliente debe formular términos más precisos.

La guía de resiliencia del 12/12 queda como registro histórico del respaldo
anterior; el código y `wrangler.jsonc` reflejan el procedimiento vigente.
