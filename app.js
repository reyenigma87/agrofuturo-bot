'use strict';
// Servidor web: webhook de WhatsApp, salud, privacidad y diagnóstico.
const crypto = require('node:crypto');
const http = require('node:http');
const bot = require('./bot');
const config = require('./config');
const db = require('./db');
const precios = require('./precios');
const wa = require('./whatsapp');

const MAXIMO_BYTES = 4 * 1024 * 1024;

const responder = (res, codigo, cuerpo, tipo = 'text/plain') => {
  res.writeHead(codigo, { 'Content-Type': `${tipo}; charset=utf-8` });
  res.end(cuerpo);
};
const json = (res, objeto) => responder(res, 200, JSON.stringify(objeto, null, 2), 'application/json');

function igual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const firmaValida = (cuerpo, cabecera) => igual(cabecera,
  `sha256=${crypto.createHmac('sha256', config.APP_SECRET).update(cuerpo).digest('hex')}`);

function leerCuerpo(req) {
  return new Promise((ok, mal) => {
    const trozos = [];
    let total = 0;
    req.on('data', (t) => {
      total += t.length;
      if (total <= MAXIMO_BYTES) trozos.push(t);
    });
    req.on('end', () => (total > MAXIMO_BYTES ? mal(new Error('Cuerpo demasiado grande')) : ok(Buffer.concat(trozos))));
    req.on('error', mal);
  });
}

// ---------------- Webhook ----------------

let cola = Promise.resolve(); // procesa un evento a la vez

async function recibir(req, res) {
  const cuerpo = await leerCuerpo(req);
  console.log(`>>> POST /webhook recibido (${cuerpo.length} bytes)`);
  db.guardarEvento('ultimo_post', `${cuerpo.length} bytes`);
  if (config.APP_SECRET && !firmaValida(cuerpo, req.headers['x-hub-signature-256'])) {
    console.error('Firma inválida: revisa que META_APP_SECRET sea el de ESTA app de Meta.');
    db.guardarEvento('ultimo_error_firma', 'Firma inválida');
    return responder(res, 403, 'Firma inválida');
  }
  let datos;
  try { datos = JSON.parse(cuerpo.toString('utf8')); } catch { datos = null; }
  if (!datos || datos.object !== 'whatsapp_business_account') return responder(res, 200, 'Ignorado');
  // Se responde 200 de inmediato para que Meta no reintente; el mensaje se procesa después, en orden.
  responder(res, 200, 'EVENT_RECEIVED');
  cola = cola.then(() => procesarEvento(datos)).catch((e) => console.error('Error en la cola:', e));
  return null;
}

async function procesarEvento(datos) {
  for (const entrada of datos.entry || []) {
    for (const cambio of entrada.changes || []) {
      try {
        await procesarCambio(cambio);
      } catch (e) { // un evento defectuoso no detiene a los demás
        console.error('Error procesando un evento:', e);
      }
    }
  }
}

// Permite esperar a que termine el trabajo en segundo plano (pruebas y apagado).
const esperarCola = () => cola;

async function procesarCambio(cambio) {
  if (cambio.field !== 'messages') return console.log(`Evento de otro campo: ${cambio.field}`);
  const valor = cambio.value || {};
  const numeroId = (valor.metadata || {}).phone_number_id;
  // Los avisos sent / delivered / read nunca generan respuesta; solo se registran las entregas fallidas.
  for (const s of valor.statuses || []) {
    if (s.status === 'failed') {
      const e = (s.errors || [])[0] || {};
      const detalle = `código ${e.code}: ${e.title} -> ${wa.explicarError(e.code)}`;
      console.error(`Entrega fallida: ${detalle}`);
      db.guardarEvento('ultimo_error_entrega', detalle);
    }
  }
  const mensajes = valor.messages || [];
  if (!mensajes.length) return null;
  if (config.PHONE_NUMBER_ID && numeroId !== config.PHONE_NUMBER_ID) {
    return console.warn(`Mensaje ignorado: llegó al phone_number_id ${numeroId} y el configurado es `
      + `${config.PHONE_NUMBER_ID} (normal si es la prueba del panel de Meta).`);
  }
  const nombre = (((valor.contacts || [])[0] || {}).profile || {}).name || null;
  for (const m of mensajes) {
    const remitente = m.from || m.from_user_id;
    if (!remitente || !m.id) { console.warn('Mensaje sin remitente o sin id'); continue; }
    // Meta puede reenviar el mismo evento: se procesa una sola vez.
    if (!db.ejecutar('INSERT OR IGNORE INTO af_mensajes (msg_id, fecha) VALUES (?,?)', m.id, db.ahora())) {
      console.log('Mensaje repetido ignorado');
      continue;
    }
    const evento = interpretar(m);
    if (!evento) continue;
    console.log(`Mensaje de ...${remitente.slice(-4)} tipo ${m.type}`);
    db.guardarEvento('ultimo_mensaje', `...${remitente.slice(-4)} (${m.type})`);
    try {
      await bot.manejar(remitente, nombre, evento.tipo, evento.contenido, evento.media, Boolean(config.APP_SECRET));
    } catch (e) {
      console.error('Error en la conversación:', e);
      await wa.texto(remitente, 'Ocurrió un error. Escribe *menu* para continuar.');
    }
  }
  return null;
}

