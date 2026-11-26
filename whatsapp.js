'use strict';
// Envío de mensajes por la API de WhatsApp Cloud.
const config = require('./config');
const db = require('./db');

const AYUDA_ERRORES = {
  190: 'Token vencido o inválido: genera un token permanente y actualiza WHATSAPP_ACCESS_TOKEN.',
  100: 'Parámetro o ID incorrecto: revisa WHATSAPP_PHONE_NUMBER_ID y los permisos del token.',
  10: 'El token no tiene permiso whatsapp_business_messaging.',
  200: 'El token no tiene permisos sobre esta cuenta de WhatsApp.',
  131030: 'Número de prueba: agrega el destinatario a la lista permitida en API Setup.',
  131047: 'Pasaron más de 24 h desde el último mensaje de esa persona: debe escribirle al bot.',
  133010: 'El número del bot no está registrado en la API de la nube.',
};
const explicarError = (codigo) => AYUDA_ERRORES[codigo] || 'Consulta el código en la documentación de errores de Meta.';

function fallo(detalle) {
  console.error(`ERROR de envío: ${detalle}`);
  db.guardarEvento('ultimo_error_envio', detalle);
  return false;
}

async function enviar(destino, contenido) {
  if (!config.ACCESS_TOKEN || !config.PHONE_NUMBER_ID) {
    return fallo('Faltan WHATSAPP_ACCESS_TOKEN o WHATSAPP_PHONE_NUMBER_ID');
  }
  const cuerpo = { messaging_product: 'whatsapp', recipient_type: 'individual', ...contenido };
  // Quien usa nombre de usuario puede llegar sin teléfono: se responde por su ID (BSUID).
  cuerpo[/^\d+$/.test(destino) ? 'to' : 'recipient'] = destino;
  try {
    const r = await fetch(`https://graph.facebook.com/${config.GRAPH_VERSION}/${config.PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(10000),
    });
    if (r.ok) {
      console.log(`Enviado a ...${destino.slice(-4)} (${contenido.type})`);
      return true;
    }
    const error = (await r.json().catch(() => ({}))).error || {};
    return fallo(`HTTP ${r.status} código ${error.code}: ${error.message} -> ${explicarError(error.code)}`);
  } catch (e) {
    return fallo(`Red: ${e.message}`);
  }
}

const texto = (destino, mensaje) => enviar(destino, { type: 'text', text: { body: mensaje.slice(0, 4096) } });

// opciones: [[id, título]]. Máximo 3 botones de 20 caracteres.
async function botones(destino, mensaje, opciones) {
  let cuerpo = mensaje;
  if (cuerpo.length > 1024) { // límite del cuerpo interactivo
    await texto(destino, cuerpo);
    cuerpo = 'Elige una opción:';
  }
  const buttons = opciones.slice(0, 3).map(([id, title]) => ({ type: 'reply', reply: { id, title: title.slice(0, 20) } }));
  return enviar(destino, { type: 'interactive', interactive: { type: 'button', body: { text: cuerpo }, action: { buttons } } });
}

// filas: [[id, título, descripción]]. Máximo 10.
function lista(destino, mensaje, boton, filas) {
  const rows = filas.slice(0, 10).map(([id, t, d]) => ({ id, title: t.slice(0, 24), description: d.slice(0, 72) }));
  return enviar(destino, { type: 'interactive', interactive: {
    type: 'list', body: { text: mensaje.slice(0, 1024) },
    action: { button: boton.slice(0, 20), sections: [{ title: 'Opciones', rows }] },
  } });
}

const imagen = (destino, id, leyenda) => enviar(destino, { type: 'image', image: { id, caption: leyenda.slice(0, 1024) } });

module.exports = { texto, botones, lista, imagen, explicarError };
