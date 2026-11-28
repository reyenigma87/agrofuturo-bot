'use strict';
// Pagos por Yape con verificación manual del administrador, y comandos de administrador.
const crypto = require('node:crypto');
const ciclo = require('./ciclo');
const config = require('./config');
const db = require('./db');
const wa = require('./whatsapp');

const nombrePlan = (clave) => `Plan ${config.NOMBRE_PLAN[clave]}`;

function instrucciones(waId, plan) {
  db.guardarPlanPendiente(waId, plan);
  db.setEstado(waId);
  return wa.texto(waId, `💜 *${nombrePlan(plan)}: S/ ${config.PRECIO_PLAN[plan].toFixed(2)}*\n\n`
    + `1. Realiza el pago por *Yape* de *S/ ${config.PRECIO_PLAN[plan].toFixed(2)}* al *${config.YAPE_NUMERO}*, `
    + `a nombre de *${config.YAPE_NOMBRE}*.\n`
    + '2. Cuando pagues, envíame aquí la *captura del Yape*.\n\n'
    + 'Tu plan se activa cuando confirmemos el pago. Mientras tanto puedes seguir consultando precios. '
    + 'Escribe *cancelar* si ya no deseas el plan.');
}

const pagoEnRevision = (waId) => db.uno("SELECT * FROM af_pagos WHERE wa_id=? AND estado='pendiente'", waId);

async function registrar(waId, plan, { operacion = null, mediaId = null } = {}) {
  const pendiente = pagoEnRevision(waId);
  if (pendiente && pendiente.plan === plan) {
    if (mediaId) db.ejecutar('UPDATE af_pagos SET media_id=? WHERE codigo=?', mediaId, pendiente.codigo);
    await notificarAdmin(pendiente.codigo);
    return wa.texto(waId, '⏳ Tu pago ya está en revisión. Te avisaremos apenas se verifique.');
  }
  const codigo = crypto.randomBytes(4).toString('hex');
  try {
    db.transaccion(() => {
      // Si cambió de plan, el aviso anterior deja de valer.
      if (pendiente) {
        db.ejecutar("UPDATE af_pagos SET estado='rechazado', resuelto=? WHERE codigo=?", db.ahora(), pendiente.codigo);
      }
      db.ejecutar('INSERT INTO af_pagos (codigo,wa_id,plan,monto,operacion,media_id,creado) VALUES (?,?,?,?,?,?,?)',
        codigo, waId, plan, config.PRECIO_PLAN[plan], operacion, mediaId, db.ahora());
    });
  } catch (e) {
    if (!/UNIQUE/i.test(e.message)) throw e;
    return wa.texto(waId, '⚠️ Ese número de operación ya fue registrado. Envíame la captura del Yape.');
  }
  const avisado = await notificarAdmin(codigo);
  const extra = avisado ? '' : '\nSi demora, avisa en nuestro stand.';
  return wa.texto(waId, `✅ Recibimos tu comprobante del ${nombrePlan(plan)}. Tu Yape está *en revisión*.\n`
    + `Te confirmaremos por este chat.${extra}`);
}

// Envía los botones Confirmar / Rechazar al WhatsApp personal del administrador.
async function notificarAdmin(codigo) {
  if (!config.ADMIN_WHATSAPP) {
    console.error(`ADMIN_PHONE no está configurado: no se puede avisar del pago ${codigo}`);
    return false;
  }
  const p = db.uno('SELECT p.*, u.nombre FROM af_pagos p JOIN af_usuarios u USING (wa_id) WHERE codigo=?', codigo);
  if (p.media_id) await wa.imagen(config.ADMIN_WHATSAPP, p.media_id, `Captura del Yape de ${p.wa_id}`);
  // WhatsApp limita cada botón a 20 caracteres: la opción negativa va abreviada.
  return wa.botones(config.ADMIN_WHATSAPP, '💰 *Hay un Yape en revisión*\n'
    + `Cliente: ${p.nombre || 'Sin nombre'}\nNúmero: ${p.wa_id}\n`
    + `Plan solicitado: ${nombrePlan(p.plan)}\nMonto: S/ ${p.monto.toFixed(2)}\n`
    + `${p.operacion ? `Operación: ${p.operacion}\n` : ''}`
    + '\nRevisa tu app Yape. ¿Te llegó el dinero?\n• *Sí me llegó*\n• *No, aún no lo he recibido*',
  [[`pago:ok:${codigo}`, 'Sí me llegó'], [`pago:no:${codigo}`, 'No, aún no']]);
}

function activar(waId, plan) {
  const u = db.usuario(waId);
  const vence = ciclo.nuevoVencimiento(u.pagado_hasta);
  db.ejecutar("UPDATE af_usuarios SET plan=?, pagado_hasta=?, estado=NULL, datos='{}' WHERE wa_id=?", plan, vence, waId);
  db.borrarPlanPendiente(waId);
  return vence;
}