function interpretar(m) {
  const evento = (tipo, contenido = '', media = null) => ({ tipo, contenido, media });
  if (m.type === 'text') return evento('texto', m.text.body.slice(0, 1000));
  if (m.type === 'interactive') {
    const r = m.interactive.button_reply || m.interactive.list_reply;
    return r ? evento('opcion', r.id) : evento('otro');
  }
  if (m.type === 'image') return evento('imagen', '', m.image.id);
  // Solo se contesta a contenido enviado por la persona; reacciones y avisos del sistema se ignoran.
  if (['audio', 'video', 'document', 'sticker', 'location', 'contacts', 'button'].includes(m.type)) return evento('otro');
  return null;
}

// ---------------- Páginas y diagnóstico ----------------

const PRIVACIDAD = `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Política de privacidad - AgroFuturo</title>
<body style="font-family:sans-serif;max-width:40rem;margin:auto;padding:1rem">
<h1>Política de privacidad de AgroFuturo</h1>
<p>AgroFuturo es un proyecto de demostración universitaria. Guardamos tu número o identificador de WhatsApp, tu nombre
de perfil, tu plan, los datos de pago que reportes (número de operación o referencia a la captura) y tus cálculos agrícolas.</p>
<p>Usamos estos datos solo para prestar el servicio y verificar pagos. El responsable del proyecto puede verlos. No los
vendemos. Los mensajes pasan por WhatsApp (Meta) y el servicio se aloja en Render.</p>
<h2 id="eliminacion">Eliminar tus datos</h2>
<p>Para consultar, corregir o eliminar tus datos, escribe a WhatsApp ${config.NUMERO_BOT} pidiendo "eliminar mis datos".</p></body></html>`;

async function graph(metodo, ruta) {
  try {
    const r = await fetch(`https://graph.facebook.com/${config.GRAPH_VERSION}/${ruta}`, {
      method: metodo, headers: { Authorization: `Bearer ${config.ACCESS_TOKEN}` }, signal: AbortSignal.timeout(15000),
    });
    return await r.json();
  } catch (e) {
    return { error: { message: e.message } };
  }
}

// Abrir en el navegador: /diagnostico?clave=TU_CLAVE  (añade &accion=suscribir si hace falta).
async function diagnostico(url, res) {
  if (!config.CLAVE_DIAGNOSTICO || !igual(url.searchParams.get('clave'), config.CLAVE_DIAGNOSTICO)) {
    return responder(res, 403, 'No autorizado. Define CLAVE_DIAGNOSTICO en Render.');
  }
  const i = {
    '1_variables': {
      WHATSAPP_ACCESS_TOKEN: Boolean(config.ACCESS_TOKEN),
      WHATSAPP_PHONE_NUMBER_ID: config.PHONE_NUMBER_ID || false,
      WHATSAPP_WABA_ID: config.WABA_ID || false,
      META_APP_SECRET: Boolean(config.APP_SECRET),
      ADMIN_PHONE: config.ADMIN_WHATSAPP ? `...${config.ADMIN_WHATSAPP.slice(-4)}` : false,
    },
    '2_actividad': Object.fromEntries(['ultimo_post', 'ultimo_mensaje', 'ultimo_error_firma', 'ultimo_error_envio',
      'ultimo_error_entrega', 'error_precios'].map((k) => [k, db.leerEvento(k)])),
  };
  if (config.ACCESS_TOKEN) {
    if (config.PHONE_NUMBER_ID) {
      i['3_numero'] = await graph('GET', `${config.PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,status,platform_type,code_verification_status`);
    }
    if (config.WABA_ID) {
      if (url.searchParams.get('accion') === 'suscribir') {
        i['4_suscribir_resultado'] = await graph('POST', `${config.WABA_ID}/subscribed_apps`);
      }
      i['5_apps_suscritas'] = await graph('GET', `${config.WABA_ID}/subscribed_apps`);
      i['6_numeros_de_la_cuenta'] = await graph('GET', `${config.WABA_ID}/phone_numbers`);
    }
  }
  i.conclusiones = conclusiones(i);
  return json(res, i);
}

