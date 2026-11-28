# Tool Management Backend

## Novedades de la versión 1.1.0 (28-11-2026)

### Memoria y rendimiento
- Las transacciones de auditoría sobre la raíz de Realtime Database se ejecutan de una en una, con un máximo de 100 en espera (503 si se supera), para evitar varias copias de la base en memoria y reintentos por conflicto. Era la causa probable del error `JavaScript heap out of memory`.
- La caché limita ahora los bytes (`CACHE_MAX_BYTES`, 32 MB por defecto, y 2 MB por entrada), además del número de entradas y el TTL.
- Los limitadores de inicio de sesión y de recuperación de contraseña podan las IP caducadas y tienen un tope de 10 000 claves.
- El servidor de colaboración libera `actorByRoom` al descargar un documento.
- El inicio de sesión busca la cuenta con una consulta indexada por correo en lugar de leer todo `authUsers`, con reserva para perfiles antiguos y `AUTH_EMAIL_INDEX_STRICT=true` para desactivarla. Requiere `.indexOn: ["email"]` bajo `authUsers`.

### Diagnóstico de memoria
- Nuevo `MemoryMonitor`: `process.memoryUsage()`, heap usado y disponible, RSS, tendencia, histórico de 120 muestras y avisos por consola al 70 % y al 85 % del límite del heap.
- Nuevo endpoint `GET /api/monitoring/memory`, sin consultas a Firebase ni auditoría, con el permiso `monitoring:app`.
- Nueva tarjeta «Memoria del proceso» en la página de monitorización, con barra por umbrales, gráfica de tendencia y actualización automática.
- Recomendación de fijar `NODE_OPTIONS=--max-old-space-size` en Render (sección «Diagnóstico y control de memoria»).

### Trazabilidad y auditoría
- Lista de tareas: auditoría transaccional al duplicar y eliminar tareas y al gestionar adjuntos; comentarios, subtareas, adjuntos y recordatorios nuevos enlazados con su tarea.
- Tablero de tareas: eventos nuevos de comentarios y adjuntos con `taskId`, historial individual combinado y consulta de tareas eliminadas por identificador.
- Descripciones en español para todas las rutas y acciones auditadas de ambas páginas.
- Índice de Firestore `taskId`, `action`, `occurredAt`; actualiza todos los publicadores de outbox antes de desplegarlo.
- Trazabilidad ampliada en la gestión de usuarios y en el inventario del taller, con conciliación segura de imágenes.

### Permisos y cache
- Perfiles de permisos: activar, desactivar, eliminar, duplicar y modificar, con avisos de interfaz homogéneos.
- Migración de permisos con comprobación de que sigue existiendo un administrador activo con todos los permisos.
- Revisión de la caché de los servicios (herramientas, taller y catálogos); la monitorización no usa caché.

### Pruebas
- Nuevas pruebas de memoria, caché, colas de transacciones, limitadores, WebSocket, endpoint de memoria y búsqueda por correo. Backend: 598 pruebas superadas (1 omitida); frontend: 131.
- No se han probado los emuladores de Firebase ni los datos reales.

Backend API para gestionar herramientas con Firebase Realtime Database y estas propiedades:

- `id`
- `name`
- `type`
- `category`
- `description`
- `urlSrc`
- `state`
- `material`
- `long`

## Requisitos

- Node.js 22 o superior
- Proyecto Firebase con Realtime Database

## Instalacion

```bash
npm install
```

Crea tu archivo `.env` a partir de `.env.example` y configura la conexion:

```bash
cp .env.example .env
```

Variables disponibles:

- `PORT`: puerto del servidor
- `FIREBASE_DATABASE_URL`
- `FIREBASE_PROJECT_ID`
- `FIREBASE_STORAGE_BUCKET`
- `FIREBASE_API_KEY`: clave pública usada por las conexiones Firebase del servidor
- `GOOGLE_APPLICATION_CREDENTIALS`: credencial de servicio para que el backend acceda a Realtime Database/Storage
- `FRONTEND_URL` y `FRONTEND_ORIGINS`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`
- `PUBLIC_REGISTRATION_ENABLED`

## Ejecucion

```bash
npm start
```

Modo desarrollo:

```bash
npm run dev
```

Para ejecutar los tests unitarios:

```bash
npm test
```

Si quieres subir el contenido actual de `data/tools.json` a Firebase:

```bash
npm run migrate:firebase
```

La API quedara disponible en:

`http://localhost:3000`

Ejemplo de configuracion:

```env
PORT=3000
FIREBASE_API_KEY=...
FIREBASE_DATABASE_URL=https://la-herreria-dev-default-rtdb.europe-west1.firebasedatabase.app
FIREBASE_PROJECT_ID=la-herreria-dev
FIREBASE_STORAGE_BUCKET=la-herreria-dev.firebasestorage.app
```

La aplicacion guarda las herramientas en el nodo `tools` de Realtime Database.
Las imagenes se suben a Firebase Storage en la carpeta `tools/<toolId>/`.

## Endpoints

### Preferencias personales de navegación

El catálogo de navegación comparte sus módulos con el catálogo de permisos y
añade Mi perfil. La visibilidad predeterminada de cada entrada está definida en
el catálogo. Estas preferencias no conceden ni revocan permisos.

- `GET /api/users/me/navigation`: catálogo y preferencias del usuario de la sesión.
- `PATCH /api/users/me/navigation/:id`: guarda `{ "visible": false }` o
  `{ "visible": true }` para una entrada del catálogo.
- `DELETE /api/users/me/navigation`: restaura los valores predeterminados.

Todos requieren sesión; las escrituras también requieren CSRF. Las preferencias
se guardan en RTDB en `userPreferences/<uid>/navigation/<id>`, separadas del
perfil de autenticación. La lectura no usa la caché de sesión: normalmente se
hace una vez al cargar la aplicación, con una escritura por cambio o
restauración. Cada cambio actualiza solo su clave; las escrituras simultáneas
sobre la misma clave o una restauración se resuelven por último cambio aplicado.
Las pestañas abiertas no se sincronizan automáticamente.

La eliminación de una cuenta no elimina actualmente este nodo independiente;
sus preferencias no sensibles quedan huérfanas y deben limpiarse mediante un
procedimiento administrativo. No se crean ni modifican datos durante el despliegue.

### Telemetría (base experimental, incompleta)

#### Matriz de cobertura de monitorización y auditoría

Esta matriz define el alcance para completar la instrumentación; **propuesto**
no significa implementado. Las filas corresponden a las rutas y operaciones
vigentes, incluidos procesos automáticos. Cuando se habilita telemetría, las
peticiones HTTP terminadas se cuentan en métricas agregadas y los 5xx generan
`http.request.failed`, salvo las rutas de telemetría y monitorización, que se
excluyen para evitar bucles. Eso no equivale a auditoría de negocio ni a
trazabilidad completa.

Con telemetría habilitada también se registran, sin cuerpos, credenciales,
correos ni identificadores de recursos (rutas normalizadas): `auth.login.succeeded`,
`auth.login.failed`, `auth.logout.completed` y `auth.logout.failed`;
`auth.access.denied` para 401/403 en la API (máximo 60 por minuto y proceso,
el resto se cuenta en `accessDeniedSuppressed`); `api.action.completed` para
POST/PUT/PATCH/DELETE de usuarios, administración, técnicos, ubicaciones, tipos,
etiquetas, cajas y configuración de estanterías (los 5xx ya generan
`http.request.failed`; taller, herramientas y tareas conservan sus eventos propios); y
`process.uncaught_exception` / `process.unhandled_rejection`, que guardan solo
el nombre del error, intentan volcar la cola durante 2 s y terminan el proceso
con código 1, como haría Node por defecto. Son telemetría y pueden perderse.

Las métricas WebSocket por minuto añaden `awareness` (mensajes de presencia
recibidos), `rejected` (mensajes de actualización o presencia rechazados por
tamaño, solo lectura o acceso revocado) y `abnormalClosed` (cierres con código
distinto de 1000/1001; solo se usa el código, nunca el motivo). Los intervalos
anteriores a este cambio no tienen esos campos y se devuelven como 0.

Las escrituras de `/api/workshop-storage` (categorías, estanterías, niveles,
organizadores, compartimentos, materiales e imagen de material) emiten
`workshop_storage.operation.completed` con la ruta normalizada, el método, el
código HTTP, la duración, `traceId` y `requestId`; nunca identificadores, consultas
ni cuerpos. Las lecturas siguen registrándose con `storage.workshop.*`. El historial
por elemento se consulta en `GET /api/tracing/workshop/:targetId/history`
(permiso `tracing:app`, páginas de 25; `type=category` busca por identificador
de categoría) y se muestra en la página de almacenamiento del taller; el historial
"examPractice": {
  "users": {
    "$userId": {
      "exams": {
        ".indexOn": ["startedAt"]
      }
    }
  }
}global del taller sigue en Monitorización. Los eventos de categorías usan como
objetivo el ajuste de categorías, no un elemento físico.

El navegador emite además, solo con `durationMs`, medidas de rendimiento:
`frontend.performance.page.loaded` (carga completa de la primera página),
`first_contentful_paint`, `largest_contentful_paint` (se envía al ocultar o cerrar
la pestaña), `long_task` (tareas de 200 ms o más, máximo 10 por sesión) y
`route_transition` (de inicio a fin de una navegación completada). Son de baja
prioridad, no incluyen URLs ni recursos y no se emiten en navegadores sin
`PerformanceObserver`. Se consultan como eventos del servicio «Frontend»; no hay
agregados ni percentiles de rendimiento del navegador ni medidas de renderizado
por componente.

El proceso backend mide además cada operación de Realtime Database (lecturas
`get`/`once`, `set`, `update`, `remove` y transacciones) con el SDK cliente y el
Admin SDK, y la agrega por minuto como `service=backend`, `metric=database_operations`
(operaciones, fallidas, duración e histograma), consultable en `/api/monitoring/metrics`.
Se instrumenta el SDK una sola vez, sin tocar los servicios, y nunca se guardan rutas,
valores ni identificadores. **No se miden** el proceso WebSocket, Firestore, las
operaciones de tipo `push` sin escritura propia ni la diferencia entre lecturas
y escrituras; un `once` o `set` anidado cuenta una sola vez. Es telemetría y puede perderse.

Desde el navegador se emiten, solo con `durationMs`, `frontend.collaboration.sync.completed`
(tiempo hasta la primera sincronización), `frontend.collaboration.reconnected`
(duración de una desconexión que se recuperó) y
`frontend.collaboration.persist.completed` (tiempo hasta que el servidor confirma
un guardado; incluye la escritura en base de datos, **no es latencia de red**).
Son de baja prioridad y se pierden antes que los errores. **Siguen sin medirse**
la latencia de ida y vuelta del WebSocket (Hocuspocus gestiona el ping
internamente; un ping propio pasaría por la validación de mensajes, contaría como
actualización y podría cambiar la autoría registrada) y los mensajes enviados. Las
reconexiones solo se ven si el cliente llega a recuperar la conexión y a enviar
el evento; una desconexión definitiva no genera `reconnected`.

Políticas acordadas: lecturas específicas solo para búsquedas y accesos
sensibles, además de métricas agregadas; preferencias personales y marcas de
lectura de notificaciones no requieren auditoría durable; en colaboración se
auditan hitos y cambios de acceso, no cada actualización WebSocket.

