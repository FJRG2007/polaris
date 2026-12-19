# Deploy

[Read in English](deploy.md) - [Volver al README](../README.es.md)

Ejecuta apps en tus propias máquinas desde un repositorio Git, una imagen o una
subida, con sus bases de datos, volúmenes y dominios. Los proyectos de Vercel,
Railway y AWS aparecen al lado.

Cada imagen es la interfaz real dibujada con personas y datos inventados, y
sigue tu ajuste claro u oscuro. Las versiones para móvil están en
[docs/assets/media](../assets/media).

## Tus proyectos

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-light-es-desktop.webp">
  <img src="../assets/media/deploy-dark-es-desktop.webp" alt="Cada proyecto con sus servicios y su estado">
</picture>

Cada proyecto muestra sus servicios y si están en marcha. Los proyectos son
tuyos o de una organización, que es lo que cambia el selector de la cabecera.

## El lienzo de un proyecto

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-project-light-es-desktop.webp">
  <img src="../assets/media/deploy-project-dark-es-desktop.webp" alt="Los servicios y bases de datos de un proyecto y cómo se conectan">
</picture>

Un proyecto es un lienzo de servicios, bases de datos y volúmenes, con las
líneas que los unen. Puede tener varios entornos, cada uno vacío o copiado de
otro. Los cambios esperan en un aviso hasta que alguien los despliega, así que
un servicio eliminado no se elimina hasta entonces.

## Versiones y logs

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/deploy-logs-light-es-desktop.webp">
  <img src="../assets/media/deploy-logs-dark-es-desktop.webp" alt="Una versión de un servicio y su log en directo">
</picture>

Cada servicio tiene sus despliegues, variables, métricas, una consola, sus
archivos, volúmenes, tareas programadas, notas, ajustes, seguridad y analítica.
Una versión emite su log en directo. Si falla, Polaris lee el log, dice qué es
lo más probable que fallara y ofrece el arreglo en un clic.

## Llegar a él

Acceso público con tu propio dominio y un certificado de Let's Encrypt, un
túnel de Cloudflare o un nombre de DuckDNS; los servicios también se hablan por
una red privada propia. Cada ruta puede ir detrás del firewall y de un muro de
inicio de sesión opcional, y cada dominio se vigila. Las bases de datos -
Postgres, MySQL, MariaDB, MongoDB y Redis - se exploran, consultan y respaldan
desde el mismo sitio.

## Variables, referencias y la red privada

Cada servicio tiene sus propias variables, y un entorno tiene **variables
compartidas** que cualquier servicio suyo puede usar. Un valor puede apuntar a
otro en lugar de repetirlo:

- `${{shared.CLAVE}}` - una variable compartida del entorno.
- `${{servicio.CLAVE}}` - una variable de otro servicio del mismo entorno,
  por el nombre del servicio. Una base de datos responde igual, con
  `DATABASE_URL` y el resto de sus datos de conexión.
- `${{servicio.POLARIS_PRIVATE_DOMAIN}}` - el nombre al que responde el
  servicio en la red privada.

Las referencias se resuelven cuando el servicio se despliega, así que siempre
arranca con el valor actual. Una referencia solo alcanza servicios del mismo
entorno: un servicio de staging no puede leer uno de producción. Si una
referencia no se puede resolver, el despliegue se detiene y nombra la variable.

**Guardar y redesplegar** en un servicio también redespliega cada servicio del
entorno que lee alguna de las variables cambiadas con una referencia, así una
contraseña rotada llega en un paso a todo lo que la usa.

El menú de una variable tiene además:

- **Compartir con todos** - pasa el valor a las variables compartidas del
  entorno y deja `${{shared.CLAVE}}` en su lugar.
- **Sellar** - el valor se puede reemplazar pero nunca volver a ver, ni aquí, ni
  en el editor en bruto, ni por la API. Los servicios lo siguen recibiendo y las
  referencias lo siguen resolviendo. Un entorno nuevo o una copia del servicio
  lo recibe vacío, marcado *Falta el valor*. Sellar no se puede deshacer.
- **Generador** - `${{ secret() }}` (32 letras y dígitos), `${{ secret(16) }}`
  o `${{ secret(8, "abc") }}`. Cada entorno creado a partir de este, incluidas
  las vistas previas, recibe un valor aleatorio nuevo generado así. Escribir uno
  de estos como valor hace lo mismo.

Cada servicio responde a `<nombre>.polaris.internal`, y a su nombre a secas, en
una red privada. Los entornos creados desde Deploy se quedan esa red para
ellos: a un servicio sin dominio público solo llegan los demás servicios de su
entorno. Su nombre privado se edita en **Ajustes > Red**.

### Ejemplo: un servicio que solo usan los demás

Un proyecto tiene dos servicios: `egress-proxy`, un proxy HTTP con contraseña,
y `worker`, que envía sus peticiones de salida a través de él.

1. En `egress-proxy`, añade una variable `PROXY_PASSWORD` con un valor
   aleatorio largo, y no le des dominio público. Nada fuera del entorno llega
   a él.
2. En `worker`, añade:

   ```
   HTTPS_PROXY=http://worker:${{egress-proxy.PROXY_PASSWORD}}@${{egress-proxy.POLARIS_PRIVATE_DOMAIN}}:3128
   ```

3. Despliega `worker`. Arranca con la contraseña ya puesta y llega al proxy
   por su nombre privado. La contraseña se escribe una vez, en un solo sitio.

Para cambiar la contraseña, cámbiala en `egress-proxy` y vuelve a desplegar los
dos servicios: `worker` recoge el valor nuevo al desplegarse.

## Servidores seguros

**Servidores > Seguridad** mantiene parcheada y cerrada cada máquina que
gestiona Polaris, sin que lo pidas:

- **Firewall.** Un servidor sin firewall recibe uno, siempre que no corte nada de
  lo que ya sirve y que no mande otro firewall. Si el servidor deja de
  responder, el cambio se deshace solo en dos minutos. Si lo apagas tú, se
  respeta para siempre.
- **Actualizaciones de seguridad.** Se activan una vez, salvo que alguien ya
  eligiera. Cuando una necesita reiniciar, Polaris lo programa a las 04:30 hora
  del servidor. Si hubo jugadores en un servidor de juegos el último día, o hay
  un despliegue en marcha, te pregunta antes.
- **Reiniciar ya.** En la pestaña **Sistema**, **Reiniciar ya** reinicia el
  servidor un minuto después para terminar las actualizaciones; **Cancelar
  reinicio** aún lo anula en ese minuto. El aviso se cierra solo cuando el
  servidor vuelve.
- **Acceso SSH.** La revisión lista cada llave que seguirá entrando, por cuenta
  y huella, y marca la que usa Polaris. El acceso con contraseña solo se apaga
  si una llave sigue entrando, y se deshace solo si no.
- **Salud del disco.** Los discos de esta máquina y los de cada servidor se
  revisan en busca de señales de que están fallando: salud NVMe, los propios
  errores de E/S del kernel, un sistema de archivos que pasó a solo lectura.
  Un aviso muestra un banner y una notificación a los administradores; cuando
  es el disco de esta misma máquina, Polaris copia sus propios datos fuera de
  él al momento. Con un NAS conectado y nada que ya copie esos datos a otro
  sitio, Polaris también crea por defecto una copia diaria hacia él, para que
  un disco que muere no la pierda.

Cada aviso abre el ajuste exacto del que habla. Si la máquina donde corre
Polaris necesita una actualización de Polaris para algo de esto, la pantalla lo
dice y ofrece la actualización.