function conclusiones(i) {
  const avisos = Object.entries(i['1_variables']).filter(([, v]) => !v).map(([k]) => `Falta ${k}`);
  const n = i['3_numero'];
  if (n) {
    if (n.error) avisos.push('No pude leer el número: revisa token y Phone Number ID.');
    else {
      if (!config.normalizarNumero(n.display_phone_number).endsWith(config.NUMERO_BOT)) {
        avisos.push(`El Phone Number ID es de ${n.display_phone_number}, no de ${config.NUMERO_BOT}.`);
      }
      if (n.status !== 'CONNECTED') avisos.push(`El número no está CONNECTED (estado: ${n.status}).`);
      if (n.platform_type && n.platform_type !== 'CLOUD_API') avisos.push(`El número no figura en la API de la nube (${n.platform_type}).`);
    }
  }
  const s = i['5_apps_suscritas'];
  if (s) {
    if (s.error) avisos.push('No pude leer las apps suscritas: revisa WABA ID y permisos.');
    else if (!(s.data || []).length) avisos.push('La cuenta de WhatsApp NO tiene apps suscritas: añade &accion=suscribir');
    else if (s.data.some((a) => a.override_callback_uri)) avisos.push('Hay un override_callback_uri que desvía los mensajes a otra URL.');
  }
  if (!i['2_actividad'].ultimo_mensaje) {
    avisos.push('No hay mensajes registrados en esta base. Verifica que la app esté PUBLICADA y que figure en las suscritas.');
  }
  return avisos.length ? avisos : ['No se detectan problemas.'];
}

async function atender(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const ruta = url.pathname.replace(/\/+$/, '') || '/';
  if (ruta === '/webhook' && req.method === 'POST') return recibir(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return responder(res, 405, 'Método no permitido');
  if (ruta === '/') return responder(res, 200, 'AgroFuturo activo. Webhook en /webhook');
  if (ruta === '/webhook') {
    if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === config.VERIFY_TOKEN) {
      console.log('Webhook verificado por Meta.');
      return responder(res, 200, url.searchParams.get('hub.challenge') || '');
    }
    console.warn('Verificación rechazada: el token no coincide.');
    return responder(res, 403, 'Token incorrecto');
  }
  if (ruta === '/health') {
    return json(res, { estado: 'ok', cultivos: precios.productos().length,
      precios_con_error: Boolean((db.leerEvento('error_precios') || {}).valor) });
  }
  if (ruta === '/privacidad') return responder(res, 200, PRIVACIDAD, 'text/html');
  if (ruta === '/diagnostico') return diagnostico(url, res);
  return responder(res, 404, 'No encontrado');
}

function crearServidor() {
  const carga = precios.cargar();
  if (!carga.ok) console.error('Precios NO actualizados:', carga.errores);
  return http.createServer((req, res) => {
    atender(req, res).catch((e) => {
      console.error('Error del servidor:', e.message);
      if (!res.headersSent) responder(res, 500, 'Error interno');
    });
  });
}

if (require.main === module) {
  for (const [variable, valor] of Object.entries({ WHATSAPP_ACCESS_TOKEN: config.ACCESS_TOKEN,
    WHATSAPP_PHONE_NUMBER_ID: config.PHONE_NUMBER_ID, META_APP_SECRET: config.APP_SECRET })) {
    if (!valor) console.warn(`Falta la variable de entorno ${variable}`);
  }
  if (config.ADMIN_WHATSAPP.endsWith(config.NUMERO_BOT)) console.error('ADMIN_PHONE no puede ser el número del bot.');
  const servidor = crearServidor();
  servidor.listen(config.PUERTO, '0.0.0.0', () => {
    console.log(`AgroFuturo iniciado en el puerto ${config.PUERTO}. Base de datos: ${config.DB_PATH}`);
  });
  // Al redesplegar, termina los mensajes ya aceptados antes de salir.
  process.once('SIGTERM', () => {
    servidor.close();
    esperarCola().finally(() => process.exit(0));
  });
}

module.exports = { crearServidor, esperarCola };