| Ámbito y operaciones | Cobertura actual | Objetivo y nombres de eventos propuestos |
|---|---|---|
| Herramientas: alta, edición, estado, referencia de imagen y eliminación | Auditoría experimental `AUDIT_TOOLS_ENABLED`; `tool.created`, `tool.updated`, `tool.state.updated`, `tool.image.updated`, `tool.deleted`. Telemetría de finalización HTTP sin identificadores de herramienta. | Mantener eventos existentes; validar atomicidad, fallos y cambios concurrentes antes de activar. |
| Reparaciones de herramientas: alta, edición y eliminación | Auditoría experimental `AUDIT_REPAIRS_ENABLED`: `repair.created`, `repair.updated`, `repair.deleted`. | Validar en Firebase y bajo concurrencia; los eventos contienen identificadores de reparación y herramienta, nunca descripción o contenido. |
| Herramientas y reparaciones: listados y detalle | Métricas HTTP y 5xx generales; `frontend.tools.search.completed` para la búsqueda local, sin términos ni resultados. | Agregados para lecturas rutinarias. |
| Técnicos, ubicaciones, tipos de herramientas y etiquetas: alta, edición y eliminación | Auditoría experimental `AUDIT_CATALOGS_ENABLED`: `technician.created/updated/deleted`, `location.created/updated/deleted`, `tool_type.created/updated/deleted` y `tag.created/updated/deleted`. | Validar en Firebase y bajo concurrencia. Los listados y detalles usan agregados. |
| Taller: estanterías, niveles, organizadores, compartimentos y materiales | Auditoría experimental `AUDIT_WORKSHOP_STORAGE_ENABLED` para alta, edición, eliminación y referencia de imagen; eventos `workshop.<colección>.created/updated/deleted` y `workshop.materials.image.updated`. | Conservar nombres existentes y validar toda la cobertura, incluidas condiciones de carrera y limpieza de imágenes. |
| Taller: categorías y lecturas | Categorías con auditoría experimental `workshop.category.created/deleted`; lecturas con `storage.workshop.viewed`, `storage.workshop.searched` y `storage.workshop.categories.viewed`. | Mantener las lecturas instrumentadas existentes y verificar que no contienen consulta ni resultados. |
| Cajas, productos e imágenes | Auditoría experimental `AUDIT_STORAGE_BOXES_ENABLED`: `box.created/updated/deleted`, `box.image.updated`, `box.product.created/updated/deleted` y `box.product.image.updated`. | Validar atómicamente cada cambio y sus referencias; la conciliación física de imágenes queda pendiente. |
| Cajas: configuración, listado, detalle y búsqueda | `box.shelf-config.updated` experimental; telemetría `storage.boxes.viewed`, `storage.box.viewed`, `storage.boxes.searched` y `storage.shelf_config.viewed`. | Mantener cobertura existente; no registrar términos ni identificadores en rutas de telemetría. |
| Tablero: columnas, orden y etiquetas | Auditoría experimental `AUDIT_TASK_BOARD_CATALOGS_ENABLED`: `task_board.column.created/updated/deleted/reordered` y `task_board.label.created/updated/deleted`. | Validar transacciones y concurrencia en Firebase. Lectura del tablero: agregados. |
| Tablero: tareas y movimientos | Auditoría experimental `AUDIT_TASK_BOARD_TASKS_ENABLED`: `task_board.task.created/updated/deleted/moved`. | Validar transacciones y concurrencia en Firebase. |
| Tablero: comentarios y adjuntos | Auditoría experimental `AUDIT_TASK_BOARD_TASKS_ENABLED`: `task_board.comment.created/updated/deleted` y `task_board.attachment.created/deleted`. | Validar la integración con Storage y diseñar la conciliación de archivos conservados; eventos sin texto, nombres ni URL. |
| Lista de tareas: proyectos, orden, archivo y miembros | Auditoría experimental `AUDIT_TODO_PROJECTS_ENABLED`: `todo.project.created/updated/deleted/archived/restored/reordered` y `todo.member.added/removed`. | Validar en Firebase y completar la auditoría de las operaciones relacionadas antes de habilitar. Lecturas: agregados. |
| Lista de tareas: secciones | Auditoría experimental `AUDIT_TODO_SECTIONS_ENABLED`: `todo.section.created/updated/deleted/reordered`. | Validar en Firebase y completar las operaciones relacionadas antes de habilitar. La eliminación de un proyecto audita el proyecto, no cada sección eliminada en cascada. |
| Lista de tareas: tareas y subtareas | Auditoría experimental `AUDIT_TODO_ITEMS_ENABLED`: `todo.item.created/duplicated/deleted/updated/moved/completed/reopened/archived/unarchived/reordered`, `todo.item.importance.updated`, `todo.item.priority.updated` y `todo.child.created/updated/deleted`. | Validar permisos y concurrencia antes de habilitar en Firebase. |
| Lista de tareas: etiquetas | Auditoría experimental `AUDIT_TODO_LABELS_ENABLED`: `todo.label.created/updated/deleted`. | Validar en Firebase y completar las rutas que modifican relaciones de etiquetas antes de habilitar. |
| Lista de tareas: comentarios | Auditoría experimental `AUDIT_TODO_ITEMS_ENABLED`: `todo.comment.created/updated/deleted`. | Validar permisos y concurrencia en Firebase. No guardar contenido ni nombres en los eventos. |
| Lista de tareas: recordatorios manuales | Auditoría experimental `AUDIT_TODO_ITEMS_ENABLED`: `todo.reminder.created/updated/deleted`. | Validar en Firebase y coordinar con la edición de tareas y el procesador automático antes de habilitar. |
| Lista de tareas: adjuntos | Auditoría experimental `AUDIT_TODO_ITEMS_ENABLED`: `todo.attachment.created/deleted`. Se conservan físicamente los archivos retirados. | Conciliar los archivos retenidos y las subidas de resultado incierto; no guardar contenido, nombres ni URL en eventos. |
| Lista de tareas: recurrencia, envío de recordatorios y notificaciones | La siguiente ocurrencia creada al completar se confirma con `todo.item.completed`; no existe evento independiente de recurrencia ni auditoría de entrega automática. | Diseñar eventos idempotentes `todo.recurrence.created` y `todo.reminder.delivered` para cambios de negocio confirmados por el sistema; separar fallos de entrega como telemetría `todo.reminder.delivery.failed`. Lectura de notificaciones y marca de leída: agregados, sin auditoría durable. El actor automático debe ser una identidad de sistema explícita, no un usuario inventado. |
| Dibujar: documentos | Auditoría experimental `AUDIT_DRAWING_DOCUMENTS_ENABLED`: `drawing.document.created/updated/deleted/archived/restored/duplicated`. | Validar concurrencia con páginas y colaboración en Firebase. |
| Dibujar: páginas y restauración | Auditoría experimental `AUDIT_DRAWING_PAGES_ENABLED`: `drawing.page.created/updated/deleted/reordered/duplicated` y `drawing.version.restored`. | Validar las operaciones y concurrencia con colaboración en Firebase. |
| Dibujar: snapshots, versiones, preferencias y recursos | La restauración explícita no colaborativa se audita con `drawing.version.restored`; los demás hitos y recursos no tienen auditoría durable específica. | Auditar hitos de versión y carga/eliminación de recursos con `drawing.version.created` y `drawing.asset.created/deleted`, sin contenido ni URL. No auditar cada actualización colaborativa ni cada guardado automático como cambio individual; medir actividad agregada. Preferencias personales: agregados. |
| Dibujar: invitaciones, permisos y enlaces | Sin auditoría durable específica. | Auditoría `drawing.invitation.created/accepted/declined/cancelled`, `drawing.permission.updated/revoked` y `drawing.share_link.created/revoked`; identificar recurso y actor, sin tokens ni enlaces. Consultas y resolución de enlaces: telemetría selectiva sin secretos. |
| WebSocket de colaboración | Eventos experimentales de apertura, cierre, fallo de autenticación y carga/escritura; agregados de aperturas, cierres y actualizaciones. | Conservar los eventos existentes, añadir solo medidas fiables pendientes y probar correlación sin guardar mensajes, contenido o tokens. |
| Identidad: registro, reversión, recuperación, perfil y usuarios administrados | Auditoría experimental con banderas independientes para registro, recuperación, perfil y administración de usuarios; ver descripción de banderas más abajo. | Verificar cobertura de cada ruta y concurrencia. Registrar identificadores y tipos de acción, no contraseñas, hashes, tokens, nombres, correos ni imágenes. El actor de recuperación representa posesión del enlace, no una sesión. |
| Identidad: inicio/cierre de sesión, solicitudes de recuperación y autorizaciones denegadas | Métricas HTTP generales; sin catálogo específico de estos eventos en backend. | Telemetría selectiva `auth.login.succeeded/failed`, `auth.logout.completed`, `auth.password_reset.requested` y `auth.access.denied`; no registrar credenciales ni identidad no verificada. No convertir resultados de solicitud de recuperación en una señal de existencia de cuenta. |
| Roles y permisos | `role.permissions.updated` con auditoría experimental `AUDIT_ROLES_ENABLED`, incluyendo permisos efectivos anteriores y posteriores. Lecturas con agregados. | Mantener y probar protección, concurrencia y ausencia de datos de perfil. |
| Monitorización e historiales | Accesos a overview, eventos, trazas, métricas, servicios, estado de outbox e historiales se escriben directamente en `auditEvents` antes de leer; requieren `monitoring:app`. | Mantener el fallo cerrado, auditar nuevas consultas sensibles y probar autorización. No instrumentar esas rutas con la telemetría HTTP general. |
| Frontend y transporte de telemetría | Captura experimental de `frontend.runtime.error`, `frontend.api.request.failed` y `frontend.route.changed`; el endpoint valida un catálogo limitado. | Completar medidas reales de rendimiento y correlación; no asumir que las respuestas `202` ya están persistidas. Los eventos aceptados pero aún sin productor no cuentan como implementados. |

En los nombres propuestos, `created/updated/deleted` representa eventos
separados, no un nombre literal con barras. La implementación posterior debe
concretar el catálogo y su validación por acción, incluyendo actores y recursos
secundarios necesarios. Los eventos de auditoría actuales no llevan todos un
entorno ni un `traceId`; no atribuirlos retroactivamente sin verificar su origen.
El historial del taller puede filtrarse por el entorno registrado en los nuevos
eventos; los anteriores permanecen con origen desconocido. La separación física
de entornos y el origen de registros históricos siguen pendientes de comprobarse.

Para las lecturas sensibles pendientes se propone `admin.users.accessed`,
`admin.roles.accessed`, `drawing.permissions.accessed`,
`drawing.invitations.accessed` y `drawing.share_link.resolved`; estos son
eventos de telemetría, no auditorías durables. Deben identificar únicamente el
tipo de operación, resultado y correlación disponible, sin contenido ni
identificadores enviados por una persona no autenticada. Los accesos de
monitorización son la excepción: su registro durable previo a la lectura ya
está implementado. Las búsquedas específicas futuras se catalogarán por
funcionalidad y no almacenarán texto ni resultados.

El sobre previsto de auditoría contiene `schemaVersion`, `eventId`, `action`,
`actorId`, `targetId` y `occurredAt`, más identificadores secundarios
estrictamente necesarios y validados por acción. La futura extensión para
entorno y correlación deberá ser compatible con eventos ya pendientes y con el
publicador, y no modificará los registros históricos sin origen comprobado.
Las operaciones automáticas necesitan un actor de sistema identificable y
separado de usuarios; los intentos sin identidad verificada no deben atribuirse
a una cuenta. En telemetría se utiliza el contrato versionado existente,
con `service`, `environment`, nivel, tiempos y correlación cuando estén
disponibles; rutas normalizadas y atributos deben proceder de listas permitidas.

**Criterios de prueba por fila:** éxito y resultado previsto; ausencia de
secretos y contenido; autorización y denegación cuando corresponda; errores y
telemetría desactivada. Para auditoría, añadir pruebas de fallo de transacción
sin cambio ni evento, reintento, idempotencia, concurrencia y publicación tras
caída. Para procesos automáticos, probar identidad de sistema y ejecución
duplicada. Para archivos, probar también carreras y reconciliación con Storage.
Las suites existentes `test/telemetry`, `test/services`, `test/auth` y
`test/controllers` cubren partes de estos casos con dobles; las filas propuestas
necesitan pruebas propias y validación con Firebase emulado o real.

La ingesta y la cola de eventos del backend están desactivadas por defecto mediante
`TELEMETRY_ENABLED=false`. El dashboard es preliminar: faltan la instrumentación
completa de la aplicación y métricas de frontend y WebSocket completas.
Las auditorías experimentales de
herramientas, permisos de roles y cambios de usuarios están
desactivadas por defecto. No debe considerarse una
solución de monitorización lista para producción.

