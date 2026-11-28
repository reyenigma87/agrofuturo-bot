# AgroFuturo (Node.js): guía de diagnóstico, despliegue y pruebas

## 0. Estructura

```
agrofuturo/
├── app.js              Webhook, /health, /privacidad, /diagnostico
├── bot.js              Menús, planes y conversación
├── pagos.js            Yape, botones de confirmación, comandos admin
├── ciclo.js            Vencimiento 30, gracia hasta el 5, suspensión el 6
├── calculadora.js      Ganancia bruta, neta y precio sugerido
├── precios.js          Carga y búsqueda de precios
├── whatsapp.js         Envío por la API de Meta
├── db.js               Esquema SQLite (incluido en Node)
├── config.js           Variables de entorno
├── validar_precios.js  Revisa el CSV antes de publicar
├── package.json
├── .node-version
├── .gitignore
├── data/precios.csv
├── data/asesoria.json
└── tests/bot.test.js
```

No usa librerías externas.

## 1. Diagnóstico: por qué "Hola" no llega a Render

Tu síntoma (mensaje entregado, cero actividad en logs) indica que Meta no está enviando el evento a tu servidor, o que no lo estás viendo en los logs. Aún no puedo saber cuál es la causa en tu caso; revísalas en este orden.

### Causa A: la app no está publicada (casi segura como mínimo un bloqueo)
El aviso de tu panel lo dice: sin publicar, la app solo recibe los webhooks de prueba del panel. Ningún mensaje real se entrega, ni siquiera los de administradores o testers.

1. Sube este código y comprueba que abre `https://agrofuturo-bots.onrender.com/privacidad`.
2. Meta for Developers > tu app > **App settings > Basic**: en *Privacy Policy URL* pega esa dirección. En *Data deletion* usa `https://agrofuturo-bots.onrender.com/privacidad#eliminacion`. Completa categoría, correo de contacto e ícono si los pide. Guarda.
3. Ve a **Publish** (o cambia el modo de *Development* a *Live*) y publica. Si el panel exige algún paso adicional (por ejemplo, verificación del negocio), complétalo tal como lo indique.

### Causa B: 906444206 no está conectado a la API de la nube
"Entregado" solo significa que el mensaje llegó a ese número. **Si 906444206 está abierto en la app WhatsApp o WhatsApp Business de un celular, los mensajes pueden estar llegando a ese celular y no a tu bot.** Compruébalo: ¿ves el "Hola" en un teléfono con ese número?

