# Lugares

[Read in English](places.md) - [Volver al README](../README.es.md)

Tus lugares, sus cámaras y sus dispositivos: qué han visto, qué está encendido y
qué hacer al respecto. Un lugar es una casa, una oficina, un taller: cualquier
sitio con cámaras o dispositivos propios.

Cada imagen es la interfaz real dibujada con personas y datos inventados, y
sigue tu ajuste de modo claro u oscuro. Las versiones para móvil están en
[docs/assets/media](../assets/media).

## Un lugar de un vistazo

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/places-light-es-desktop.webp">
  <img src="../assets/media/places-dark-es-desktop.webp" alt="Las cámaras de un lugar junto a las cerraduras, luces y clima de cada estancia">
</picture>

**Añadir sitio** desde el selector de lugares: un nombre, qué tipo de lugar es
(casa, oficina, recinto u otro sitio) y, si quieres, una dirección y una ubicación. La
ubicación solo se usa para el amanecer y el atardecer, y se guarda con una
precisión de 1 km aproximadamente. El mismo selector cambia de lugar y comparte
uno con otras personas.

El resumen muestra cómo está el lugar ahora mismo: cuántos dispositivos están
en línea, qué puertas están abiertas, qué te necesita, los dispositivos de cada
sala, las cámaras, las automatizaciones y los últimos eventos. Las
**salas y plantas** se nombran una vez, para que dispositivos y
automatizaciones puedan usarlas.

## Cámaras

Con **Añadir cámara**, Polaris le pregunta qué emite, así que casi todo el
formulario se rellena solo. Las cámaras Tapo, VIGI, Reolink, Hikvision, Dahua y
Amcrest aparecen por marca y modelo; cualquier cámara ONVIF o RTSP también
funciona. **Buscar cámaras** pregunta primero a la red; indica además un rango
de direcciones si las cámaras están detrás de un repetidor o de un punto de
acceso. Una cámara en otra red se alcanza a través de un servidor tuyo que esté
allí, conectado en Servidores.

Para cada cámara eliges qué detecta:

| Opción                         | Qué hace                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------ |
| Nada                           | Verla en directo, y grabar si lo pediste                                       |
| Los avisos de la propia cámara | La cámara decide que algo se movió y se lo dice a Polaris                      |
| Movimiento                     | Polaris vigila la imagen pequeña buscando movimiento frente a cómo suele verse |
| Personas, vehículos y animales | Cuando algo se mueve, Polaris dice qué era y en qué parte de la imagen         |
| Quién es                       | Compara caras con las personas que le enseñaste; el resto es un desconocido    |

**Dibuja zonas** sobre la imagen: en una zona vigilada solo cuenta lo que pasa
dentro, y una zona ignorada nunca se notifica (la calle, el árbol que se mueve
toda la tarde). Hasta que dibujas una, cuenta toda la imagen. La sensibilidad,
cuánto tiene que durar algo para contar y la pausa entre dos avisos se ajustan
por cámara; **Ajustes** guarda los valores con los que empieza cada cámara
nueva.

La privacidad pone una cámara en _Privada: Polaris no la mira_, o apaga la
propia cámara si lo admite. Los **grupos de cámaras** son conjuntos que eliges
para activar la privacidad en todas a la vez.

## Eventos, clips y avisos

**Eventos** lista todo lo que notaron las cámaras, con la imagen que tomó cada
una. Acótalo a una cámara, una persona o una noche, y abre cualquiera para ver
la grabación de ese momento. Borrar lo que coincide con los filtros elimina las
detecciones y sus imágenes, no las grabaciones.

**Clips** son las grabaciones, de la más reciente a la más antigua. Una cámara
guarda grabaciones cuando se lo indicas en sus propios ajustes. Un clip que
conservas sobrevive al periodo de retención; reprodúcelo, descárgalo o bórralo
desde la lista. Dónde se escriben las grabaciones se decide para toda la
instancia en Subidas.

**Avisos** son las pocas cosas que merece la pena saber. Cada uno indica qué
buscar (una persona, un vehículo, un animal, un paquete, una manipulación, una
cámara que deja de responder), opcionalmente quién, en qué cámara o zona y entre
qué horas. Llega como mensaje en una conversación con las personas que elijas, y
también puede llegar a sus notificaciones.

## Personas y reconocimiento facial

El reconocimiento facial está desactivado hasta que lo activas en **Ajustes**,
donde Polaris instala el reconocedor en el servidor que elijas: unos cientos de
megabytes, una sola vez, y funciona con el procesador sin tarjeta gráfica.
Mientras está desactivado, las cámaras informan de que hay alguien, nunca de
quién.

En **Personas**, añade a cada persona que vive en el lugar con cuatro o cinco
fotografías de su cara, con luz distinta. Las fotografías se quedan en la
máquina donde funciona el reconocedor. Elige de quién enterarte con **Avisar
cuando se vea a ...**; el
resto se notifica como desconocido. Olvidar a una persona borra también sus
fotografías del reconocedor.

## Dispositivos