La auditoría de negocio sigue incompleta. Existe una implementación experimental
para herramientas, desactivada por defecto con `AUDIT_TOOLS_ENABLED=false`.
Cuando se habilita, creación, modificación, cambio de estado, modificación de la
referencia de imagen y eliminación escriben el cambio en `tools` y un evento
en `auditOutbox` mediante una transacción en la raíz de Realtime Database. Los
eventos incluyen identificadores, acción y fecha, pero no nombres, imágenes ni
contenido de la herramienta. El proceso backend publica la outbox en Firestore
`auditEvents` y elimina cada entrada solo después de confirmar la escritura;
reintentos tras un fallo son idempotentes. Tras encontrar la cola vacía espera
30 segundos antes de volver a comprobarla; mientras procesa entradas o reintenta
errores espera cinco segundos entre comprobaciones. Los tiempos se cuentan desde
que termina cada comprobación. Si una entrada
está dañada o entra en conflicto, se conserva y se registra el error. El
publicador sigue con las demás entradas del lote y recorre la cola por páginas
acotadas, volviendo al principio para reintentar las bloqueadas. Un fallo de
conexión interrumpe el lote y se reintenta; el cursor es local y se reinicia al
reiniciar el proceso. El orden de claves no es cronológico. Una comprobación
exitosa puede corresponder solo a una página y no demuestra que la cola entera
esté libre de entradas bloqueadas.

`AUDIT_REPAIRS_ENABLED=true` habilita experimentalmente la auditoría de altas,
ediciones y eliminaciones de reparaciones. El cambio y el evento se confirman
en la misma transacción; alta y edición comprueban de nuevo la herramienta y el
técnico dentro de ella. Los eventos incluyen identificadores, pero no nombres,
descripciones, costes ni observaciones.
Todos los procesos publicadores deben ejecutar una versión compatible con
`repair.*` antes de activar la bandera: los publicadores antiguos no reconocen
el nuevo campo `toolId` y conservarán esos eventos como inválidos.

`AUDIT_CATALOGS_ENABLED=true` habilita experimentalmente la auditoría de altas,
ediciones y eliminaciones de técnicos, ubicaciones, tipos de herramientas y
etiquetas. El cambio y el evento se confirman juntos; los eventos contienen
identificadores y acción, pero no nombres ni contenido. La creación de una
etiqueta duplicada devuelve la existente y una edición con nombre duplicado
devuelve conflicto, sin emitir eventos para esos casos. No habilitar antes de
validar las transacciones en Firebase y el aislamiento de entornos.

`AUDIT_TASK_BOARD_CATALOGS_ENABLED=true` habilita experimentalmente la auditoría
de creación, edición, ordenación y eliminación de columnas y de creación,
edición y eliminación de etiquetas del tablero. Los cambios y eventos se
confirman juntos en Realtime Database; los eventos no incluyen nombres ni
contenido. La bandera no cubre tareas, comentarios ni adjuntos del tablero.
Está desactivada por defecto y requiere validar el aislamiento de entornos y las
transacciones en Firebase antes de usarla.

`AUDIT_TASK_BOARD_TASKS_ENABLED=true` habilita experimentalmente la auditoría de
tareas, movimientos, comentarios y referencias de adjuntos del tablero. Los
cambios en RTDB y los eventos se confirman juntos; los eventos contienen solo
identificadores y acción, no títulos, comentarios, nombres ni URL de archivos.
Los nuevos eventos de comentarios y adjuntos incluyen el identificador de su
tarea para mostrarlos en el historial individual. Los eventos antiguos que no
lo contienen no pueden asociarse de forma fiable. Antes de habilitar esta versión,
actualizar todos los publicadores de outbox para aceptar `taskId` y desplegar el
índice de `auditEvents` por `taskId`, `action` y `occurredAt` incluido en
`firestore.monitoring.indexes.json`.
Para evitar carreras con la edición de columnas y etiquetas, todas las instancias
deben ejecutar esta versión y activar también `AUDIT_TASK_BOARD_CATALOGS_ENABLED`.
El backend rechaza el arranque si se activa la auditoría de tareas sin la de
catálogos del tablero.
No habilitar antes de validar Firebase y el aislamiento de entornos.

Storage no participa en la transacción. Al eliminar un adjunto o una tarea con
adjuntos bajo esta bandera, se elimina la referencia de la tarea y se guarda
su ruta en `retainedTaskBoardAttachments` junto con el cambio y el evento; el
archivo físico **se conserva**. No existe aún un proceso de conciliación o
eliminación de estos archivos. Si falla la confirmación después de una subida,
también se conserva el archivo y se registra su identificador para revisión:
el resultado de una transacción fallida puede ser ambiguo. Esto puede dejar
archivos huérfanos y consumo de Storage; no eliminarlos sin verificar referencias
y concurrencia.

`AUDIT_TODO_PROJECTS_ENABLED=true` habilita experimentalmente la auditoría de
creación, edición, archivo, restauración, eliminación y orden de proyectos,
así como de altas y bajas de miembros. Los eventos de miembros incluyen el ID
del proyecto y el del miembro, sin datos de perfil. El acceso del propietario,
las referencias y el evento se comprueban o escriben en la transacción. Los
alias de proyectos utilizan las mismas funciones. Las tareas, comentarios y
recordatorios manuales disponen de la bandera descrita más abajo; las
operaciones restantes y procesos automáticos aún pueden competir con estas
transacciones. Las secciones disponen de otra bandera independiente.

`AUDIT_TODO_SECTIONS_ENABLED=true` habilita experimentalmente la auditoría de
alta, edición, eliminación y ordenación de secciones. El acceso de propietario o
editor y las tareas existentes se comprueban dentro de la transacción; los
eventos solo contienen identificadores y acción, no nombres ni contenido.
Requiere `AUDIT_TODO_PROJECTS_ENABLED=true`: el backend rechaza el arranque si
se habilita sin la auditoría de proyectos. Al eliminar un proyecto, sus
secciones se eliminan junto con el evento del proyecto, sin eventos individuales.
Algunas operaciones y procesos automáticos de tareas aún no se han adaptado a
estas transacciones: no activar hasta completar esa integración y validar
concurrencia real.

`AUDIT_TODO_ITEMS_ENABLED=true` habilita experimentalmente la auditoría de
creación, duplicación, eliminación, edición, movimiento, finalización, reapertura, archivo, desarchivo, importancia, prioridad y ordenación
de tareas, además de alta, edición y eliminación de subtareas, comentarios y
recordatorios manuales, y alta y eliminación de adjuntos.
Las referencias a proyectos, secciones,
etiquetas y responsables se comprueban en la misma transacción que los cambios,
la actividad y el evento. La creación también guarda en ella la recurrencia
inicial. Los eventos solo contienen identificadores y acción, no títulos ni
contenido. La respuesta detallada se consulta después de la confirmación: si
esa lectura falla, la operación ya puede haberse guardado y auditado.
La edición confirma también los cambios de etiquetas, responsables, recurrencia
y reprogramación o cancelación de recordatorios junto con la actividad.
La finalización cancela recordatorios pendientes y confirma la siguiente
ocurrencia recurrente, sus relaciones y actividad en la misma transacción; el
evento identifica la tarea completada, no la ocurrencia generada. Repetir la
finalización no crea otra ocurrencia y puede reparar una ocurrencia inexistente
de una transacción anterior. La reparación no reconstruye relaciones que falten
en una ocurrencia ya existente.
Al archivar una tarea se cancelan en la transacción sus recordatorios pendientes
o en procesamiento; las actividades de subtareas también se guardan en ella.
La edición de comentarios exige ser el autor; su eliminación exige ser el autor
o el propietario de la tarea personal o proyecto. La actividad y el evento se
confirman junto con cada cambio.
En los recordatorios manuales se comprueban en la transacción el acceso, la
propiedad, el estado de la tarea y del recordatorio; los eventos no contienen
fechas programadas ni otros datos de contenido. El procesador automático aún
realiza sus propias escrituras y su entrega no está auditada: deben integrarse
y comprobarse las posibles carreras con modificaciones manuales.
Requiere `AUDIT_TODO_SECTIONS_ENABLED=true` y, por tanto,
`AUDIT_TODO_PROJECTS_ENABLED=true`; el backend rechaza una configuración
incompleta. La duplicación comprueba el origen y sus relaciones en la misma
transacción. La eliminación retira las referencias relacionadas y conserva los
adjuntos bajo `retainedTodoListAttachments`, al igual que la eliminación de un
adjunto individual. Storage no participa en la transacción: una subida cuya
confirmación falle puede dejar un archivo huérfano, que se conserva y registra
para revisión; no hay conciliación automática. Los adjuntos retirados tampoco se
eliminan automáticamente. La entrega automática de recordatorios no está
auditada; la lectura y marca de notificaciones son telemetría técnica, no
auditoría durable. No activar sin validar Firebase, concurrencia, los límites de
la raíz RTDB y el aislamiento de entornos.

El historial individual muestra los últimos 25 eventos publicados de la tarea,
incluidas nuevas operaciones de subtareas, comentarios, adjuntos y recordatorios.
Exige `tracing:app`, acceso a la tarea y al módulo si está habilitado; no permite
consultar una tarea eliminada. Eventos relacionados anteriores a la incorporación
del identificador de tarea no pueden asociarse de forma fiable. Las consultas de
monitorización con `monitoring:app` incluyen también eventos de proyectos,
miembros, secciones y etiquetas, con identificadores de recursos privados.
Antes del despliegue, actualizar **todos** los publicadores de outbox para
aceptar `taskId` y `sourceTaskId` y desplegar los índices de `taskId` y
`sourceTaskId` con `action` y `occurredAt` de
`firestore.monitoring.indexes.json`. Las trazas técnicas identifican rutas y
estado HTTP, no demuestran por sí solas un cambio confirmado.

`AUDIT_TODO_LABELS_ENABLED=true` habilita experimentalmente la auditoría de
alta, edición y eliminación de etiquetas de la lista de tareas. La propiedad y
la unicidad se comprueban en la transacción; la eliminación retira también las
relaciones de tareas. Los eventos contienen identificadores y acción, no
nombres ni colores. No activar hasta integrar las rutas restantes que modifican
estas relaciones y validar Firebase, las condiciones de carrera y el
aislamiento de entornos. Todas las instancias deben ejecutar código compatible.

`AUDIT_DRAWING_DOCUMENTS_ENABLED=true` habilita experimentalmente la auditoría
de alta, edición, archivo, restauración, eliminación y duplicación de documentos de dibujo.
El documento, sus índices iniciales y el evento de alta se confirman juntos;
el propietario se verifica en la transacción para el resto de operaciones. Los
eventos no contienen nombres, contenido ni enlaces. Versiones, recursos,
invitaciones y permisos aún no están auditados; las páginas
se controlan con la bandera independiente descrita a continuación.

`AUDIT_DRAWING_PAGES_ENABLED=true` habilita experimentalmente la auditoría de
alta, edición, eliminación, ordenación y duplicación de páginas y la restauración
explícita de versiones no colaborativas. El permiso de propietario o
editor, el límite de páginas y las referencias se verifican en la transacción
junto con el cambio y el evento. Los eventos no contienen nombres ni contenido;
la restauración colaborativa sigue sin estar disponible mediante este endpoint.

No habilitar estas banderas hasta completar y validar las operaciones
relacionadas, el aislamiento de entornos y las transacciones en Firebase. Todos
los publicadores deben actualizarse antes de activar la auditoría de proyectos:
las versiones antiguas no aceptan el campo `projectId` de eventos de miembros.

