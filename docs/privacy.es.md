# Política de privacidad de las apps de Polaris para móvil

[Read in English](privacy.md)

Esta política cubre Polaris para Android y Polaris para iPhone. Cada una es un
cliente: abre un servidor Polaris que tú, o la organización a la que perteneces,
habéis elegido y gestionáis. Las apps las publica el proyecto de código abierto
Polaris.

## Qué envían las apps y a quién

Las apps envían lo que escribes o compartes - los datos de tu cuenta, mensajes,
fotos, vídeos, notas de voz, llamadas y archivos - solo al servidor Polaris cuya
dirección escribiste. Ese servidor lo gestionas tú o tu organización, y quien lo
gestiona es responsable de lo que guarda. Quien publica las apps no recibe nada
de ello.

Las apps no contienen publicidad, analítica, informes de fallos ni rastreo de
terceros.

La app de Android, cuando se instaló desde una descarga y no desde una tienda,
pregunta a GitHub si hay una versión nueva. Esa consulta no lleva datos
personales. Una copia instalada desde Google Play nunca la hace.

## Chats cifrados

Cuando el servidor tiene activado el cifrado de extremo a extremo, los mensajes
directos, los grupos y los canales privados se sellan para que solo las personas
de la conversación puedan leerlos. El
servidor los guarda sellados y no puede abrirlos, ni tampoco quien lo administra
ni los administradores de tu organización. No hay recuperación por parte de un
administrador ni de la organización.

Tu clave de chat se abre en un dispositivo nuevo con tu contraseña o tu llave de
acceso, o desde un dispositivo que ya la tenga. Si olvidas la contraseña y
pierdes todos los dispositivos, la única vuelta es tu kit de recuperación: un
código que creas en Cuenta > Seguridad, que se muestra una sola vez y que
imprimes, descargas o guardas en un gestor de contraseñas. El servidor solo
guarda tu clave sellada con ese código; el código nunca se envía. Crear un kit
nuevo hace que el código anterior deje de funcionar. Sin el código, un
dispositivo o tu contraseña, nadie puede recuperar el historial cifrado.

## Qué se queda en el móvil

La dirección de cada servidor que añades, su nombre y la sesión que te mantiene
conectado. Al quitar un servidor de la app se borra lo que el móvil guardaba de
él.

## Permisos

- **Cámara y micrófono**: solo al hacer una foto o un vídeo, grabar una nota de
  voz o entrar en una llamada.
- **Notificaciones**: para avisarte de mensajes, llamadas y peticiones de inicio
  de sesión de tu servidor.
- **Fotos (iPhone)**: solo para guardar una imagen que decidiste descargar.
- **Red local (iPhone)**: para llegar a un servidor en tu propia red.
- **Funcionamiento en segundo plano (Android)**: una conexión con tu propio
  servidor hace que los mensajes y llamadas lleguen con la app cerrada, ya que un
  servidor propio no puede usar el servicio de avisos de Google.

## Borrar tus datos

Tus datos están en tu servidor Polaris: bórralos, o borra tu cuenta, allí, o
pídeselo a quien lo gestione. Desinstalar la app borra todo lo que guardaba en el
móvil.

## Menores

Las apps no están dirigidas a menores de 13 años.

## Cambios y contacto

Los cambios en esta política se publican en esta página. Preguntas sobre ella:
[abre una incidencia](https://github.com/FJRG2007/polaris/issues) en el
repositorio del proyecto. Las preguntas sobre los datos de un servidor van a
quien gestiona ese servidor.
