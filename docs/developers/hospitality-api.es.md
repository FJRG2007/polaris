# API REST de Hostelería

[Read in English](hospitality-api.md) - [Volver a la guía para desarrolladores](README.md)

Hostelería (el punto de venta) responde a una API REST pequeña y versionada
para que otro sistema - contabilidad, un motor de reservas, una herramienta de
stock o de compras - lea la carta, las comandas, las facturas, el stock, las
reservas y las ventas de un Polaris, y envíe lo poco que un sistema así
escribe: una reserva, un movimiento de stock, un producto agotado, un precio.
Cualquier integración puede construirse sobre ella; Polaris no incluye ninguna
para un producto concreto.

Todo está bajo `/api/hospitality/v1/` en la dirección de tu Polaris, recibe y
responde JSON y nunca se guarda en caché (`cache-control: no-store`).

## Autenticación

Usa una clave de API de Polaris, creada en **Cuenta > Claves API**, enviada
como token bearer:

```sh
curl -H "Authorization: Bearer plk_..." https://polaris.example.com/api/hospitality/v1/venues
```

La clave actúa como la persona que la creó, con las mismas comprobaciones que
cualquier clave de Polaris: las reglas de red de la cuenta, los límites de
dirección y cliente de la propia clave, y sus permisos recortados a lo que esa
persona tiene hoy (un encargado que pasa a camarero pierde el permiso de
encargado en sus claves al momento). Una clave llega a los locales a los que
llega su dueño en las pantallas, y a nada que una pantalla no le mostraría.
Lo que escribe se hace como esa persona: aparece en el registro de auditoría
del local y en las pantallas en directo, igual que si se hiciera allí.

Dos permisos, los mismos que usa la app:

| Permiso              | Lo que le dejan hacer las pantallas                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| `hospitality.use`    | Leer la carta, la sala y sus comandas, llevar las reservas, agotar un producto en un local.       |
| `hospitality.manage` | Cambiar la carta y los precios, leer los informes, el libro de facturas, el stock y los clientes. |

Cada endpoint pide el permiso de la pantalla que hace lo mismo; una
integración de encargado suele necesitar los dos. Una clave sin él recibe 403.

## Endpoints

| Método y ruta               | Permiso      | Qué hace                                                                                                                                                                                                                                           |
| --------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /venues`               | use          | Los locales, en el orden de la carta.                                                                                                                                                                                                              |
| `GET /menu?venueId=`        | use          | La carta de un local: categorías y productos con el precio de ese local, disponibilidad, alérgenos, modificadores, horario y traducciones. Sin `venueId`, el primer local.                                                                         |
| `PATCH /products/{id}`      | use / manage | Agotar o volver a ofrecer un producto (`available`) en un local (`venueId`, use) o en toda la carta (manage); cambiar su `price` de carta (manage).                                                                                                |
| `GET /orders`               | use          | Comandas de cualquier día, la de cambio más antiguo primero. Filtros: `venueId`, `status` (`open`, `billed`, `paid`, `void`, `walkout`), `from`/`to` (apertura), `updatedSince`.                                                                   |
| `GET /orders/{id}`          | use          | Una comanda con sus líneas, totales e impuestos, cobros, devoluciones y facturas.                                                                                                                                                                  |
| `GET /invoices`             | manage       | Facturas completas y rectificativas, en el orden en que se emitieron, cada una entera. Filtros: `venueId`, `from`/`to` (emisión).                                                                                                                  |
| `GET /invoices/{id}`        | manage       | Una factura.                                                                                                                                                                                                                                       |
| `GET /sales`                | manage       | El informe de ventas de la pantalla de informes: un local (`venueId`) o todos sumados por moneda (`all=true`), por días de negocio (`from`/`to` como `AAAA-MM-DD`, o `preset`: `today`, `yesterday`, `last7`, `last30`, `thisMonth`, `lastMonth`). |
| `GET /stock/items?venueId=` | manage       | Artículos de stock con lo que hay en ese local. Filtros: `q`, `category`, `low=true`.                                                                                                                                                              |
| `POST /stock/movements`     | manage       | Una compra recibida, un ajuste o una merma.                                                                                                                                                                                                        |
| `GET /reservations`         | use          | Reservas y lista de espera, la de cambio más antiguo primero. Filtros: `venueId`, `status`, `from`/`to` (hora de la reserva), `updatedSince`.                                                                                                      |
| `POST /reservations`        | use          | Una reserva o un grupo en espera, como lo toma la recepción.                                                                                                                                                                                       |
| `GET /customers?venueId=`   | manage       | Los clientes del grupo del local, por nombre. Filtro: `q`.                                                                                                                                                                                         |

Las horas van en ISO 8601 con desfase (`2026-11-30T20:00:00Z`). El dinero son
céntimos enteros de la moneda del local; los tipos de impuesto, puntos básicos
(`1000` = 10 %). Las cantidades de stock van en unidades base: una unidad, un
gramo o un mililitro.

## Listas y páginas

Toda lista responde `{ "data": [...], "nextCursor": "..." }`. Pasa `take` para
el tamaño de página y `cursor` con el `nextCursor` recibido para la siguiente;
`nextCursor` es `null` en la última. El cursor es opaco: guárdalo tal cual.

| Lista                 | `take` por defecto | `take` máximo |
| --------------------- | ------------------ | ------------- |
| venues, orders        | 50                 | 200           |
| reservations          | 50                 | 200           |
| productos de la carta | 200                | 500           |
| stock items           | 100                | 200           |
| invoices, customers   | 50                 | 100           |

Un `take` por encima del máximo se rechaza con 400; nunca se recorta en
silencio.

Comandas y reservas llegan **por el cambio más antiguo primero**. Para mantener
una copia al día, lee con `updatedSince` igual al `updatedAt` de la última fila
guardada y sigue los cursores hasta el final: una fila que cambia mientras lees
vuelve a aparecer al final, nunca se salta. Las facturas no cambian una vez
emitidas, así que llegan en el orden de emisión.

```sh
curl -H "Authorization: Bearer $POLARIS_KEY" \
  "https://polaris.example.com/api/hospitality/v1/orders?status=paid&updatedSince=2026-11-30T00:00:00Z&take=100"