La auditoría experimental de cambios de permisos por rol se activa por separado
con `AUDIT_ROLES_ENABLED=true` (por defecto `false`). La modificación de
`authRoles` y su evento se escriben en la misma transacción; el evento registra
el actor, el rol y los identificadores de permisos efectivos antes y después,
como cadenas JSON ordenadas. No incluye nombres de usuarios, credenciales ni
datos del perfil. Si cambia un rol concurrentemente, el evento refleja el estado
previo de la transacción que finalmente se confirmó. La comprobación de permisos
obligatorios del rol administrador se mantiene.

La auditoría experimental de las acciones administrativas de usuarios se activa
con `AUDIT_ADMIN_USERS_ENABLED=true` (por defecto `false`). Cubre la creación,
edición y eliminación de usuarios, asignación de rol, cambio de estado,
restablecimiento administrativo de contraseña y actualización administrativa
del avatar. El cambio y el evento se confirman juntos en Realtime Database; los
eventos no contienen nombres, correos, contraseñas, hashes ni URL de imágenes.
Los cambios de rol y estado incluyen los valores anteriores y nuevos. Se
verifican dentro de la transacción la unicidad del correo, la existencia del rol,
el último administrador activo y la versión de sesión.

`AUDIT_SELF_USERS_ENABLED=true` habilita por separado la auditoría experimental
de edición del nombre propio, cambio de contraseña y avatar propio. La operación
y su evento se escriben en la misma transacción; solo se registran identificadores
y acción, nunca nombres, contraseñas, hashes ni URL. En esa fase se comprueba la
versión de sesión dentro de la transacción: si la cuenta se desactiva o cambia la
sesión durante la operación, se rechaza y se solicita iniciar sesión de nuevo.
`AUDIT_REGISTRATION_ENABLED=true` habilita experimentalmente la auditoría del
registro público y del avatar incluido en el alta. Si un paso posterior del
registro falla, la eliminación de compensación se audita como un evento
separado; si esa eliminación falla, queda el evento de alta y el error se
registra. El identificador de actor en el registro es el de la cuenta recién
creada, no una identidad autenticada previamente.

`AUDIT_PASSWORD_RECOVERY_ENABLED=true` habilita experimentalmente la auditoría
de recuperación de contraseña. El consumo del enlace, el cambio de contraseña,
la revocación por versión de sesión y el evento se confirman juntos en
Realtime Database. El identificador de actor es el de la cuenta recuperada y
representa el uso de un enlace válido, no una sesión autenticada. No se
almacenan en la auditoría ni el token, ni su hash, ni la contraseña.

El publicador se ejecuta cuando cualquiera de las dieciocho banderas está activa y
procesa toda la outbox, con independencia del tipo de evento. Al desactivar
las dieciocho banderas se detiene el publicador; las entradas pendientes permanecen en
Realtime Database y se reanudan al volver a habilitar al menos una bandera.
El panel consulta `GET /api/monitoring/audit-status`, protegido por
`monitoring:app` y auditado antes de leer la outbox. Muestra el número de
entradas pendientes hasta 100; si hay más, muestra «Al menos 100». La lectura
abarca la outbox compartida de la base, no un entorno concreto, mientras que el
estado y los fallos del publicador corresponden exclusivamente a la instancia
del backend que respondió. Una comprobación correcta puede encontrar la cola
vacía; no demuestra que todas las acciones estén auditadas ni que funcionen
otras instancias. Los contadores y fechas locales se reinician al reiniciar el
proceso. Una consulta fallida se muestra como error, no como cola vacía.
Una entrada aún pendiente en Realtime Database podría haberse publicado ya en
Firestore si falló la confirmación de su eliminación de la outbox.

Con `TELEMETRY_ENABLED=true`, las lecturas y búsquedas de almacenamiento del
taller y de cajas generan eventos de monitorización con ruta normalizada,
estado, duración, actor y correlación de la petición. No registran términos de
búsqueda ni identificadores de cajas en la ruta. Estos eventos usan la cola de
telemetría y pueden perderse: no constituyen una auditoría durable. La
instrumentación de lecturas es independiente de la auditoría de cambios.

`AUDIT_WORKSHOP_STORAGE_ENABLED=true` activa la auditoría
experimental para altas, ediciones y eliminaciones de estanterías, niveles,
organizadores, compartimentos, materiales y categorías, así como cambios de
referencia de imagen de material. `AUDIT_STORAGE_BOXES_ENABLED=true` habilita
por separado la auditoría de cajas, productos, referencias de imágenes y la
configuración de estantes. Cada cambio y evento se confirman juntos en la raíz
de Realtime Database. No cubren otros servicios como etiquetas. Con estas
opciones activas, las imágenes antiguas no se eliminan automáticamente. En
taller esto también se aplica con la auditoría desactivada: cada carga usa una
ruta única y se conservan las imágenes anteriores y las cargas fallidas o de
resultado incierto para su conciliación. El borrado genérico por URL tampoco
elimina imágenes de taller.

#### Conciliación manual de imágenes del taller

Storage conserva los objetos pendientes aunque falle una operación: no hay
borrado automático ni una cola de trabajos. El comando siguiente enumera hasta
100 objetos por página y cruza sus rutas y nombres con **una lectura completa de
la raíz RTDB**, sin escribir ni borrar:

```sh
npm run workshop-images:reconcile -- --preview --project PROYECTO --database URL_RTDB --bucket BUCKET
```

Los tres identificadores deben coincidir exactamente con `FIREBASE_PROJECT_ID`,
`FIREBASE_DATABASE_URL` y `FIREBASE_STORAGE_BUCKET` (sin `gs://` en el argumento
del bucket). Las credenciales de Firebase Admin deben permitir leer la raíz
RTDB y listar Storage. La salida contiene rutas y generaciones: protegerla como
datos operativos y guardar una copia para la revisión. Para la siguiente página
repetir el comando con `--page-token TOKEN`, usando `nextPageToken`. Los objetos
referenciados, con menos de siete días desde su creación o con metadatos no
válidos se marcan por separado. Un `candidate` **no demuestra** que esté libre:
la lectura no es atómica con Storage, la antigüedad es la de creación y no la
del último uso, y el análisis no cubre Firestore, otros proyectos, clientes,
copias ni referencias externas u ofuscadas.

Antes de eliminar, hacer copia verificable de los objetos y revisar cada
candidato y todas sus posibles referencias. Detener y mantener detenidos
**todos** los servicios, clientes y procesos que puedan escribir referencias
o modificar Storage, en todas las instancias y proyectos, hasta terminar la
operación. Si no puede garantizarse esto o descartarse una referencia externa,
**no borrar**. Tras la revisión, durante esa ventana de mantenimiento, se
puede eliminar un único objeto por ejecución:

```sh
npm run workshop-images:reconcile -- --delete --project PROYECTO --database URL_RTDB --bucket BUCKET --path RUTA_REVISADA --generation GENERACION_REVISADA --log REGISTRO_PRIVADO.jsonl --confirm-quiesced-no-external-references
```

El comando vuelve a leer RTDB, comprueba los siete días y usa una precondición
de generación de Storage. La confirmación es una declaración del operador:
el programa **no puede comprobar** que se hayan detenido los escritores ni
la ausencia de referencias externas. Un fallo de base o Storage cancela la
operación; si la respuesta de borrado es ambigua, conservar el resultado,
inspeccionar el objeto y repetir con la misma generación durante mantenimiento.
un objeto ya ausente devuelve `already_missing`; una generación distinta
requiere una nueva revisión. El archivo indicado por `--log` debe estar en un
disco persistente, sin permisos para grupo u otros y con el directorio ya
creado. Se añade y sincroniza una intención antes de borrar, y después el
resultado o error con el mismo identificador. Una intención sin resultado
requiere revisar el objeto y reanudar manualmente durante mantenimiento; el
archivo es local y no se replica automáticamente. Proteger y conservar este
registro, la salida y la decisión de revisión. El comando no cubre objetos de
cajas u otras rutas.

Las páginas de almacenamiento y el panel de monitorización permiten consultar
por separado los cambios publicados de cajas y taller con `monitoring:app`.
El taller admite páginas de 25, filtro opcional por entorno e historial por
identificador de elemento o categoría, incluso eliminados, con `tracing:app` y
acceso al módulo cuando está habilitado. Los eventos nuevos del taller incluyen
valores anteriores y nuevos de campos permitidos (incluidos nombres, descripciones
y notas, pero no rutas ni URL de imágenes); los textos mayores de 2048 caracteres
se truncan. El acceso a estos detalles requiere `app:access` y, si está activada
la autorización por módulos, `module:workshop-storage`. Revisar los permisos y
la política de retención antes del despliegue. Los eventos antiguos no contienen
esos detalles ni un entorno fiable.

El acceso al historial se audita en Firestore antes de leerlo. Los eventos
pendientes en la outbox, los anteriores a `auditScope` y los cambios con auditoría
desactivada pueden no aparecer; las lecturas usan telemetría no durable. El
filtro de entorno usa `NODE_ENV` (`production`, `test` o `development`), no
separa físicamente la base ni identifica eventos anteriores, y solo distingue
instancias con valores diferentes. Desplegar los índices `auditEvents` de
`firestore.monitoring.indexes.json` antes de usar los nuevos filtros o el historial
de categorías. Actualizar todos los publicadores de outbox para que acepten los
nuevos campos; las versiones anteriores no pueden publicar esas entradas.
El índice de historial utiliza la colección `auditEvents`, `auditScope`
ascendente y `occurredAt` descendente; Firestore añade `__name__` descendente.
Debe estar habilitado en el proyecto utilizado por el backend, no solo definido
en el archivo local.

Esta opción mantiene las rutas actuales, pero cada transacción afecta a la raíz
completa y puede entrar en conflicto con escrituras de otras funcionalidades.
La implementación rechaza cambios auditados cuando la raíz serializada supera
8 MiB, antes y después del cambio; la acumulación de la outbox también consume
espacio. Firebase limita a 16 MB una solicitud de escritura desde los SDK.
**No activar en producción** sin verificar el tamaño real, las reglas y permisos,
la carga, los límites y la recuperación mediante emuladores y pruebas de
concurrencia. Storage y Realtime Database no comparten transacciones: la subida
o eliminación física de imágenes puede fallar por separado; la conciliación de
taller requiere el procedimiento manual anterior. Tampoco se ha probado esta
fase contra Firebase real.