**Conectar dispositivo** lista lo que Polaris puede alcanzar (enchufes,
interruptores, luces, cerraduras, aires acondicionados, purificadores y más) y
cómo: en tu propia red o desde cualquier sitio. Una búsqueda en tu propia red
también recorre cualquier otra red o VLAN a la que Polaris esté conectado,
como la **Red de casa** de más abajo, así que un dispositivo que está ahí se
sigue encontrando y aparece nombrado con esa red. Lo que encuentra llega como
dispositivos que nombras y colocas en una sala. Una marca de cámaras, como Tapo,
también aparece ahí, pero abre su formulario de alta en la pantalla de Cámaras
en vez de conectarse desde aquí. Los pasos de cada marca están en
[Configurar integraciones](../integrations-setup.es.md#dispositivos-de-lugares).

Renombra un dispositivo en la app de su fabricante y Places lo sigue en la
próxima sincronización. Renómbralo aquí y ese nombre se queda, lo llame como
lo llame la app del fabricante después.

Cada dispositivo muestra su estado y los controles para manejarlo, y su panel
muestra el historial, la batería y el firmware cuando el dispositivo los
informa. Un dispositivo que llega desde una cuenta no tiene lugar, así que
aparece en todos los lugares hasta que lo abres y dices a cuál pertenece.
Conectar dispositivos requiere el permiso de administrar Lugares; el resto ve y
usa lo que está conectado.

Una luz, enchufe, interruptor o mando Matter se añade con el código de
emparejamiento o el QR que comparte su propia app - nada pasa por la nube.
Las pulsaciones de un mando se ven en su historial y pueden poner en marcha
automatizaciones; un dispositivo que necesita Thread en vez de Wi-Fi necesita
un border router de Thread ya en tu red, y la pantalla lo dice por su nombre
si ninguno responde.

**Abrir mando** en una tele abre su propio mando a pantalla completa, pensado
para un móvil o una tableta y que se puede guardar en marcadores o añadir a
una pantalla de inicio. Solo muestra los botones que admite el protocolo de
esa tele - un pad direccional, un panel táctil, números, teclas de color,
volumen y canal, texto escrito en el campo que tenga enfocado la tele, y las
apps que tiene abiertas - con vibración en cada pulsación y atajos de teclado
cuando está abierto en un ordenador.

Encender una tele que se ha dormido envía antes una señal de activación por la
red, y luego reintenta encenderla durante un rato antes de rendirse. Si la
tele sigue sin encenderse, Places dice qué opción hay que activar - suele
llamarse Network standby, Quick start o Wake on LAN, y Fast TV start en una
tele Roku - para encenderla una vez a mano y poder manejarla desde aquí a
partir de entonces. Una tele que deja de responder, por ejemplo al perder la
corriente, se muestra como apagada en vez de quedarse con lo último que
informó.

## Red de casa

**Red de casa** da a tus dispositivos de domótica su propia Wi-Fi, aparte de
tus teléfonos y ordenadores. Necesita un router MikroTik conectado en Router >
MikroTik y UniFi; añade uno ahí primero si no lo has hecho. La red que crea
llega a Polaris y, si lo permites, a internet, y nada más: un punto de acceso
UniFi la emite como Wi-Fi, o se queda solo por cable sin uno. Abrirla requiere
permisos de administrador, porque cambia el router.

Los dispositivos y cámaras con una IP fija se siguen por su dirección física
(MAC), así que moverlos a otra red no los deja en "no responde". Polaris
aprende la MAC la primera vez que el dispositivo responde (con lo que ve el
propio servidor y con los clientes que lista tu router) y, cuando calla, la
busca de nuevo, mueve la dirección guardada a donde responde ahora y lo anota
en el registro de auditoría. En el campo Dirección de una cámara, Polaris
propone la dirección en la que responde su MAC, o lista con **Buscarla** los
dispositivos con el puerto de la cámara abierto cuando aún no conoce la MAC. No
se cambia nada en el router.

## Automatizaciones de dispositivos

Lo que un lugar hace por sí solo: apagar algo pasado un rato, funcionar con un
horario, que un dispositivo siga a otro, mantener varios dispositivos
sincronizados entre sí, cerrar lo que quedó abierto y avisarte. Añade una con
**Crear nueva**, construye sus pasos en el lienzo y usa **Lanzar ya** para
probarla. **Qué hizo** muestra cada ejecución. Una automatización actúa como
quien la guardó por última vez; cambiarla requiere el permiso de gestionar
Lugares.

Guardar avisa, sin impedir el guardado, cuando una automatización podría
volver a activarse a sí misma o a otra en bucle - añade una condición, o
cambia lo que acciona, para resolverlo.

## Desde un asistente

Un asistente de IA que conectes puede leer el estado de los dispositivos,
manejarlos y ejecutar rutinas si apruebas esos permisos. Nunca se le ofrecen
las cámaras ni las grabaciones. Consulta
[Conectar asistentes de IA](../connecting-ai-assistants.es.md).

## Desde el móvil

Marca un dispositivo como favorito en Places y aparece en los widgets de la app de Polaris. No hay que configurar nada más que iniciar sesión.

- **Widgets**: luces, enchufes, cerraduras, escenas y rutinas, con un toque (iPhone con iOS 17 o posterior, y Android).
- **Puertas**: abrir o desbloquear pide siempre Face ID, huella o el bloqueo del móvil.
- **iPhone, Siri y Atajos**: "Desbloquear una puerta" y "Cambiar un control". Para una etiqueta NFC, crea en Atajos una automatización NFC y elige desbloquear puerta.
- **Android**: tres ajustes rápidos para tus primeros favoritos y "Etiquetas de puerta" (mantén pulsado el icono) graba una etiqueta que abre una puerta tras tu huella.