- En **WhatsApp > API Setup** (o WhatsApp Manager > Teléfonos) debe aparecer **+51 906 444 206** con estado **Connected**. Si solo ves un número de prueba (normalmente +1 555…), tu número real no está conectado.
- Para conectarlo (sin coexistencia): primero respalda tus chats y **elimina la cuenta** de WhatsApp de ese número desde la app (Ajustes > Cuenta > Eliminar cuenta). Esto borra el historial en el celular y no se deshace. La línea debe seguir activa para recibir el código por SMS o llamada.
- Luego **Add phone number**, verifica el código y **registra** el número. Verificar no basta. En [Graph API Explorer](https://developers.facebook.com/tools/explorer/), con tu app y token: `POST /<PHONE_NUMBER_ID>/register` con `messaging_product=whatsapp` y `pin=` un PIN de 6 dígitos que guardarás.
- Existe un modo de "coexistencia" (app y API a la vez), pero se activa mediante un flujo de incorporación específico, normalmente con un proveedor. No lo des por hecho.
- Copia el **Phone Number ID** y el **WhatsApp Business Account ID (WABA)** de ese número, no los del número de prueba.

### Causa C: tu app no está suscrita a la cuenta de WhatsApp (WABA)
Marcar el campo `messages` no basta: la WABA que contiene tu número debe tener tu app suscrita. La prueba del panel puede funcionar aunque esto falte. Se revisa y corrige con `/diagnostico` (paso 4).

### Causa D: el log no muestra la solicitud, o el servidor dormía
- Un servidor no muestra las solicitudes si el código no las registra. Este código imprime `>>> POST /webhook recibido` en cada evento.
- En el plan Free, Render apaga el servicio tras 15 minutos sin tráfico y tarda cerca de 1 minuto en volver.

### Causa E: otra URL u otro secreto
- Si `/diagnostico` muestra `override_callback_uri`, esa URL reemplaza a la tuya.
- `Firma inválida` en logs: `META_APP_SECRET` no corresponde a la app.
- `Mensaje ignorado ... phone_number_id`: el ID configurado no es el del número que recibió.

## 2. Variables de entorno en Render (servicio agrofuturo-bots > Environment)

| Variable | Valor |
|---|---|
| `WHATSAPP_VERIFY_TOKEN` | `agrofuturo_token_2026` |
| `WHATSAPP_ACCESS_TOKEN` | Token permanente (ver abajo) |
| `WHATSAPP_PHONE_NUMBER_ID` | ID numérico de Meta del 906444206 (no es el número) |
| `WHATSAPP_WABA_ID` | ID de la cuenta de WhatsApp Business |
| `META_APP_SECRET` | App settings > Basic > App secret |
| `ADMIN_PHONE` | Opcional; por defecto `51923524959`. Recibe los avisos de Yape |
| `CLAVE_DIAGNOSTICO` | Una clave larga inventada por ti (solo letras y números) |
| `DB_PATH` | Opcional; por defecto `/opt/render/project/src/agrofuturo.db` |

El Yape de cobro (**+51 923 524 959, Jefferson Napaico**) está fijo en `config.js`. Si creaste antes `YAPE_NUMERO`, `YAPE_NOMBRE` o `ADMIN_WHATSAPP`, bórralas (`ADMIN_PHONE` tiene prioridad). Nunca subas tokens a GitHub.

**Token permanente:** el token de API Setup es temporal (dura horas). En Configuración del negocio (business.facebook.com) > Usuarios del sistema: crea uno administrador, asígnale tu app y la cuenta de WhatsApp con control total, y genera un token con `whatsapp_business_messaging` y `whatsapp_business_management`.

Sin `META_APP_SECRET` el bot responde, pero **bloquea** la confirmación de pagos y los comandos admin, para que nadie pueda falsificarlos.

Las tarifas (Básico **S/ 19.90**, Premium/Pro **S/ 49.90**) están en `config.js`. Si creaste antes las variables `PRECIO_BASICO` o `PRECIO_PREMIUM`, ya no se usan: bórralas.

## 3. Desplegar

1. Guarda tu versión actual en una rama: `git branch respaldo`.
2. En la raíz de tu repositorio, borra los archivos del bot anterior, incluidos `package.json`, `package-lock.json` y `node_modules/` si existen. Conserva la carpeta `.git`. Luego copia todos los archivos nuevos, también los que empiezan con punto.
3. En Render > Settings:
   - **Root Directory:** vacío (o la carpeta donde pusiste los archivos)
   - **Build Command:** `npm install && npm run validar`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
4. Versión de Node: el archivo `.node-version` pide la 24. Si en Environment existe `NODE_VERSION`, cámbiala a `24` o bórrala (se requiere 22.13 o superior).
5. Sube los cambios:
   ```
   git add -A
   git commit -m "Agente AgroFuturo completo"
   git push
   ```
6. Si no se despliega solo: **Manual Deploy > Deploy latest commit**. En Logs debe aparecer `AgroFuturo iniciado`. Un aviso `ExperimentalWarning: SQLite` no es un error.

Usa **una sola instancia**: el orden de los mensajes lo supone.

Las tablas nuevas empiezan con `af_`, así que no chocan con tablas anteriores. Los usuarios de tu sistema antiguo no se migran.

## 4. Verificar la conexión (en este orden)

1. `https://agrofuturo-bots.onrender.com/health` → `"estado":"ok","cultivos":19`.
2. `https://agrofuturo-bots.onrender.com/webhook?hub.mode=subscribe&hub.verify_token=agrofuturo_token_2026&hub.challenge=12345` → `12345`.
3. `https://agrofuturo-bots.onrender.com/diagnostico?clave=TU_CLAVE` → lee `conclusiones`. Comprueba que el número sea el tuyo, esté `CONNECTED` y que en `5_apps_suscritas` aparezca **el nombre de tu app**.
4. Si tu app no aparece: abre la misma dirección añadiendo `&accion=suscribir` y vuelve a revisar.
5. Panel de Meta > Webhooks > campo `messages` > **Test**. En logs: `>>> POST /webhook recibido`. Después saldrá "Mensaje ignorado ... phone_number_id": es correcto, porque la prueba usa un ID ficticio.
6. Publica la app (causa A) y envía **Hola** desde otro celular.

### Cómo leer el resultado

| Lo que ves en Logs | Significa | Qué hacer |
|---|---|---|
| Nada al pulsar Test | Meta no llega a tu URL | Revisa Callback URL y pulsa *Verify and save* |
| Test llega, "Hola" no | Publicación, número o suscripción | Causas A, B, C |
| `Firma inválida` | App secret equivocado | Corrige `META_APP_SECRET` |
| `Mensaje ignorado` con un "Hola" real | Phone Number ID equivocado | Usa el del 906444206 |
| Llega, pero error 190 | Token vencido | Token permanente |
| Error 100, 10 o 200 | ID o permisos | Revisa IDs y asignación del usuario del sistema |
| Error 133010 | Número sin registrar | `/register` (causa B) |
| Error 131047 | Ventana de 24 h cerrada | La persona debe escribir al bot |
| Otro error al enviar | Ver mensaje (p. ej., método de pago) | Sigue lo que indica Meta |

## 5. Guion de pruebas (y de la feria)

Usa dos celulares: **Agricultor** y **Admin** (tu personal). Ninguno puede ser el 906444206.

**Antes de empezar, desde tu celular personal envía `admin` al bot.** WhatsApp solo permite mensajes libres (incluidos estos botones) dentro de las 24 horas desde que esa persona escribió. Repítelo cada día de feria. Si un botón no llegó, escribe `pendientes`.

| # | Quién | Envía | Debe pasar |
|---|---|---|---|
| 1 | Agricultor | `Hola` | Presentación con **Sí quiero** / **No quiero** |
| 2 | Agricultor | `No quiero`, luego `precio papa` | Consulta libre: S/ 1.97 |
| 3 | Agricultor | `sí, quiero comprar el plan básico, por favor` | Datos de Yape y S/ 19.90 |
| 4 | Agricultor | Envía una captura | "En revisión"; llega aviso al admin |
| 5 | Admin | **Sí me llegó** | Plan activado y aviso al agricultor |
| 6 | Agricultor | `ganancia papa`, `1000` | Bruta S/ 1,970.00 |
| 7 | Agricultor | `ganancia neta papa` | Bloqueo y oferta Premium |
| 8 | Agricultor | Mejorar a Premium (S/ 49.90), envía captura; Admin: **Sí me llegó** | Premium activo |
| 9 | Agricultor | `ganancia neta papa`, `1 tonelada`, `800` | Neta S/ 1,170.00 y sugerido S/ 1.20/kg |
| 10 | Agricultor | `donde vender mango`, `consejos tomate`, `mis datos` | Compara 3 mercados de frutas |
| 11 | Admin | `fecha 2027-02-05`, agricultor escribe `estado` | Periodo de gracia |
| 12 | Admin | `fecha 2027-02-06`, agricultor escribe `ganancia papa` | Suspendido (los precios siguen libres) |
| 13 | Admin | `fecha real` | **No lo olvides** |

El botón negativo dice **No, aún no** por el límite de 20 caracteres de WhatsApp.

Las fechas de los pasos 11 y 12 valen si el paso 8 muestra vencimiento **30/01/2027** (pagos hechos entre el 24/11 y el 23/12/2026, con los dos pagos del guion). Si muestra otro, usa el día 5 y el 6 del mes siguiente a ese vencimiento.

**Nunca confirmes solo por el mensaje:** revisa en tu app Yape que el dinero haya llegado. El bot no consulta Yape.

Otros comandos admin: `usuarios`, `activar 987654321 premium`, `suspender 987654321`.

## 6. Reglas del ciclo (cómo explicarlas)

- Vence el **30** (en febrero, el último día). Gracia hasta el **5** del mes siguiente; desde el **6**, suspendido.
- Usuario nuevo o suspendido: cubre hasta el próximo 30. Si faltan menos de 7 días, hasta el 30 siguiente (`DIAS_MINIMOS_CICLO`). Ejemplo: pago el 25/11 vence el 30/12.
- Activo o en gracia: suma un mes.
- Cambiar de plan aplica de inmediato y suma un mes, sin prorrateo.
- La suspensión se calcula al recibir cada mensaje. No se envían recordatorios automáticos: fuera de las 24 horas harían falta plantillas aprobadas.
- "50% de margen" = **costo de cosecha por kg × 1.5** (50% sobre el costo). Si tu jurado lo entiende como 50% del precio de venta, sería costo × 2; pídeme el cambio.

## 7. Precios y boletines MIDAGRI

El bot trabaja solo con estos mercados de Lima:

| Mercado | Cultivos cargados | Tipo de dato |
|---|---|---|
| Gran Mercado Mayorista de Santa Anita | Papa, cebolla, tomate, zanahoria, camote, yuca, zapallo, choclo, arveja, haba, olluco, ajo, brócoli, limón | Referencial |
| Mercado Mayorista N.° 2 de Frutas | Palta, mango, naranja, plátano, papaya | Referencial |
| Mercado Modelo de Frutas | Las mismas 5 frutas | **Simulado** |
| Mercado de Productores de Santa Anita | Las mismas 5 frutas | **Simulado** |

- Los datos **referenciales** son promedios mayoristas de Lima del 21/11/2026 (MIDAGRI-SISAP, tomados de [Come Bien](https://comebien.net/precios-alimentos-peru)). **No son precios exclusivos del mercado al que están asignados**; la asignación sirve como mercado principal. Reemplázalos por los de cada mercado desde [MIDAGRI](https://siea.midagri.gob.pe/portal/precios) o sus reportes.
- Los datos **simulados** son inventados y el bot los marca como "(simulado)". Dilo en tu presentación.
- Un reporte de 2020 [publicado por Agraria](https://agraria.pe/noticias/mercados-mayoristas-de-lima-recibieron-10-865-toneladas-de-a-21254) registra abarrotes (arroz, azúcar, leche) en el Mercado de Productores. Confirma que comercializa las frutas antes de presentarlas; si no, borra esas filas.
- Con los datos actuales, las verduras y tubérculos tienen un solo mercado: no hay comparación.

**Para actualizar:**
1. Edita `data/precios.csv`, con **punto** decimal y fecha `AAAA-MM-DD`.
2. Columnas: `producto,alias,mercado,precio_kg,fecha,fuente,tipo,principal`. `mercado` debe escribirse exactamente como en la tabla. `alias` se separa con `|`; `tipo` es `referencial` o `demo`; cada cultivo tiene exactamente un `principal` = 1.
3. Cambia o añade filas. Si repites cultivo y mercado, gana la fecha más reciente.
4. Ejecuta `npm run validar` y haz `git push`.

Si el archivo tiene un error, el build falla y Render mantiene publicada la versión anterior. El bot no lee PDF automáticamente: se transcriben los datos del boletín. Los consejos de asesoría están en `data/asesoria.json`; revísalos con alguien de agronomía.

## 8. Importante para el día de la feria

- **En Render Free, SQLite se borra** al redesplegar, reiniciar o apagarse por inactividad: se pierden usuarios, pagos y fecha simulada. Los precios se recargan solos.
- Recomendado: plan pago con **disco persistente** montado en `/var/data` y `DB_PATH=/var/data/agrofuturo.db`.
- Si sigues en Free: usa un monitor (p. ej., UptimeRobot) que abra `/health` cada 10 minutos, **no despliegues durante la feria** y, si se reinicia, reactiva con `activar NUMERO premium`. El monitor no evita reinicios.
- Ensaya todo el guion un día antes.

## 9. Probar en tu computadora (opcional)

Con Node 22.13 o superior:

```
npm test
```

## 10. Si algo falla o una respuesta se corta

En esta misma conversación escribe, por ejemplo:
- `Continúa desde donde te quedaste, sin repetir lo anterior.`
- `Este es el resultado de /diagnostico y 30 líneas de Logs: [pegar]`

Antes de pegar, borra tokens, App secret, claves y números personales.