La ruta `/monitorizacion` requiere el permiso `monitoring:app`, verificado también
en `GET /api/monitoring/overview`. El catálogo incorpora los permisos nuevos al
iniciar el backend sin modificar permisos de roles existentes: un administrador
debe asignar explícitamente `monitoring:app` al rol deseado y el usuario debe
volver a consultar su perfil. Cada consulta escribe primero un evento durable de
acceso en `auditEvents`; si la auditoría falla, no se entregan datos. Firestore
debe estar habilitado y las credenciales de servidor deben poder leer eventos y
escribir la auditoría. Cada actualización genera un acceso auditado. La interfaz
muestra hasta 25 eventos de la última hora, 24 horas o 7 días y la salud del
recolector de la instancia que responde, no la del conjunto de instancias.
Las métricas y estados sin fuente aparecen como «Sin datos».
En Tablero, Inventario y Reparaciones, `tracing:app` permite consultar hasta
25 cambios publicados de una herramienta y sus reparaciones. La API
`GET /api/tracing/tools/:toolId/history` audita el acceso antes de leer y
requiere los índices de `auditEvents` por `targetId` o `toolId`, `action` y
`occurredAt` incluidos en `firestore.monitoring.indexes.json`. Los datos
proceden de la base compartida y no identifican el entorno; el historial puede
omitir cambios anteriores, pendientes o hechos mientras la auditoría estaba
desactivada. No activar las auditorías experimentales sin las validaciones
documentadas. El acceso a trazas técnicas continúa requiriendo `monitoring:app`.
Las operaciones de escritura de herramientas y reparaciones emiten eventos
volátiles `tools.*.completed` con respuesta HTTP, ruta normalizada y trace ID,
sin contenido ni identificador de herramienta. No permiten vincular trazas
automáticamente a una herramienta y no sustituyen a la auditoría.
La búsqueda local emite `frontend.tools.search.completed` después de un segundo
sin cambios; no registra el texto, resultados, ruta ni identificador de herramienta.
Estas señales de búsqueda también son telemetría potencialmente descartable.
Monitorización incluye consultas de auditoría por ámbitos de herramientas,
listas de tareas, tareas, dibujo, catálogos y usuarios/roles mediante
`GET /api/monitoring/audit-history/:scope`. Requieren `monitoring:app`, registran
el acceso antes de leer y muestran hasta 25 eventos publicados por ámbito. El
acceso es global e incluye identificadores y actores de tareas y dibujos privados.
El historial de usuarios y roles incluye perfiles y excepciones. El resultado
confirmado se muestra cuando está presente; los valores anteriores y nuevos de
permisos, roles y estados solo se devuelven a quienes poseen `users:manage` y
`roles:manage`, además de `monitoring:app`. Si un cambio incluye permisos que el
gestor no posee, sus detalles se omiten. Los eventos anteriores pueden no
contener esos detalles. La telemetría `api.action.completed` indica que la
solicitud terminó, no que se guardara: consulta su código HTTP.
Se necesita desplegar el índice de `auditEvents` por `action` y `occurredAt`.
Las vistas derivadas y preferencias locales no generan auditoría propia; las
exportaciones de reportes tampoco están auditadas actualmente.
En Categorías el seguimiento corresponde a herramientas, no a una entidad de
categoría. En Lista de tareas y Tareas, el panel Seguimiento de tareas permite
seleccionar una tarea y consultar su auditoría, adicional a la actividad existente.
En Tareas el selector incluye solo las tareas cargadas en la vista actual según sus
filtros y paginación. Los endpoints
`GET /api/tracing/tasks/{board,todo}/:taskId/history` requieren `tracing:app`,
registran el acceso antes de consultar y usan el índice existente de `targetId`,
`action` y `occurredAt`, además de los índices de lista de tareas indicados
arriba. En el tablero, `tracing:app` permite consultar cualquier tarea, incluso
una eliminada introduciendo su identificador; en la lista se comprueba también
el acceso actual a la tarea. Los eventos nuevos del tablero vinculan comentarios
y adjuntos con su tarea; los de la lista vinculan subtareas, comentarios,
adjuntos y recordatorios. Los eventos anteriores pueden carecer de ese vínculo. Los registros no
incluyen contenido. Muestran como máximo 25 acciones publicadas y comparten las
limitaciones de auditoría experimental, registros pendientes y entornos
indicadas arriba.
Las operaciones HTTP de ambos módulos emiten `task_board.operation.completed` y
`todo.operation.completed` con método, ruta normalizada, estado y correlación;
no contienen identificadores de tareas, contenido ni términos de búsqueda.
Son telemetría volátil y las trazas técnicas requieren `monitoring:app`.
La sección de actividad identifica las consultas de almacenamiento instrumentadas
que estén entre esos 25 eventos, con su respuesta HTTP. No representa todos los
cambios ni sustituye la auditoría durable: la telemetría puede perderse.

La tarjeta «Usuarios activos» cuenta usuarios únicos que han generado una señal
de interacción en la ventana configurada por
`MONITORING_ACTIVE_USERS_WINDOW_MINUTES` (5 minutos por defecto; entero de 1 a
1440). La ventana es independiente del periodo seleccionado en el resumen.
El navegador envía señales para pulsaciones, teclas y rueda de desplazamiento
de eventos fiables en una pestaña visible con sesión conocida, no por simples
peticiones automáticas ni conexiones WebSocket. La señal se limita a una cada
60 segundos por pestaña, con un último envío si hubo interacción durante ese
intervalo. Esto reduce las escrituras, pero puede retrasar hasta un minuto el
registro de una interacción. Una sesión cerrada o revocada puede seguir
contándose hasta que expire su última señal. Es una estimación de actividad
registrada, no una prueba de presencia humana: clientes antiguos, fallos de red, sesiones inválidas,
límites de peticiones o falta de permiso `app:access` pueden omitir actividad.

La señal exige telemetría habilitada en frontend y backend, sesión y CSRF, y
escribe un documento por usuario y entorno en `monitoringActiveUsers`. Su ID es
un hash del entorno y el identificador interno; no se guardan nombres ni detalles
de la interacción. El backend usa la marca temporal de Firestore para contar
documentos dentro de la ventana y devuelve solo el agregado a quienes tengan
`monitoring:app`. La lectura y las escrituras tienen coste; no representan una
auditoría. Configura el TTL de Firestore sobre `expiresAt` (retención de dos días),
restringe el acceso directo a la colección y despliega el índice de
`monitoringActiveUsers` de `firestore.monitoring.indexes.json`. El TTL es
eventual, por lo que la consulta filtra siempre por fecha. Si falla el recuento
se registra el error y la tarjeta muestra «Sin datos», sin bloquear el resto del
resumen. Un cero significa que no se registraron señales, no que nadie usara la
aplicación. Habilitar o cambiar la ventana requiere configurar cada instancia del
backend de manera consistente.

La sección de logs permite buscar por intervalo, servicio, nivel, nombre exacto
de evento y `traceId`. La API `GET /api/monitoring/events` exige `from` y `to`
UTC ISO-8601, limita el intervalo a siete días y devuelve hasta 25 resultados y
un cursor para la siguiente página. El panel admite fechas opcionales en la hora
local del navegador, convertidas a UTC, y permite avanzar y retroceder entre
páginas y limpiar los filtros. Sin fechas usa el periodo y la fecha de generación
del resumen; al actualizar el panel se descartan los resultados de la búsqueda
anterior. Filtra por el entorno del servidor, requiere
`monitoring:app` y registra el acceso en `auditEvents` antes de leer. No ofrece
búsqueda de texto libre ni filtros por usuario o ruta en esta fase. El cursor
identifica el último evento de la página y solo es válido con los mismos filtros
y fechas; si ese documento se elimina por TTL se debe iniciar una nueva búsqueda.
`GET /api/monitoring/traces/:traceId` utiliza el mismo rango y paginación para
consultar una traza concreta, y también audita el acceso. El botón «Ver traza»
consulta todos sus eventos en el intervalo activo, sin aplicar los demás filtros;
la secuencia se presenta en orden descendente de recepción, no como árbol de spans.
Desde actividad reciente se utiliza el intervalo del resumen. El panel muestra
los filtros realmente aplicados a los resultados y permite volver a la página
anterior de eventos sin repetir la consulta; los cambios en el formulario solo
se aplican al buscar de nuevo.

`GET /api/monitoring/metrics` requiere `from` y `to` en el mismo formato UTC,
un intervalo entre un minuto y siete días, `interval=1m|1h` y una de las parejas
`service=backend&metric=http_requests` o
`service=websocket&metric=websocket_activity`. Devuelve solo minutos completos;
los grupos horarios en los extremos pueden ser parciales. La ausencia de
intervalos no implica cero actividad. `GET /api/monitoring/services` devuelve
las señales recientes de backend y WebSocket; frontend y almacenamiento son
`null` porque no se ha medido su disponibilidad. Ambos endpoints exigen
`monitoring:app` y registran el acceso antes de consultar Firestore.
El panel permite consultar ambas métricas históricas por fechas locales y
resolución de un minuto o una hora; muestra los intervalos devueltos y conserva
los huecos como ausencia de datos. Las gráficas muestran peticiones y errores,
latencia media, o aperturas, cierres y actualizaciones WebSocket; las tablas
mantienen los valores numéricos. Para evitar sobrecargar el navegador, las
gráficas admiten hasta 1500 intervalos: por encima de ese límite permanece
disponible la tabla completa y se recomienda reducir el rango o usar resolución
horaria. La consulta de servicios se solicita de forma
independiente y muestra las señales recientes, sin interpretar un heartbeat como
garantía de disponibilidad. Cada consulta queda auditada y un fallo se presenta
explícitamente sin sustituirlo por datos vacíos.

Las consultas necesitan los índices compuestos de
`firestore.monitoring.indexes.json`. Incorpóralos a la configuración de índices
de Firestore del proyecto y despliega esa configuración con Firebase CLI antes
de usar los filtros; combinar con cualquier configuración de índices existente,
no sustituirla sin revisarla. La creación de índices puede tardar varios minutos.
La consulta inicial necesita un índice de `monitoringEvents` con
`environment` ascendente y `receivedAt` descendente (Firestore añade
`__name__` descendente). Si Firestore devuelve un enlace para crearlo, ábrelo
con una cuenta autorizada en el proyecto correcto, confirma la creación y espera
a que el índice esté habilitado. Crear solo ese índice permite superar el primer
error, pero las búsquedas y consultas de métricas o heartbeats pueden necesitar
los demás índices del archivo. Para el resumen también se necesitan los índices
de `monitoringMetricBuckets` (`environment`, `metricName`, `service` e
`intervalStart`, todos ascendentes) y `monitoringInstances` (`environment`
ascendente y `heartbeatAt` descendente). Cada uno debe estar habilitado en el
proyecto al que apunta el backend. Un índice ausente o en construcción devuelve
`503 MONITORING_INDEX_UNAVAILABLE`, sin exponer enlaces ni detalles internos
al navegador; el servidor conserva el error original en sus registros.

Con telemetría habilitada en cada proceso, el backend y el servidor WebSocket
publican un heartbeat en `monitoringInstances` al comenzar a escuchar y después
cada 60 segundos, con timestamp asignado por Firestore. El panel considera
recientes las señales de los últimos 120 segundos; una señal reciente solo
indica que una instancia pudo escribir en Firestore, no que el servicio esté
disponible para usuarios. Una señal antigua o ausente tampoco demuestra por sí
sola que el servicio esté caído; un envío fallido deja menos margen antes de que
la señal se considere antigua. Se muestra la última señal de las instancias
consultadas en las últimas 48 horas, separadas por entorno; la consulta falla
explícitamente si supera 500 documentos en lugar de devolver un conteo parcial.
La salud del heartbeat en el recolector corresponde solo a la instancia que
responde. Configura el TTL de Firestore en `expiresAt` para
`monitoringInstances` (retención asignada de 48 horas) y conserva el índice
de campo único para `heartbeatAt`. La expiración TTL es eventual.

Cada proceso backend y WebSocket con telemetría habilitada toma muestras locales
de recursos junto al heartbeat y publica la última muestra disponible en su
documento `monitoringInstances`. El resumen muestra las instancias con señal
reciente del entorno actual, no las instancias que han dejado de enviar señales.
La CPU es el tiempo de CPU del proceso entre dos muestras dividido por el tiempo
transcurrido: 100 % equivale a un núcleo y puede superar 100 %. La primera
muestra no tiene CPU. La memoria es RSS del proceso en MiB, no un porcentaje
del límite del contenedor ni memoria del host.

El disco es la capacidad del sistema de archivos que contiene `/` en cada
instancia, no Firebase Storage. Puede ser efímero o compartido entre procesos;
no se suman los valores. Se muestran espacio usado, espacio disponible para el
proceso y capacidad total, calculados con `statfs`. El espacio reservado puede
explicar que usado más disponible sea menor que el total. La lectura del disco
es asíncrona y no bloquea el heartbeat; un fallo se registra en el servidor y
se muestra como «Sin datos». Las muestras con más de 120 segundos, fechas
futuras o formato inválido no se muestran; una diferencia de reloj entre
instancias puede hacer que falten datos. Estas cifras son instantáneas y no
constituyen un histórico ni una garantía de disponibilidad.

El backend agrega por minuto y por instancia las peticiones HTTP completadas
(exceptuadas las rutas de telemetría y monitorización), sus respuestas 5xx y
duraciones. Los intervalos cerrados se almacenan en `monitoringMetricBuckets`;
el panel suma las instancias del entorno actual y representa la latencia media.
Solo se incluyen minutos completos dentro del intervalo seleccionado: los datos
del minuto en curso no aparecen hasta cerrarse. La ausencia de una muestra no se
interpreta como disponibilidad ni como cero peticiones. El p95 y el p99 se muestran como
rangos estimados a partir del histograma, no como mediciones exactas. Los
recuentos no representan usuarios y los errores 4xx no se cuentan como 5xx.

