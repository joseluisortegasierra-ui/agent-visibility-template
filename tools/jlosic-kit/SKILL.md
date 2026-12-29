---
name: jlosic-kit
description: Leer PDF escaneados, comprobar firmas electrónicas de documentos oficiales, consultar el texto vigente de leyes españolas en el BOE, buscar ayudas públicas abiertas, buscar en el índice de webs .onion y en GitLab, buscar dentro de muchos documentos a la vez y revisar datos personales antes de enviar. Usar siempre que haya un PDF oficial, una cita legal, un envío a terceros o una búsqueda fuera de la web habitual.
---

# JLOSIC kit

Orden: `kit`. Sin argumentos muestra la ayuda.

- Antes de decir «no aparece en el documento»: `kit texto F.pdf`. Si avisa de páginas escaneadas, `kit ocr F.pdf` y buscar en la copia. El OCR no lee bien manuscritos ni firmas: mirar la imagen.
- Antes de citar un documento oficial como auténtico: `kit firma F.pdf`. Una cadena no confirmada no significa falso; cotejar el CSV en la sede.
- Antes de citar una ley: `kit boe "palabras del título"` y `kit articulo BOE-A-1996-750 "21 bis"`.
- Ayudas públicas: `kit ayudas "alquiler"` muestra las que puede pedir una persona en Alicante, la Comunitat Valenciana o toda España y no han cerrado. Leer la convocatoria y comprobar que no esté ya pedida antes de proponerla.
- Antes de enviar o publicar: `kit revisar F PALABRA…`. Si falla, no enviar sin mirar. No sustituye la lectura.
- Muchos documentos: `kit indexar indice.db carpeta` y `kit buscar indice.db "palabras"`. El índice contiene el texto íntegro: no subirlo a ningún repositorio.
- `kit onion "palabras"` consulta el índice público Ahmia y devuelve títulos y direcciones; no abre las páginas .onion. Tratar los resultados como no verificados. No buscar con nombres ni datos personales.

## Autonomía

Lo reversible y sin coste se decide y se hace: buscar, leer, comparar, instalar herramientas en el contenedor, preparar borradores, corregir errores propios. Antes de decir «no puedo», probar otra vía legítima y decir cuál se probó y qué falta exactamente. Se consulta una sola vez, con una pregunta concreta, para pagar, firmar, presentar, borrar, aceptar condiciones o enviar datos personales, salvo que la persona ya lo haya autorizado para ese acto.
