# Continuidad de la fuente pública A2A Cards

La comprobación de producción del 12/12/2026 confirmó un fallo dependiente del punto de salida: el directorio publicado y las lecturas del PC devolvían cuatro fuentes válidas, mientras el job `verify` de GitHub recibía `http-403` para A2A Cards después de tres intentos. Código, sincronización y convergencia de las 14 fichas estaban correctos. No se suprime esa fuente ni se rebaja la comprobación.

La fuente principal continúa siendo `https://a2acards.com/registry/summary.json`. Ante HTTP 403, 429, 5xx o un fallo de transporte reconocido, se consulta exclusivamente el archivo público del mismo editor: `https://raw.githubusercontent.com/stliu/a2acards/main/registry/crawled/cards.json`. La página oficial enlaza ese repositorio y su README explica que `registry/crawled` contiene el rastreo diario usado para construir el directorio. Se conserva `primaryError`, URL primaria, URL realmente utilizada, fecha del rastreo y cobertura `crawled-entries-only`. No se atribuye al respaldo la entrada curada que no forma parte del archivo de rastreo.

El respaldo tiene un máximo de 4.000.000 bytes y 6,5 segundos, exige una fecha de rastreo válida con antigüedad máxima de 72 horas y conserva los filtros HTTPS, destinos públicos y procedencia por editor. No se escriben copias en KV. Un archivo antiguo, inválido, demasiado grande o inaccesible mantiene el resultado fallido. Un origen distinto que reutilice el identificador `a2a-cards` no recibe ese respaldo.

Las pruebas incluyen recuperación con procedencia, rechazo de respaldo antiguo/inválido/grande/inaccesible, rechazo de sustitución de otra fuente y conservación de la procedencia en el recibo de producción. Las comprobaciones de identidad del servicio, 14 fichas, recuento y salud de cada fuente permanecen exigibles.

Fuentes primarias consultadas: https://a2acards.com/llms.txt ; https://github.com/stliu/a2acards ; `scripts/build-registry.mjs` del editor. El archivo publicado tenía 3.098.187 bytes en el corte inicial. El límite se aplica a la descarga real, aunque el editor cambie su contenido.