Las métricas utilizan memoria acotada y reintentos limitados, por lo que pueden
perderse en reinicios o ante fallos prolongados; el panel muestra los descartes
de la instancia que responde. Cada consulta limita la lectura a 25.000 intervalos
y devuelve un error explícito si se supera ese límite, sin mostrar sumas
incompletas. Configura la política TTL de Firestore en `expiresAt` también para
`monitoringMetricBuckets` (retención asignada de 90 días). El campo `intervalStart`
debe conservar su índice de campo único. El almacenamiento y costes de Firestore
dependen del tráfico y número de instancias.

Al activarla, `POST /api/telemetry/events` requiere sesión, `app:access` y CSRF,
acepta lotes JSON de hasta 50 eventos y 64 KiB, y limita las solicitudes por
usuario y proceso. La respuesta `202` indica únicamente la aceptación en la cola
local volátil, no la persistencia en Firestore. La cola prioriza WARN y ERROR,
tiene capacidad y reintentos limitados y puede perder datos al reiniciar. Este
primer recolector acepta únicamente los nombres del catálogo de frontend y los
campos `schemaVersion`, `eventId`, `occurredAt`, `eventName`, `traceId` y
`durationMs`; no acepta atributos ni datos personales arbitrarios.

El cliente Angular dispone de captura experimental de errores globales,
fallos HTTP y navegación, desactivada por defecto con `telemetryEnabled: false`
en sus archivos de entorno. Para probarla hay que habilitarla en el entorno
correspondiente, reconstruir el frontend y habilitar también `TELEMETRY_ENABLED`
en el backend. El navegador necesita un contexto seguro para generar UUID.
Los eventos se generan únicamente con una sesión conocida; no incluyen la URL,
el mensaje o stack del error, cuerpos ni credenciales. Las peticiones a la API
reciben un `X-Trace-Id` independiente, pero el endpoint de telemetría y los
orígenes externos quedan excluidos.

El cliente usa un búfer limitado a 200 eventos, envía hasta 25 cada cinco
segundos o al alcanzar ese tamaño y conserva primero los errores bajo presión.
Reintenta hasta tres veces con espera creciente; un cambio de usuario descarta
el búfer anterior. Al ocultarse o cerrarse la página intenta enviar lo pendiente
con `fetch` y `keepalive` solo si el token CSRF ya está disponible; ese envío no
está garantizado. Los eventos rechazados por el servidor no se reintentan
individualmente porque la respuesta solo informa de cantidades. El cierre
brusco o los fallos prolongados pueden perder datos.

El proceso de colaboración WebSocket usa su propia cola y worker cuando
`TELEMETRY_ENABLED=true` está configurado en ese proceso. Registra aperturas y
cierres de conexiones colaborativas, fallos de autenticación y errores al cargar
o guardar documentos. Cada conexión recibe un identificador aleatorio para
relacionar apertura y cierre; no se registran usuarios, salas, tokens, mensajes
ni contenido de los dibujos. Los eventos son volátiles hasta su escritura y
pueden perderse en reinicios o fallos de Firestore. Por cada minuto con
actividad, se guardan por instancia contadores de aperturas, cierres y
actualizaciones recibidas en `monitoringMetricBuckets`; no se almacenan los
mensajes. El panel suma los intervalos cerrados del entorno seleccionado,
pero los huecos no demuestran inactividad y los recuentos pueden ser
incompletos por reinicios, desbordamientos o fallos de escritura. Cada heartbeat del
proceso informa también de la salud de su agregador; el panel solo suma datos
de instancias recientes y señala cuando falta esa información. No puede informar
de pérdidas de procesos que ya no envían señales. Cada heartbeat del
proceso WebSocket incluye el número actual de conexiones colaborativas lógicas
(una conexión a una sala, no usuarios únicos ni necesariamente sockets físicos)
y contadores acumulados de aperturas, cierres y actualizaciones recibidas desde
el inicio del proceso. No se contabilizan todos los mensajes del protocolo.
El panel suma conexiones únicamente de instancias con señal reciente; excluye
instancias sin señal y la cifra puede ser parcial o tener hasta 120 segundos de
antigüedad. Si una instancia reciente no informa el dato, se muestra «Sin datos».
No representa disponibilidad ni garantiza que no existan otras instancias.

Con telemetría habilitada, el middleware HTTP asigna `x-trace-id` y `x-request-id`
y encola las respuestas 5xx con método, ruta declarada sin parámetros concretos,
estado y duración; no registra cuerpos ni cadenas de consulta. Las rutas de
ingesta y monitorización están excluidas para evitar recursión. Las respuestas
correctas se incluyen en las métricas agregadas, sin guardar un evento por cada petición.

La escritura usa Firebase Admin y la base de datos Firestore predeterminada del
proyecto. Requiere que Firestore y los permisos IAM estén configurados; antes de
habilitarla se deben denegar accesos directos de clientes a las colecciones de
monitorización y configurar la política TTL de Firestore en `expiresAt` para
`monitoringEvents`. El código asigna 14 días a DEBUG/INFO y 30 a WARN/ERROR, pero
Firestore no aplica TTL automáticamente sin dicha configuración. Los ajustes
`TELEMETRY_QUEUE_MAX_ITEMS`, `TELEMETRY_BATCH_MAX_ITEMS`,
`TELEMETRY_FLUSH_INTERVAL_MS`, `TELEMETRY_RETRY_MAX_ATTEMPTS` y
`TELEMETRY_RETRY_BASE_DELAY_MS` controlan el recolector.

`TELEMETRY_SAMPLE_DEBUG` y `TELEMETRY_SAMPLE_INFO` (0 a 1, por defecto 1 = sin
muestreo) conservan esa proporción de eventos DEBUG/INFO. Un `traceId` se
conserva o se descarta entero, por lo que las trazas muestreadas no quedan
incompletas; sin `traceId` el muestreo es aleatorio. WARN y ERROR **nunca** se
muestrean, ni las métricas agregadas ni la auditoría durable. Un valor no válido
equivale a 1. Los eventos muestreados se cuentan en `sampledOutByLevel` del
recolector y no figuran como descartados por saturación. Al muestrear, los
recuentos de eventos INFO/DEBUG dejan de ser exactos.

### Línea base de lecturas y escrituras (`GET /api/monitoring/baseline`)

Mide, por proceso y en memoria, cuántas operaciones hace el backend sobre
Realtime Database y Firestore, para decidir qué cachear antes de tocar nada.
Requiere permiso `monitoring:app` y se audita como `monitoring.baseline.accessed`.
Devuelve `operations` (fuente, recurso, lectura/escritura, colección/ítem,
recuento, errores, documentos, tiempo medio/máximo y lecturas repetidas en menos
de 5 s) y `requests` (por método y ruta normalizada: lecturas y escrituras por
petición). Solo se guardan nombres fijos de colección, nunca ids, valores ni
rutas completas; el máximo es de 300 claves por tabla. Se desactiva con
`TELEMETRY_BASELINE=false`.

Límites: los contadores se reinician al reiniciar el proceso y son por instancia;
las lecturas del proceso WebSocket no se miden; no se cuentan oyentes
(`onSnapshot`); RTDB no informa de los bytes o nodos leídos (cada `get` cuenta 1);
las escrituras de la propia telemetría a Firestore aparecen en la tabla.

### Caché en memoria (configuración)

`src/cache/` contiene el `CacheService` (TTL, límite LRU, single-flight e
invalidación segura durante cargas), la configuración y las claves. Ya se
usa en las lecturas de `toolService` (colección base `tools:list:all` y detalle
`tools:detail:<id>`; las escrituras invalidan tras terminar, también si fallan, y
las comprobaciones previas a escribir leen siempre de Firebase). También en
`workshopStorageService.findAll` (una lectura del nodo padre `workshopStorage`
obtiene una instantánea común `workshop:all` de las cinco colecciones;
`searchMaterials` busca en memoria sobre ella). La lectura requiere permisos de
lectura RTDB sobre el nodo padre, no solo sobre sus hijos, y también descarga
cualquier otro dato que exista bajo ese nodo. Verifica las reglas desplegadas
antes de actualizar; si la lectura falla se comunica el error y no se devuelve
una instantánea parcial. Cualquier escritura
invalida el prefijo `workshop:`. Los catálogos (`tags`, `locations`, `technicians`, `toolTypes`) cachean solo su
listado (`catalog:<nombre>`); `findById` y las comprobaciones previas a escribir
leen siempre de Firebase. Las categorías de material no se cachean. La caché es por proceso: con varias
instancias cada una tiene la suya. Variables (los valores no válidos o fuera de
rango se sustituyen por el valor por defecto):

| Variable | Por defecto | Rango |
| --- | --- | --- |
| `CACHE_ENABLED` | `true` (solo `false` la desactiva) | |
| `CACHE_MAX_ENTRIES` | 500 | 1–10000 |
| `CACHE_TTL_TOOLS_MS` | 30000 | 1000–600000 |
| `CACHE_TTL_WORKSHOP_MS` | 30000 | 1000–600000 |
| `CACHE_TTL_CATALOGS_MS` | 60000 | 1000–600000 |

Las claves llevan prefijo por dominio (`tools:`, `workshop:`, `catalog:`); los
filtros se normalizan y se resumen con un hash, de modo que el texto de búsqueda
no aparece en la clave. Esta caché compartida no contiene autenticación, permisos
ni auditoría.
El límite de entradas no limita su tamaño en bytes. Además, con la caché activa,
se admiten hasta 500 cargas simultáneas por proceso, incluso si se
invalidan mientras siguen en curso. Las solicitudes que comparten una carga
siguen agrupándose; al alcanzar el límite, una carga nueva responde con 503.
Las estadísticas incluyen cargas activas y rechazos por saturación. Con
`CACHE_ENABLED=false` no se aplica este límite.

### Autenticación y usuarios

Las cuentas de la aplicación usan credenciales propias, verificadas por la API; no se usa Firebase Authentication ni inicio de sesión de Google para identificar a los usuarios. Los perfiles y hashes de contraseña (scrypt con salt aleatorio) están en `authUsers`; los roles y permisos en `authRoles` y `authPermissions`; las sesiones y los tokens de recuperación se guardan como hashes en `authSessions` y `authPasswordResets`. No se añade una base SQL ni se modifica el almacenamiento de herramientas/taller. La carga existente de imágenes puede usar una identidad anónima de Firebase Storage según la configuración del bucket.

El servidor verifica sesiones opacas mediante una cookie `HttpOnly`, con expiración y revocación al cambiar contraseña o estado, y protege las solicitudes de escritura con un token CSRF de doble envío. Las rutas de inventario existentes requieren una sesión válida y el permiso `app:access`. Las rutas de administración requieren los permisos correspondientes.

