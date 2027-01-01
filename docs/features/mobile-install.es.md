# Instalar las apps móviles

Polaris para Android y iPhone se instala sin tienda de apps. Las dos piden la dirección con la que abres Polaris.

## Android

### APK desde GitHub

1. En el teléfono, abre la release `android-v*` más reciente en [GitHub Releases](https://github.com/FJRG2007/polaris/releases?q=android-v&expanded=true) y descarga `polaris-android.apk`. Cuenta > Descargas en tu Polaris ofrece el mismo archivo.
2. Ábrelo. Android pide una vez permitir **Instalar apps desconocidas** al navegador o gestor de archivos que usaste.
3. Escribe la dirección de tu Polaris.

Actualizaciones: la app busca releases nuevas, las descarga y las comprueba contra el `SHA256SUMS` de la release. Permite que Polaris instale apps cuando lo pida y, en Android 12 o posterior, las instala al salir de la app. En versiones anteriores pide un toque. Sin ese permiso, ofrece la descarga.

Límites: Play Protect puede avisar en la primera instalación.

### Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) instala apps directamente desde sus releases de GitHub.

1. Añade la app con la dirección `https://github.com/FJRG2007/polaris`.
2. Este repositorio publica varios productos, así que filtra los títulos de release por `Polaris for Android`.

Obtainium sigue archivos de releases de GitHub en general; estos pasos no se han probado con Polaris. El APK ya se actualiza solo, así que no hacen falta los dos.

## iPhone

La app de iPhone es un archivo sin firmar, `polaris-ios.ipa`, en las releases `ios-v*` de [GitHub Releases](https://github.com/FJRG2007/polaris/releases?q=ios-v&expanded=true). iOS solo ejecuta apps firmadas, así que una herramienta la firma con tu Apple ID al instalarla. Para actualizar, descarga el archivo nuevo e instálalo igual.

### App web

En Safari en el iPhone, abre tu Polaris, toca **Compartir** y **Añadir a pantalla de inicio**, activa **Abrir como app web** si sale y toca **Añadir** ([guía de Apple](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios)). No hay nada que firmar ni renovar. Las notificaciones requieren iOS 16.4 o posterior ([WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)). A diferencia de la app, cada icono abre un solo Polaris y no configura WireGuard.

### SideStore (recomendado)

[SideStore](https://sidestore.io) firma con un Apple ID gratuito.

- La primera configuración necesita un ordenador ([guía de instalación de SideStore](https://docs.sidestore.io/docs/installation/prerequisites)). El archivo de emparejamiento puede caducar, por ejemplo tras actualizar iOS; sustituirlo vuelve a necesitar el ordenador.
- Después renueva la firma de 7 días desde el propio teléfono, por Wi-Fi. Necesita el archivo de emparejamiento creado al configurarlo y su app VPN de bucle local activa.

### AltStore

[AltStore](https://altstore.io) (clásico) firma con un Apple ID gratuito.

- AltServer tiene que estar en marcha en un ordenador de la misma red para renovar la app cada 7 días.
- AltStore PAL, la tienda alternativa, solo instala apps notarizadas, así que no puede instalar este archivo.

### Límites con un Apple ID gratuito

Valen para los dos:

- La firma caduca a los 7 días si no se renueva.
- Como máximo 3 apps instaladas así activas a la vez.
- Como máximo 10 identificadores de app cada 7 días.
- Sin notificaciones push: las llamadas solo suenan con Polaris abierto.
- Sin Network Extension: la VPN de Polaris no funciona en el iPhone.

### Apple Developer Program de pago

Con la suscripción (99 USD al año), tu Polaris firma la app y la instala desde Safari. Sin ordenador ni App Store.

Una vez, un administrador:

1. En App Store Connect, en **Usuarios y acceso > Integraciones**, crea una clave de equipo con el rol **Admin** y descarga el archivo `.p8`.
2. La añade en **Gestión > App en iPhone** con su Key ID y su Issuer ID.

Cada persona, en el iPhone, en Safari:

1. Abre **Cuenta > Descargas**, elige **iOS** y después la cuenta de pago de Apple.
2. Descarga el perfil de registro y lo instala en **Ajustes > Perfil descargado**.
3. Toca **Instalar la app** cuando esté lista.

Polaris tiene que estar abierto en una dirección HTTPS con un certificado de confianza. La app ofrece actualizarse cuando hay una versión nueva o su firma está a punto de caducar.

Límites:

- Apple registra como mucho 100 iPhone y 100 iPad por año de suscripción; quitar uno no libera su plaza. Cada persona puede registrar 5 dispositivos.
- En una cuenta de Apple nueva, registrar un dispositivo puede tardar hasta 72 horas.
- La firma ad hoc dura como mucho un año.
- Las llamadas con la app cerrada necesitan además una clave push de Apple en **Admin > Integraciones > Apple push**, con el identificador de app que muestra Gestión > App en iPhone. Las notificaciones push en una copia firmada de nuevo no se han probado.
- La app publicada aún no tiene túnel VPN propio. **Conectar** pasa la configuración a la app de WireGuard.

### Tiendas alternativas (UE)

iOS 17.4 y posteriores permiten otras tiendas de apps en la UE. Polaris no está en ninguna.