async function resolver(admin, codigo, confirmar) {
  let cambiados = 0;
  let vence = null;
  // Pago y suscripción cambian juntos; solo la primera pulsación del botón tiene efecto.
  db.transaccion(() => {
    if (confirmar) {
      // También vale "Sí me llegó" después de "No, aún no", si es el último comprobante del cliente.
      cambiados = db.ejecutar("UPDATE af_pagos SET estado='confirmado', resuelto=? WHERE codigo=? AND estado<>'confirmado'"
        + ' AND rowid=(SELECT MAX(x.rowid) FROM af_pagos x WHERE x.wa_id=af_pagos.wa_id)', db.ahora(), codigo);
    } else {
      cambiados = db.ejecutar("UPDATE af_pagos SET estado='rechazado', resuelto=? WHERE codigo=? AND estado='pendiente'",
        db.ahora(), codigo);
    }
    if (cambiados && confirmar) {
      const pago = db.uno('SELECT wa_id, plan FROM af_pagos WHERE codigo=?', codigo);
      vence = activar(pago.wa_id, pago.plan);
    }
  });
  const p = db.uno('SELECT * FROM af_pagos WHERE codigo=?', codigo);
  if (!cambiados) {
    const situacion = { confirmado: 'confirmado', pendiente: 'pendiente', rechazado: 'marcado como no recibido o reemplazado' };
    return wa.texto(admin, p ? `Ese pago ya estaba ${situacion[p.estado]}.`
      : 'No encuentro ese pago (la base pudo reiniciarse). Usa: activar NUMERO PLAN');
  }
  let ok;
  let resumen;
  if (confirmar) {
    ok = await wa.botones(p.wa_id, `🎉 *Pago confirmado.* Tu ${nombrePlan(p.plan)} está activo hasta el *${ciclo.fmt(vence)}* `
      + `(gracia hasta el ${ciclo.fmt(ciclo.finDeGracia(vence))}).`, [['menu', 'Ver menú']]);
    resumen = `✅ Confirmado: ${p.wa_id}, ${nombrePlan(p.plan)}, vence ${ciclo.fmt(vence)}.`;
  } else {
    ok = await wa.botones(p.wa_id, `⏳ Aún no hemos recibido tu Yape de S/ ${p.monto.toFixed(2)}, así que tu `
      + `${nombrePlan(p.plan)} *todavía no está activo*. Revisa el pago al ${config.YAPE_NUMERO} y vuelve a enviar la captura.`,
    [['menu', 'Ver menú']]);
    resumen = `Anotado: aún no recibido. ${p.wa_id} no fue activado.`;
  }
  return wa.texto(admin, resumen + (ok ? '' : '\n⚠️ No pude notificar al agricultor.'));
}

const AYUDA_ADMIN = '🛠️ *Comandos de administrador*\n• pendientes\n• usuarios\n'
  + '• activar 987654321 premium\n• suspender 987654321\n• fecha 2026-12-06 (simula fecha)\n• fecha real';

async function comandoAdmin(admin, texto) {
  const t = texto.toLowerCase().trim();
  let m;
  if (t === 'admin') {
    await wa.texto(admin, `${AYUDA_ADMIN}\n\nFecha del sistema: ${ciclo.fmt(ciclo.hoy())}`);
  } else if (t === 'pendientes') {
    const filas = db.todos("SELECT codigo FROM af_pagos WHERE estado='pendiente' ORDER BY creado LIMIT 10");
    if (!filas.length) await wa.texto(admin, 'No hay pagos pendientes.');
    for (const f of filas) await notificarAdmin(f.codigo);
  } else if (t === 'usuarios') {
    const filas = db.todos('SELECT wa_id, plan, pagado_hasta FROM af_usuarios ORDER BY creado DESC LIMIT 20');
    await wa.texto(admin, filas.map((f) => `${f.wa_id}: ${f.plan || '-'} / ${ciclo.estado(f.pagado_hasta)}`).join('\n')
      || 'Sin usuarios.');
  } else if ((m = t.match(/^activar\s+(\+?[\d ]{9,16}?)\s+(basico|básico|premium|pro)$/))) {
    const numero = config.normalizarNumero(m[1]);
    const plan = ['premium', 'pro'].includes(m[2]) ? 'premium' : 'basico';
    const vence = activar(numero, plan);
    db.ejecutar("UPDATE af_pagos SET estado='confirmado', resuelto=? WHERE wa_id=? AND plan=? AND estado='pendiente'",
      db.ahora(), numero, plan);
    await wa.texto(admin, `✅ ${numero}: ${nombrePlan(plan)} hasta ${ciclo.fmt(vence)}.`);
    await wa.texto(numero, `🎉 Tu ${nombrePlan(plan)} está activo hasta el ${ciclo.fmt(vence)}. Escribe *menu*.`);
  } else if ((m = t.match(/^suspender\s+(\+?[\d ]{9,16})$/))) {
    const numero = config.normalizarNumero(m[1]);
    const n = db.ejecutar("UPDATE af_usuarios SET pagado_hasta='2000-01-30' WHERE wa_id=? AND plan IS NOT NULL", numero);
    await wa.texto(admin, n ? `Suspendido ${numero}.` : 'Ese número no tiene plan.');
  } else if ((m = t.match(/^fecha\s+(real|\d{4}-\d{2}-\d{2})$/))) {
    const valor = m[1] === 'real' ? '' : m[1];
    if (valor && !ciclo.esFecha(valor)) return wa.texto(admin, 'Fecha inválida. Usa AAAA-MM-DD.');
    db.guardarEvento('fecha_simulada', valor);
    await wa.texto(admin, `Fecha del sistema: ${ciclo.fmt(ciclo.hoy())}${valor ? ' (simulada)' : ''}`);
  } else {
    await wa.texto(admin, AYUDA_ADMIN);
  }
  return true;
}

module.exports = { pagoEnRevision, instrucciones, registrar, resolver, comandoAdmin };