La protección HTTP por módulos se habilita con `MODULE_PERMISSIONS_ENABLED=true`
y requiere también `SECURE_ADMIN_ENABLED=true`; ambas opciones están desactivadas
por defecto. El servidor rechaza la primera sin la segunda. La autenticación calcula
los permisos efectivos aplicando `allow` o `deny` sobre
el permiso heredado del rol; la ausencia de excepción conserva el valor heredado.
Un rol inexistente o inactivo no permite iniciar ni mantener una sesión.
El catálogo está disponible para usuarios autenticados en `GET /api/auth/modules`.
Las rutas de negocio comprueban los permisos efectivos y ofrecen proyecciones
específicas para los datos compartidos. Las rutas administrativas de perfiles y
excepciones requieren ambas opciones. Los cambios de excepciones escriben
`user.permissions.updated` en la misma transacción.
La asignación segura de roles también revalida la sesión y los permisos
del gestor dentro de la transacción, impide cambios propios y roles inactivos,
protege los administradores y audita el cambio.
Con `SECURE_ADMIN_ENABLED=true`, los endpoints administrativos existentes de
alta, edición, cambio de rol o estado, contraseña, imagen, eliminación y permisos
heredados usan las operaciones transaccionales seguras. La sesión y la delegación
se comprueban dentro de la transacción, que guarda también la auditoría; el worker
se inicia automáticamente. Los cambios de estado y contraseña revocan sesiones
mediante su versión. El gestor debe tener `app:access`, `users:manage` y
`roles:manage`; la cuenta propia se modifica desde Mi perfil. Los eventos no
incluyen contraseñas, hashes, nombres, correos ni URL de imágenes.
La limpieza de imágenes ocurre después de confirmar la transacción. Si se pierde
la respuesta de un cambio de imagen, se conserva la imagen subida para evitar
borrar una imagen que podría estar en uso; puede requerir limpieza posterior en
Storage. Si falla la eliminación posterior se registra un aviso. Antes de activar
la opción, despliega en todos los publicadores una versión compatible con sus
eventos y comprueba el límite de 8 MiB de la raíz de RTDB y el funcionamiento
del worker. Por defecto está desactivada: con ella desactivada siguen vigentes
los endpoints anteriores y sus limitaciones de seguridad.
En estas operaciones y en la gestión interna de perfiles,
asignaciones y excepciones, un gestor solo puede administrar o conceder permisos
que posee efectivamente, después de sus propias excepciones. También se comprueban
los permisos efectivos anteriores y posteriores de los usuarios afectados,
incluidos los inactivos. Esta política solo se aplica a los endpoints existentes
con `SECURE_ADMIN_ENABLED=true`.
Las operaciones de perfiles permiten crear, duplicar, editar, activar y
desactivar roles. También permiten eliminar roles inactivos sin usuarios
asignados, incluidos usuarios inactivos. Desactivar también requiere que no
haya usuarios asignados. Las operaciones generan auditoría transaccional
`role.profile.created`, `role.profile.updated`, `role.profile.deactivated`,
`role.profile.activated` y `role.profile.deleted`.
Estas operaciones revalidan la sesión y los permisos del administrador dentro de
la transacción, impiden modificar el propio rol y desactivar o eliminar los roles
predeterminados `admin` y `user`, e invalidan la caché local. La activación
comprueba también los permisos efectivos de cualquier usuario asignado.
Los eventos confirmados de perfiles, permisos de rol, asignaciones y excepciones
incluyen `result: "success"` y los valores anteriores y posteriores de permisos,
rol o estado, según la operación; el alta administrativa también registra el rol
inicial. No registran nombres ni descripciones. Los
eventos antiguos sin ese campo siguen siendo válidos. Los intentos denegados no
generan eventos transaccionales: cuando está habilitada la telemetría se recogen
como `auth.access.denied`, con límites y sin garantía de auditoría durable.
`POST /api/admin/roles/:roleId/activate` activa un perfil y
`DELETE /api/admin/roles/:roleId` elimina uno inactivo; ambas operaciones
requieren sesión, permisos de gestión y CSRF.
Antes de habilitar o utilizar estas operaciones, todos los procesos
publicadores deben aceptar estos eventos, el worker debe estar activo y deben
asegurarse los flujos administrativos existentes. El endpoint actual de permisos
por rol conserva las entradas de módulos que no administra. Las operaciones usan la
transacción de raíz de la outbox y su límite de 8 MiB.
Los publicadores anteriores rechazan el nuevo campo `result`: durante la
actualización detén las escrituras administrativas y la migración, despliega esta
versión en todos los publicadores y procesos backend, verifica el worker y
reanuda las escrituras. No se deben ejecutar versiones antiguas junto a escritores
que generen el nuevo formato.
El servidor WebSocket de dibujo mantiene únicamente sus comprobaciones actuales
de sesión y acceso al documento; no aplica permisos de módulo. Una revocación del
módulo no cierra por sí sola las conexiones colaborativas existentes.
La planificación de migración de roles es solo una función sin efectos sobre la
base: conserva permisos explícitos, omite perfiles ya configurados explícitamente
y no concede monitorización ni administración.
`npm run permissions:preview` lee roles y usuarios y muestra únicamente totales,
roles y permisos que se añadirían; no escribe ni muestra datos personales. Las dos
lecturas no son una instantánea atómica. El recuento de administradores tiene en
cuenta roles inactivos y excepciones individuales. `fullAccessAdminsAfterMigration`
indica cuántos usuarios activos con rol `admin` conservarían todos los permisos,
incluidos monitorización y trazabilidad, después de aplicar el plan. La migración
se bloquea si el recuento es cero; revisa y corrige explícitamente los permisos o
excepciones antes de continuar. No se eliminan denegaciones ni se conceden permisos
administrativos automáticamente. Si falta acceso para el rol `admin`, el operador
puede revisar `npm run permissions:preview -- --grant-admin-permissions`; ese plan
añade al rol `admin` los permisos ausentes, afectando a todos sus usuarios, sin
sobrescribir denegaciones explícitas ni excepciones. Tras revisar la ampliación y
la copia de seguridad, `npm run permissions:apply -- --apply --grant-admin-permissions`
confirma expresamente el mismo plan. Si aún no hay un administrador efectivo
completo, la operación se bloquea y las denegaciones deben revisarse por separado.
Tras revisar el resultado y
verificar que todos los publicadores de la outbox admiten `role.profile.updated`
y que el worker está activo, `npm run permissions:apply -- --apply` aplica la
migración por rol mediante transacciones auditadas. Antes de cada cambio valida
de nuevo usuarios, roles y la existencia de un administrador efectivo. Si se
interrumpe, se puede ejecutar otra vez: conserva valores explícitos y no duplica
los eventos de roles ya migrados. La transacción sigue limitada a 8 MiB en la
raíz de RTDB; el comando no habilita la protección de rutas por módulo.

Para desplegar la protección:

1. Haz una copia de seguridad y revisa `npm run permissions:preview`. Corrige
   roles inexistentes y verifica que existe un gestor activo. Los perfiles
   configurados explícitamente y las denegaciones existentes se conservan.
2. Despliega primero versiones compatibles de todos los publicadores de la
   outbox, comprueba el worker de auditoría y que la raíz RTDB y las operaciones
   quedan por debajo del límite de 8 MiB.
3. Ejecuta `npm run permissions:apply -- --apply` contra el entorno previsto.
   Si se interrumpe, revisa el resultado y vuelve a ejecutarlo.
4. Despliega el frontend compatible y reinicia coordinadamente las instancias
   backend con `SECURE_ADMIN_ENABLED=true` y `MODULE_PERMISSIONS_ENABLED=true`.
   Comprueba las sesiones, perfiles y permisos efectivos antes de dar acceso.

Las pruebas integradas opcionales usan exclusivamente los emuladores locales,
un proyecto `demo-module-permissions` y datos ficticios. Requieren Java y el CLI
de Firebase; las reglas permisivas incluidas son solo para esas pruebas:

```sh
GCLOUD_PROJECT=demo-module-permissions npx firebase-tools emulators:exec \
  --project demo-module-permissions --config test/fixtures/firebase-emulator.json \
  --only database,firestore \
  'RUN_MODULE_EMULATOR_TEST=true node --test test/auth/modulePermissionsEmulator.test.js'
```

La autenticación usa una caché en memoria independiente por proceso, limitada a
500 sesiones y 30 segundos desde el inicio de su validación, sin superar la
caducidad de la sesión. La clave es el hash del token; no se guardan tokens en
claro ni resultados inválidos. Las validaciones simultáneas de la misma sesión
comparten la lectura cuando hay capacidad. El cierre de sesión invalida la caché
local; las demás instancias no reciben esa invalidación. Una revocación o un
cambio de contraseña, estado, rol o permisos puede tardar hasta 30 segundos en
reflejarse en otras instancias, incluso en rutas de administración y monitorización.
Los cambios propios de nombre, avatar o contraseña, la recuperación de contraseña
y los cambios seguros de usuarios y roles invalidan toda la caché de autenticación
del proceso que los tramita, incluso ante fallos ambiguos; las siguientes
peticiones de sus otras sesiones tendrán que volver a validar en Firebase. Los cambios
heredados de rol y de permisos por rol también invalidan la caché local,
pero no la de otras instancias. Las peticiones
ya en curso pueden terminar después. Un fallo de base de datos en una nueva
validación se comunica como error, sin reutilizar una entrada caducada.
Con permisos por módulo, cada pestaña visible vuelve a consultar su sesión como
máximo una vez por minuto y comprueba la página activa; esto añade hasta una
petición por minuto y pestaña visible y puede implicar lecturas de autenticación.
El menú y la página pueden tardar ese intervalo adicional en reflejar un cambio.
`CACHE_ENABLED=false` también desactiva esta caché y las lecturas compartidas.
Sus estadísticas son independientes de las de la caché compartida.

| Método | Ruta | Acceso | Función |
|---|---|---|---|
| POST | `/api/auth/register` | Público si está habilitado | Alta con rol `user` e inicio de sesión |
| POST | `/api/auth/login` | Público | Inicio de sesión |
| POST | `/api/auth/password-reset` | Público | Solicita instrucciones para restablecer la contraseña |
| POST | `/api/auth/password-reset/complete` | Público | Establece contraseña usando el token de un solo uso |
| POST | `/api/auth/logout` | Sesión | Cierre y revocación de sesiones |
| GET | `/api/auth/me` | Sesión | Usuario de la sesión |
| GET/PATCH | `/api/users/me` | Sesión | Consultar/actualizar nombre y apellido |
| PATCH | `/api/users/me/password` | Sesión | Cambiar contraseña revalidando la actual |
| POST | `/api/users/me/avatar` | Sesión | Subir avatar JPEG, PNG o WebP (máx. 3 MB) |
| GET | `/api/admin/users` | `users:manage` | Listado con búsqueda, filtros y paginación |
| GET/POST | `/api/admin/users` | `users:manage` | Consultar/crear usuarios |
| GET/PATCH/DELETE | `/api/admin/users/:id` | `users:manage` | Consultar/editar/eliminar usuario |
| PATCH | `/api/admin/users/:id/role` | `users:manage` | Asignar rol |
| PATCH | `/api/admin/users/:id/status` | `users:manage` | Activar/desactivar cuenta |
| PATCH | `/api/admin/users/:id/password` | `users:manage` | Establecer contraseña nueva y revocar sesiones |
| POST | `/api/admin/users/:id/avatar` | `users:manage` | Actualizar avatar de usuario |
| GET | `/api/admin/roles` | `roles:manage` | Consultar roles |
| GET | `/api/admin/permissions` | `roles:manage` | Consultar catálogo de permisos |
| PATCH | `/api/admin/roles/:roleId/permissions` | `roles:manage` | Asignar permisos existentes a un rol |

El listado acepta `search`, `role`, `status=active|inactive`, `sort`, `order=asc|desc`, `page` y `limit` (máximo 100). El correo es inmutable desde el perfil propio; un administrador puede cambiarlo y la API mantiene la unicidad.

### Listas de tareas

El tablero es independiente del inventario y se guarda en el nodo `taskBoard` de Firebase Realtime Database. Las columnas y etiquetas iniciales se crean una sola vez. Los adjuntos se guardan en Firebase Storage bajo `task-board/<taskId>/` (máximo 15 MB por archivo). Todos estos endpoints requieren sesión y permiso `app:access`; las escrituras también requieren el token CSRF de la aplicación.

| Método | Ruta | Función |
|---|---|---|
| GET | `/api/task-board` | Obtener columnas, tareas, etiquetas y responsables; acepta filtros por búsqueda, lista, prioridad, etiqueta, responsable y vencimiento |
| POST/PATCH/DELETE | `/api/task-board/columns` y `/api/task-board/columns/:id` | Crear, actualizar o eliminar listas |
| PUT | `/api/task-board/columns/reorder` | Reordenar listas |
| POST/PATCH/DELETE | `/api/task-board/tasks` y `/api/task-board/tasks/:id` | Crear, actualizar o eliminar tareas |
| POST | `/api/task-board/tasks/:id/move` | Mover y reordenar una tarea |
| POST | `/api/task-board/tasks/:id/comments` | Añadir un comentario |
| POST/DELETE | `/api/task-board/tasks/:id/attachments` y `/api/task-board/tasks/:id/attachments/:attachmentId` | Subir o eliminar un adjunto |
| POST/PATCH/DELETE | `/api/task-board/labels` y `/api/task-board/labels/:id` | Crear, actualizar o eliminar etiquetas |