```

## Escrituras

### Un producto agotado, o su precio

```sh
curl -X PATCH -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"venueId":"<id del local>","available":false}' \
  https://polaris.example.com/api/hospitality/v1/products/<id del producto>
```

`price` es el precio de la carta (los locales con precio propio lo conservan).
Envía `expectedPrice` con el último precio que leíste y el cambio se rechaza con
409 si alguien lo cambió entretanto. Un cambio de precio queda en el historial
de la carta como un cambio masivo hecho desde la pantalla de carta, donde se
puede deshacer.

### Un movimiento de stock

```sh
curl -X POST -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"id":"<un uuid que generas>","venueId":"<id del local>","itemId":"<id del artículo>","kind":"purchase","quantity":6000,"unitCost":180}' \
  https://polaris.example.com/api/hospitality/v1/stock/movements
```

`kind` es `purchase` (positivo; `unitCost` en céntimos por unidad, kilo o litro
mueve el coste medio), `adjustment` (positivo o negativo) o `waste` (positivo,
con `reason` obligatorio). El aviso de stock bajo y el agotado por stock se
aplican después, igual que desde la pantalla de stock.

### Una reserva

```sh
curl -X POST -H "Authorization: Bearer $POLARIS_KEY" -H "content-type: application/json" \
  -d '{"id":"<un uuid que generas>","venueId":"<id del local>","kind":"booking","name":"Ana López","phone":"+34600112233","partySize":4,"at":"2026-12-24T20:30:00Z"}' \
  https://polaris.example.com/api/hospitality/v1/reservations
```

Un grupo en espera es `"kind":"waitlist"` con `quotedMinutes` en lugar de `at`.
`tableId` es opcional; una reserva puede enviar `roomId` en su lugar, para
reservar una sala entera para un evento privado (no en lista de espera, ni
junto con `tableId`). Enviar la misma reserva con otros datos la actualiza
mientras todavía no ha llegado.

### Reintentos

Los dos POST son idempotentes por el `id` que generas (un UUID): enviarlo otra
vez no registra nada y responde 200 con `"created": false`; la primera vez
responde 201 con `"created": true`. Un `id` ya usado para otro local (u otro
artículo de stock) responde 409. Genera el id al crear el registro en tu lado y
consérvalo, para que un reintento tras un timeout sea seguro.

## Clientes y privacidad

El teléfono, el email, las visitas, el gasto y el saldo de fidelización de un
cliente solo se entregan si dio su consentimiento de marketing - la misma regla
que la exportación de clientes. De cualquier otro se entrega su `id` y su
`name` con `"marketingConsent": false`, suficiente para asociarle una comanda.
Las notas y las alergias nunca salen por la API. Un cliente borrado no aparece.

## Límites

Cada clave puede hacer, por minuto: 240 llamadas, de ellas 30 escrituras y 20
informes de ventas. Por encima responde 429 con `retry-after` en segundos. Un
cuerpo tiene como mucho 64 KB.

## Errores

Todo error es:

```json
{ "error": { "code": "not_found", "message": "No hay nada aquí con ese id." } }
```

El mensaje va en el idioma del dueño de la clave; decide por `code`:

| Estado | `code`         | Cuándo                                                                                            |
| ------ | -------------- | ------------------------------------------------------------------------------------------------- |
| 400    | `invalid`      | Un campo de la consulta o del cuerpo no vale; el mensaje lo nombra.                               |
| 401    | `unauthorized` | Sin clave, una desconocida o revocada, o usada desde donde las reglas de su dueño no lo permiten. |
| 403    | `forbidden`    | La clave no tiene el permiso que pide el endpoint.                                                |
| 404    | `not_found`    | No existe ese local, comanda, producto, factura o artículo.                                       |
| 409    | `conflict`     | Cambió desde que lo leíste (un precio, una reserva cerrada), o el `id` ya se usa para otra cosa.  |
| 422    | `refused`      | Las reglas del local lo rechazaron; el mensaje dice por qué.                                      |
| 429    | `rate_limited` | Por encima del límite de la clave; espera `retry-after` segundos.                                 |
| 500    | `failed`       | Algo falló en el servidor; vuelve a intentarlo.                                                   |

## Versiones

La versión va en la ruta. A `v1` se le pueden añadir campos; ninguno se
renombra ni se quita, y un cambio que rompería a quien llama llega como `v2`
junto a ella.

## Para quien desarrolla Polaris

Las rutas están en `dashboard/apps/hospitality/src/routes/api/hospitality/v1/`;
`lib/api.ts` es lo que comparten todas (la clave mediante
`host.apiKeyAuth.authenticateApiKey`, el permiso, el límite, la forma del
error) y `model/api.ts` las reglas puras (páginas, cursores, códigos de error,
qué se entrega de un cliente). Un endpoint nuevo llama a la misma función de
lib que la pantalla equivalente y pide el mismo permiso; los tests están en
`apps/web/test/hospitality/lib/api-routes.test.ts`.