### Configuración inicial de autenticación

1. Copia `.env.example` a `.env` y configura Firebase Realtime Database y Storage. El backend sigue necesitando credenciales de servicio (`GOOGLE_APPLICATION_CREDENTIALS` o ADC) para acceder a Firebase; esas credenciales son para la base/Storage, no para autenticar a las personas.
2. Configura SMTP y `FRONTEND_URL` para enviar enlaces de recuperación de un solo uso, válidos durante 30 minutos.
3. Define `FRONTEND_ORIGINS` con los orígenes permitidos, separados por comas. En desarrollo se usa `http://localhost:4200`.
4. El registro público está deshabilitado por defecto. Para habilitarlo, establece `PUBLIC_REGISTRATION_ENABLED=true`; los registros solo pueden obtener el rol de usuario.
5. Crea el primer administrador desde una terminal interactiva:

   ```bash
   npm run bootstrap:admin -- "Nombre" "Apellido" admin@example.com
   ```

   El comando solicita la contraseña sin mostrarla y no permite crear un segundo administrador inicial. Si se ejecuta con el correo del administrador que ya existía en el perfil antiguo, le establece una contraseña nueva para el sistema de autenticación propio. No se asignan privilegios de administrador durante el registro público.
6. Las contraseñas anteriores no se pueden importar. Las cuentas existentes podrán crear una contraseña propia con «¿Has olvidado tu contraseña?» (requiere SMTP); también se puede asignar desde la gestión de usuarios. Hasta establecerla, no podrán iniciar sesión.
7. Inicia el servidor con `npm start`. Al arrancar se inicializan los roles y permisos predeterminados de forma idempotente.

Las contraseñas deben tener entre 10 y 128 caracteres e incluir letras y números. Los cambios de cuenta, rol y estado requieren confirmación de autorización en el backend. El último administrador activo no se puede degradar, desactivar ni eliminar; tampoco se permite que el administrador elimine o desactive su propia cuenta.

### Obtener todas las herramientas

```http
GET /api/tools
```

Tambien puedes buscar por diferentes criterios usando query params:

```http
GET /api/tools?name=taladro
GET /api/tools?type=electrica&state=disponible
GET /api/tools?category=construccion&material=acero
GET /api/tools?description=pared
GET /api/tools?q=martillo&minLong=20&maxLong=40
GET /api/tools?sortBy=name&sortOrder=asc
GET /api/tools?page=1&limit=5
GET /api/tools?state=disponible&sortBy=long&sortOrder=desc&page=1&limit=10
```

Si usas paginacion, la respuesta devuelve:

```json
{
  "items": [],
  "meta": {
    "totalItems": 0,
    "totalPages": 0,
    "currentPage": 1,
    "limit": 10,
    "hasNextPage": false,
    "hasPreviousPage": false
  }
}
```

### Obtener una herramienta por ID

```http
GET /api/tools/:id
```

### Crear una herramienta

```http
POST /api/tools
Content-Type: application/json
```

Ejemplo de body:

```json
{
  "name": "Taladro percutor",
  "type": "Electrica",
  "category": "Construccion",
  "description": "Taladro con percutor para pared y hormigon",
  "urlSrc": "https://example.com/taladro.jpg",
  "state": "Disponible",
  "material": "Acero",
  "long": 32.5
}
```

### Actualizar una herramienta

```http
PUT /api/tools/:id
Content-Type: application/json
```

### Cambiar solo el estado de una herramienta

```http
PATCH /api/tools/:id/state
Content-Type: application/json
```

Ejemplo de body:

```json
{
  "state": "Prestada"
}
```

### Subir o reemplazar la imagen de una herramienta

```http
POST /api/tools/:id/image
Content-Type: multipart/form-data
```

El campo del formulario debe llamarse `image`.

Ejemplo con `curl`:

```bash
curl -X POST http://localhost:3000/api/tools/TOOL_ID/image \
  -F "image=@/ruta/a/imagen.jpg"
```

La API actualiza automaticamente `urlSrc` con la URL publica devuelta por Firebase Storage.

### Eliminar la imagen de una herramienta

```http
DELETE /api/tools/:id/image
```

Ejemplo con `curl`:

```bash
curl -X DELETE http://localhost:3000/api/tools/TOOL_ID/image
```

La API limpia `urlSrc` y, si la imagen estaba en Firebase Storage, elimina tambien el archivo.

### Eliminar una herramienta

```http
DELETE /api/tools/:id
```

## Inventario del taller

Este módulo es independiente del almacenamiento de cajas existente. Usa el nuevo nodo
`workshopStorage` de Realtime Database, organizado en colecciones separadas:

- `workshopStorage/shelves`
- `workshopStorage/levels`
- `workshopStorage/organizers`
- `workshopStorage/compartments`
- `workshopStorage/materials`

Realtime Database no usa tablas SQL; estas colecciones son los nuevos conjuntos de datos
del módulo. Los materiales apuntan a compartimentos y las ubicaciones se resuelven mediante
las relaciones compartimento → organizador → balda → estantería. Por ello, recolocar un
organizador no modifica el inventario.

La API nueva está bajo `/api/workshop-storage`:

- `GET /` devuelve la configuración y el inventario.
- `GET /search?q=...` busca por nombre, categoría y características técnicas.
- Para cada colección (`shelves`, `levels`, `organizers`, `compartments`, `materials`):
  `POST /<colección>`, `PUT /<colección>/:id` y `DELETE /<colección>/:id`.
- `POST /materials/:id/image` sube o reemplaza la fotografía del material.

Las eliminaciones de estructura con elementos dependientes se rechazan para evitar perder
referencias o inventario. Hay que retirar o recolocar primero los elementos dependientes.
Las medidas de ancho y fondo de baldas y organizadores son opcionales; cuando se indican
ambas, la API comprueba que el organizador quepa, permitiendo girarlo 90 grados.

Las categorías editables de los materiales se guardan por separado en
`workshopStorageSettings/materialCategories`. Se pueden consultar con
`GET /api/workshop-storage/categories`, crear con `POST /api/workshop-storage/categories`
(`{ "name": "Adhesivos" }`) y eliminar con
`DELETE /api/workshop-storage/categories/:id`. La primera configuración ofrece Tornillos,
Tuercas, Arandelas, Tacos, Piezas eléctricas y Otros. Retirar una opción no modifica los
materiales ya registrados con esa categoría.

## Exámenes de práctica

La página «Exámenes» permite practicar con diez preguntas, elegir uno de los
dos bloques o un examen mixto (cinco de cada bloque), y un límite de 5, 10,
15, 20 o 30 minutos. Las respuestas se guardan en el servidor; se corrigen al
finalizar o al agotarse el plazo. Si se cierra el navegador, un intento
caducado se corrige al consultar su historial o volver a abrirlo.

Los usuarios con `app:access` pueden hacer exámenes y solo ven su historial.
Los usuarios con `users:manage` pueden importar preguntas. La importación se
valida por completo antes de guardar y añade o actualiza por ID, sin eliminar
otras preguntas. Acepta JSON UTF-8 según `data/exams/banco_practica_harec.json`,
con hasta 1.000 preguntas y 2 MB por archivo (2.097.152 bytes). El botón «Cargar banco HAREC
inicial» importa explícitamente las 60 preguntas incluidas en el repositorio;
volver a pulsarlo actualiza los IDs coincidentes. Contrasta las preguntas
normativas con la legislación e instrucciones oficiales vigentes.

Los datos nuevos de Realtime Database se guardan en
`examPractice/bank/questions` y `examPractice/users/<usuario>/exams`. Cada
intento conserva una instantánea de sus preguntas y soluciones, de modo que
una importación posterior no modifica el resultado. Las soluciones no se
envían al cliente hasta la corrección. La página puede recuperar el examen
activo en la misma pestaña; los resultados se conservan en Firebase. Las
estadísticas y el historial muestran como máximo los 200 intentos más recientes.
Para que la consulta del historial sea eficiente, configura en las reglas de
Realtime Database el índice `.indexOn: ["startedAt"]` bajo
`examPractice/users/$userId/exams`, conservando las reglas de acceso existentes.
Por ejemplo, integra este fragmento en el árbol `rules` existente en Firebase
Console → Realtime Database → Reglas:

```json
{
  "examPractice": {
    "users": {
      "$userId": {
        "exams": {
          ".indexOn": ["startedAt"]
        }
      }
    }
  }
}
```

Publica las reglas después de integrar el fragmento: no reemplaces el documento
completo ni elimines las reglas que ya existen. El índice se aplica a todos los
usuarios y no concede permisos de lectura ni escritura. Si ya hay un `.indexOn`
en esa ruta, añade `startedAt` a su lista. Sin publicarlo, Firebase rechazará
la consulta del historial; reiniciar el servidor no crea el índice.

La API está protegida por sesión, `app:access` y CSRF en escrituras:
`GET /api/exams/sections`, `GET /api/exams/history`, `POST /api/exams/exams`,
`GET /api/exams/exams/:id`, `PUT /api/exams/exams/:id/answer` y
`POST /api/exams/exams/:id/finish`. La carga administrativa se realiza con
`POST /api/exams/import` (multipart `file`) o `POST /api/exams/import-initial`.

### Búsqueda de cuentas por correo

El inicio de sesión busca el perfil con una consulta `orderByChild("email").equalTo(...)` limitada a un resultado, en lugar de leer todo `authUsers`. Para que Firebase la resuelva con índice, añade `.indexOn: ["email"]` bajo `authUsers` en las reglas de Realtime Database, conservando las reglas existentes. Sin el índice la consulta funciona, pero Firebase avisa y la resuelve sin índice.

Los correos nuevos se guardan en minúsculas. Si no se encuentra coincidencia, se hace un recorrido completo de reserva para perfiles antiguos con otro formato; las solicitudes simultáneas comparten un único recorrido. Cuando todos los perfiles estén normalizados, define `AUTH_EMAIL_INDEX_STRICT=true` para desactivar la reserva, de modo que un correo desconocido no lea toda la colección.

## Diagnóstico y control de memoria

- Las transacciones de auditoría sobre la raíz de RTDB se ejecutan de una en una (máximo 100 en espera; después responden 503), de modo que solo hay una copia de la base en memoria.
- La caché limita entradas (`CACHE_MAX_ENTRIES`), bytes totales (`CACHE_MAX_BYTES`, 32 MB por defecto) y 2 MB por entrada, además del TTL. Las entradas mayores no se guardan.
- `MemoryMonitor` muestrea `process.memoryUsage()` y las estadísticas del heap de V8 cada `MEMORY_MONITOR_INTERVAL_MS` (30 s) y conserva 120 muestras. Avisa en consola al superar `MEMORY_WARN_RATIO` (0.7) o `MEMORY_CRITICAL_RATIO` (0.85) del límite del heap, o ante un crecimiento sostenido. No escribe en la base de datos.
- `GET /api/monitoring/memory` devuelve el estado actual, la tendencia y las últimas muestras de la instancia que responde. Requiere `monitoring:app`, no consulta Firebase ni escribe auditoría y se refresca desde la página de monitorización con la actualización automática.
- Render y Node: Node fija el límite del heap según la memoria disponible, pero dentro de un contenedor puede quedar por encima de lo que el plan permite y el proceso muere por falta de memoria del sistema sin aviso. Fija `NODE_OPTIONS=--max-old-space-size=<MB>` en torno al 75 % de la memoria del plan (p. ej. 384 para 512 MB, 768 para 1 GB). Es un margen de seguridad, no sustituye a corregir fugas; los avisos del monitor se calculan sobre ese límite.
- Si el problema persiste, arranca con `node --heapsnapshot-near-heap-limit=1 src/server.js` y compara el volcado.
