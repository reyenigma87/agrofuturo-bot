'use strict';
// Conversación del bot: menús, permisos por plan y flujos paso a paso.
const calc = require('./calculadora');
const ciclo = require('./ciclo');
const config = require('./config');
const db = require('./db');
const pagos = require('./pagos');
const precios = require('./precios');
const wa = require('./whatsapp');
const ASESORIA = require('./data/asesoria.json');

const SALUDOS = new Set(['hola', 'holi', 'menu', 'inicio', 'empezar', 'buenas', 'buenos dias', 'buenas tardes',
  'buenas noches', 'volver']);
const FUNCIONES_PREMIUM = new Set(['asesoria', 'datos', 'mercados', 'neta']);
const COMANDOS_ADMIN = new Set(['admin', 'pendientes', 'usuarios', 'activar', 'suspender', 'fecha']);

const dinero = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// tipo: 'texto', 'opcion' (botón o lista), 'imagen' u 'otro'.
async function manejar(waId, nombre, tipo, contenido, mediaId = null, adminSeguro = false) {
  const esNuevo = !db.uno('SELECT 1 FROM af_usuarios WHERE wa_id=?', waId);
  const u = db.usuario(waId, nombre);
  const esAdmin = Boolean(config.ADMIN_WHATSAPP) && waId === config.ADMIN_WHATSAPP;
  const t = precios.normalizar(contenido).replace(/^[ .!¡?¿,]+|[ .!¡?¿,]+$/g, '');

  // 1) Acciones del administrador
  if (tipo === 'opcion' && contenido.startsWith('pago:')) {
    const p = contenido.split(':');
    if (!esAdmin || p.length !== 3 || !['ok', 'no'].includes(p[1])) return wa.texto(waId, 'No tienes permiso para esa acción.');
    if (!adminSeguro) return wa.texto(waId, '🔒 Configura META_APP_SECRET en Render para confirmar pagos.');
    return pagos.resolver(waId, p[2], p[1] === 'ok');
  }
  if (esAdmin && tipo === 'texto' && COMANDOS_ADMIN.has(t.split(' ')[0])) {
    if (!adminSeguro) return wa.texto(waId, '🔒 Configura META_APP_SECRET en Render para usar comandos.');
    return pagos.comandoAdmin(waId, contenido);
  }

  // El administrador también puede responder escribiendo, si hay un solo pago en revisión.
  const respuesta = /^si,? (ya )?me llego$/.test(t) ? true : (/^no,? aun no( (lo )?he recibido)?$/.test(t) ? false : null);
  if (esAdmin && tipo === 'texto' && respuesta !== null) {
    const filas = db.todos("SELECT codigo FROM af_pagos WHERE estado='pendiente'");
    if (filas.length === 1) {
      if (!adminSeguro) return wa.texto(waId, '🔒 Configura META_APP_SECRET en Render para confirmar pagos.');
      return pagos.resolver(waId, filas[0].codigo, respuesta);
    }
    if (filas.length > 1) return wa.texto(waId, 'Hay varios pagos en revisión: usa los botones o escribe *pendientes*.');
  }

  // 2) Imágenes (captura de Yape) y otros formatos
  if (tipo === 'imagen') {
    const plan = db.planPendiente(waId);
    if (plan) return pagos.registrar(waId, plan, { mediaId });
    return ofrecerPlanes(waId, 'Recibí tu imagen. Si es la captura de un Yape, primero elige el plan que pagaste y vuelve a enviarla.');
  }
  if (tipo === 'otro') return wa.texto(waId, 'Por ahora solo entiendo texto, botones y capturas de Yape. Escribe *menu*.');

  // 3) Comandos globales
  if (tipo === 'texto' && SALUDOS.has(t)) {
    db.setEstado(waId);
    return menu(u);
  }
  if (t === 'cancelar' || t === 'salir') {
    db.setEstado(waId);
    if (!pagos.pagoEnRevision(waId)) db.borrarPlanPendiente(waId);
    return wa.botones(waId, 'Operación cancelada.', [['menu', 'Ver menú']]);
  }
  if (tipo === 'opcion') {
    db.setEstado(waId);
    return opcion(u, contenido);
  }

  if (u.estado === 'pregunta_asesor') return continuar(u, contenido, t);

  // Número de operación escrito en lugar de la captura.
  const pendiente = db.planPendiente(waId);
  if (pendiente && !['cantidad', 'costo'].includes(u.estado) && /^\d[\d -]{4,}\d$/.test(t)) {
    const operacion = t.replace(/\D/g, '');
    if (operacion.length >= 6 && operacion.length <= 20) return pagos.registrar(waId, pendiente, { operacion });
  }

  const cultivo = precios.buscarProducto(t);
  // 4) Respuestas sobre planes, en lenguaje natural
  const decision = cultivo ? null : decidirPlan(t, u.estado);
  if (decision) {
    db.setEstado(waId);
    if (decision === 'no') return consultaLibre(waId);
    if (decision === 'elegir') return ofrecerPlanes(waId);
    return pagos.instrucciones(waId, decision);
  }

  const intencion = detectarIntencion(t);
  const enOferta = ['oferta', 'elegir_plan'].includes(u.estado);
  // 5) Respuesta a un flujo en curso
  if (u.estado && !enOferta && !intencion) return continuar(u, contenido, t);
  if (u.estado) db.setEstado(waId);
  // 6) Texto libre
  if (pendiente && intencion === 'pagar') return pagos.instrucciones(waId, pendiente);
  if (['precio', 'ganancia', 'neta', 'mercados', 'asesoria'].includes(intencion)) return iniciar(u, intencion, cultivo);
  if (intencion) return opcion(u, intencion);
  if (cultivo) return iniciar(u, 'precio', cultivo);
  if (esNuevo || /^(hola|buen[oa]s)\b/.test(t)) return menu(u);
  return wa.botones(waId, 'Puedes escribirme con libertad 🌱. Para consultar un precio, escribe el nombre del cultivo '
    + '(por ejemplo, *papa*).', [['menu', 'Ver menú'], ['planes', 'Ver planes']]);
}

// ---------------- Lectura flexible de la elección de plan ----------------

// Recibe texto en minúsculas y sin tildes. Devuelve 'basico', 'premium', 'elegir', 'no' o null.
function decidirPlan(texto, estado) {
  const enOferta = ['oferta', 'elegir_plan'].includes(estado);
  const conCortesia = texto.replace(/[¿?¡!]/g, '').replace(/\s+/g, ' ').trim();
  const limpio = conCortesia.replace(/\b(por favor|porfavor|porfa|muchas gracias|gracias)\b/g, '')
    .replace(/[ ,.]+$/, '').trim();
  // Quita lo que se rechaza: "no quiero el premium, sino el básico" -> queda "básico".
  const sinRechazos = limpio.replace(
    /\bno (me )?(quiero|quisiera|deseo|interesa|gustaria)\b[^,.;]*?\b(premium|pro|basico)\b/g, '');
  const premium = /\b(premium|pro)\b/.test(sinRechazos);
  const basico = /\bbasico\b/.test(sinRechazos);
  const pregunta = /\b(cuanto|cuesta|incluye|diferencia|informacion|como funciona|que (es|trae|ofrece|tiene)|cuales?)\b/.test(limpio);
  const compra = /\b(quiero|quisiera|deseo|gustaria|compr\w+|contrat\w+|adquir\w+|elijo|escojo|prefiero|activa\w*|suscrib\w+|interesa|dame|pagar|pago|mejorar|renovar)\b/;
  const soloNombre = /^((el|al|un|plan|servicio|si|ok|ya),? )*(premium|pro|basico)$/.test(sinRechazos.trim());

  if ((premium || basico) && !pregunta && (enOferta || soloNombre || compra.test(sinRechazos) || /\bsino\b/.test(sinRechazos))) {
    if (premium && basico) return 'elegir';
    return premium ? 'premium' : 'basico';
  }
  const rechazo = /\bno (me )?(quiero|quisiera|deseo|interesa|gustaria)\b/.test(limpio)
    || /^(no gracias|no, gracias)/.test(conCortesia)
    || (enOferta && /^(no|nop|nel|negativo|ahora no|todavia no|aun no|por ahora no|luego|despues)\b(?! (entiendo|se)\b)/.test(limpio));
  if (rechazo) return 'no';
  if (pregunta) return null;
  if (/\b(compr|contrat|adquir|suscrib)\w*(lo|la)?\b/.test(limpio)
    || /\b(quiero|quisiera|deseo|gustaria|interesa)\b.*\b(plan|planes|servicio|suscripcion)\b/.test(limpio)) return 'elegir';
  if (enOferta && !detectarIntencion(limpio)
    && /^(si+|claro|ok|okey|dale|ya|por supuesto|de acuerdo|acepto|quiero|me gustaria|me interesa)\b/.test(limpio)) return 'elegir';
  return null;
}

function ofrecerPlanes(waId, introduccion = '¡Genial! Estos son nuestros planes mensuales:') {
  db.setEstado(waId, 'elegir_plan');
  return wa.botones(waId, `${introduccion}\n\n`
    + `🌱 *Plan Básico — S/ ${config.PRECIO_PLAN.basico.toFixed(2)}*\nPrecios del mercado principal y ganancia bruta.\n\n`
    + `⭐ *Plan Premium — S/ ${config.PRECIO_PLAN.premium.toFixed(2)}*\nTodo lo del Básico, ganancia neta, precio sugerido, `
    + 'dónde vender y asesoría.\n\n¿Cuál eliges?',
  [['plan:basico', 'Plan Básico'], ['plan:premium', 'Plan Premium']]);
}

const consultaLibre = (waId) => wa.texto(waId, '¡Sin problema! 😊 Puedes seguir consultando precios libremente: '
  + 'escribe el nombre del cultivo (por ejemplo, *papa* o *mango*). Si luego quieres un plan, escribe *planes*.');

function bienvenida(u) {
  db.setEstado(u.wa_id, 'oferta');
  const aviso = ciclo.estado(u.pagado_hasta) === 'suspendido' ? `${resumenEstado(u)}\n\n` : '';
  return wa.botones(u.wa_id, `👋 ¡Hola! Soy *AgroFuturo* 🌱, tu asesor de confianza.\n\n`
    + 'Te ayudo con tus consultas diarias de precios de cultivos, tomando como referencia boletines del MIDAGRI '
    + '(cada precio muestra su fuente y fecha), y te oriento sobre dónde y a qué precio vender.\n\n'
    + `${aviso}`
    + `🌱 *Servicio Básico (S/ ${config.PRECIO_PLAN.basico.toFixed(2)} al mes):* precios y ganancia bruta.\n`
    + `⭐ *Servicio Premium (S/ ${config.PRECIO_PLAN.premium.toFixed(2)} al mes):* ganancia neta, precio sugerido, `
    + 'dónde vender y asesoría.\n\n'
    + 'Puedes consultar precios gratis escribiendo el nombre del cultivo.\n*¿Deseas iniciar un plan?*',
  [['quiero:si', 'Sí quiero'], ['quiero:no', 'No quiero']]);
}

const REGLAS = [
  ['pagar', /\b(pagar|pague|pago|yape\w*|renovar|mejorar)\b/],
  ['planes', /\b(plan|planes|suscripcion|premium|pro|basico)\b/],
  ['estado', /\b(estado|vencimiento|vence|mi cuenta)\b/],
  ['neta', /\b(neta|precio sugerido|margen)\b/],
  ['mercados', /\b(donde (vender|vendo)|en que mercado|comparar)\b|^mercados?$/],
  ['ganancia', /\b(ganancia|ganar|calcular|calculadora|bruta)\b/],
  ['precio', /\b(precios?|cuanto (esta|cuesta|vale))\b/],
  ['asesoria', /\b(asesoria|asesor|consejos?)\b/],
  ['datos', /\b(historial|mis datos)\b/],
  ['ayuda', /\bayuda\b/],
];
const detectarIntencion = (t) => (REGLAS.find(([, patron]) => patron.test(t)) || [null])[0];

// ---------------- Menús e información ----------------

function resumenEstado(u) {
  const est = ciclo.estado(u.pagado_hasta);
  if (est === 'sin_plan') return 'Aún no tienes un plan activo.';
  const plan = config.NOMBRE_PLAN[u.plan];
  if (est === 'activo') return `✅ Plan ${plan} activo. Vence el ${ciclo.fmt(u.pagado_hasta)}.`;
  if (est === 'gracia') {
    return `⚠️ Tu Plan ${plan} venció el ${ciclo.fmt(u.pagado_hasta)}. Estás en periodo de gracia: `
      + `paga hasta el ${ciclo.fmt(ciclo.finDeGracia(u.pagado_hasta))} para no ser suspendido.`;
  }
  return `⛔ Plan ${plan} suspendido por falta de pago. Escribe *pagar* para reactivarlo.`;
}

function menu(u) {
  if (['sin_plan', 'suspendido'].includes(ciclo.estado(u.pagado_hasta))) return bienvenida(u);
  const saludo = `👋 ¡Hola${u.nombre ? ` ${u.nombre}` : ''}! Soy el asistente de *AgroFuturo* 🌱\n\n${resumenEstado(u)}`;
  const marca = u.plan === 'premium' ? '' : '🔒 ';
  return wa.lista(u.wa_id, saludo, 'Abrir menú', [
    ['precio', 'Consultar precio', 'Precio mayorista de referencia'],
    ['ganancia', 'Ganancia bruta', 'Cantidad x precio del mercado principal'],
    ['neta', `${marca}Ganancia neta`, 'Resta tu cosecha y sugiere precio'],
    ['mercados', `${marca}Dónde vender`, 'Compara mercados'],
    ['asesoria', `${marca}Asesoría`, 'Recomendaciones y consultas'],
    ['datos', `${marca}Mis datos`, 'Historial de tus cálculos'],
    ['estado', 'Mi plan', 'Estado y vencimiento'],
    ['planes', 'Planes', 'Compara Básico y Premium'],
    ['pagar', 'Pagar con Yape', 'Activar, renovar o mejorar'],
  ]);
}

const textoPlanes = () => '📋 *Planes mensuales AgroFuturo*\n\n'
  + `🌱 *Básico: S/ ${config.PRECIO_PLAN.basico.toFixed(2)}*\n`
  + '• Precios del mercado mayorista de mayor demanda\n• Cálculo de ganancia bruta\n\n'
  + `⭐ *Premium (Pro): S/ ${config.PRECIO_PLAN.premium.toFixed(2)}*\n`
  + '• Todo lo del Básico\n• Asesoría completa y consulta de datos\n'
  + '• Ganancia neta (descontando tu costo de cosecha)\n'
  + '• Precio sugerido con 50% de margen\n• En qué mercado vender\n\n'
  + `Vence el día ${config.DIA_VENCIMIENTO} (fin de mes en febrero), con gracia hasta el día `
  + `${config.DIA_FIN_GRACIA}. Desde el día ${config.DIA_FIN_GRACIA + 1} se suspende.`;

async function opcion(u, op) {
  const id = u.wa_id;
  if (op === 'menu') return menu(u);
  if (op === 'quiero:si') return ofrecerPlanes(id);
  if (op === 'quiero:no') return consultaLibre(id);
  if (op === 'planes') {
    return wa.botones(id, textoPlanes(), [['plan:basico', 'Elegir Básico'], ['plan:premium', 'Elegir Premium'], ['menu', 'Menú']]);
  }
  if (op === 'pagar') return ofrecerPlanes(id, '¿Qué plan vas a pagar?');
  if (op === 'plan:basico' || op === 'plan:premium') return pagos.instrucciones(id, op.split(':')[1]);
  if (op === 'estado') return wa.botones(id, resumenEstado(u), [['pagar', 'Pagar o renovar'], ['menu', 'Menú']]);
  if (op === 'ayuda') {
    return wa.botones(id, 'ℹ️ Escribe por ejemplo:\n• *precio papa*\n• *ganancia cebolla*\n'
      + '• *ganancia neta papa* (Premium)\n• *donde vender tomate* (Premium)\n• *planes*, *pagar*, *estado*, *cancelar*',
    [['menu', 'Ver menú']]);
  }
  if (['precio', 'ganancia', 'neta', 'mercados', 'asesoria', 'datos'].includes(op)) return iniciar(u, op);
  if (op === 'asesor') {
    if (!(await permitido(u, 'asesoria'))) return null;
    db.setEstado(id, 'pregunta_asesor');
    return wa.texto(id, '✍️ Escribe tu consulta en un solo mensaje.');
  }
  return menu(u);
}

// ---------------- Permisos y flujos ----------------

// Consultar precios es libre; las demás funciones requieren plan.
async function permitido(u, funcion) {
  const est = ciclo.estado(u.pagado_hasta);
  if (funcion !== 'precio' && (est === 'sin_plan' || est === 'suspendido')) {
    const motivo = est === 'suspendido' ? resumenEstado(u) : 'Esa función forma parte de nuestros planes.';
    await ofrecerPlanes(u.wa_id, `${motivo}\nLa consulta de precios sigue libre: escribe el nombre del cultivo.`);
    return false;
  }
  if (FUNCIONES_PREMIUM.has(funcion) && u.plan !== 'premium') {
    await wa.botones(u.wa_id, `🔒 Esa función es del *Plan Premium*.\n\n${textoPlanes()}`
      + '\n\n👉 Para mejorar, toca *Mejorar a Premium*, paga por Yape y envía la captura.',
    [['plan:premium', 'Mejorar a Premium'], ['menu', 'Menú']]);
    return false;
  }
  if (est === 'gracia') await wa.texto(u.wa_id, resumenEstado(u));
  return true;
}

async function iniciar(u, funcion, cultivo = null) {
  if (!(await permitido(u, funcion))) return null;
  if (funcion === 'datos') return mostrarDatos(u);
  if (!cultivo) {
    const nombres = precios.productos().map((p) => p.producto).join(', ');
    if (!nombres) return wa.texto(u.wa_id, 'Los precios no están disponibles por ahora.');
    db.setEstado(u.wa_id, 'cultivo', { funcion });
    return wa.texto(u.wa_id, `🌾 ¿Sobre qué cultivo? Escribe su nombre.\n\nDisponibles: ${nombres}.`);
  }
  return conCultivo(u, funcion, cultivo);
}

const nombreMercado = (m) => (m.tipo === 'demo' ? `${m.mercado} (simulado)` : m.mercado);
const AVISO_SIMULADO = '\n⚠️ Los precios marcados como (simulado) son inventados para la demostración.';
const lineaFuente = (p) => `${p.tipo === 'demo' ? '⚠️ DATO SIMULADO' : 'Referencial'}, ${p.fuente}, ${ciclo.fmt(p.fecha)}`;

function conCultivo(u, funcion, cultivo) {
  const id = u.wa_id;
  const p = precios.principal(cultivo);
  db.setEstado(id);
  if (!p) return wa.texto(id, 'Ese cultivo ya no está en la lista. Escribe *menu*.');
  if (funcion === 'precio') {
    return wa.botones(id, `💲 *${p.producto}*: S/ ${p.precio_kg.toFixed(2)} por kg\n`
      + `Mercado de mayor demanda: ${p.mercado}\n_${lineaFuente(p)}_`, [['ganancia', 'Calcular ganancia'], ['menu', 'Menú']]);
  }
  if (funcion === 'mercados') {
    const filas = precios.mercados(cultivo);
    const cuerpo = filas.map((m, i) => `${i + 1}. ${nombreMercado(m)}: S/ ${m.precio_kg.toFixed(2)}/kg`).join('\n');
    const consejo = filas.length > 1 ? `👉 Mayor precio: *${nombreMercado(filas[0])}*.`
      : 'ℹ️ Solo tengo precio de este cultivo en ese mercado; no hay otro para comparar.';
    const aviso = filas.some((m) => m.tipo === 'demo') ? AVISO_SIMULADO : '';
    return wa.botones(id, `📍 *Dónde vender ${p.producto}*\n${cuerpo}\n\n`
      + `${consejo} Resta el flete antes de decidir.${aviso}\nFecha: ${ciclo.fmt(filas[0].fecha)}`,
    [['neta', 'Ganancia neta'], ['menu', 'Menú']]);
  }
  if (funcion === 'asesoria') {
    const consejos = ASESORIA[cultivo] || ASESORIA.general;
    const extra = ASESORIA.general.filter((c) => !consejos.includes(c)).slice(-2);
    const cuerpo = [...consejos, ...extra].map((c) => `• ${c}`).join('\n');
    return wa.botones(id, `🧑‍🌾 *Asesoría: ${p.producto}*\n${cuerpo}`,
      [['asesor', 'Preguntar a asesor'], ['mercados', 'Dónde vender'], ['menu', 'Menú']]);
  }
  db.setEstado(id, 'cantidad', { funcion, cultivo });
  return wa.texto(id, `⚖️ ¿Cuántos *kilos* de ${p.producto} vas a vender? (Ej: 500 o 2 toneladas)`);
}

async function continuar(u, original, t) {
  const { wa_id: id, estado, datos } = u;
  if (estado === 'pregunta_asesor') {
    db.setEstado(id);
    if (!(await permitido(u, 'asesoria'))) return null;
    const enviado = config.ADMIN_WHATSAPP && await wa.texto(config.ADMIN_WHATSAPP,
      `🧑‍🌾 Consulta Premium de ${u.nombre || ''} (${id}):\n${original.slice(0, 800)}`);
    return wa.texto(id, enviado ? '✅ Enviamos tu consulta a un asesor. Te responderá pronto.'
      : 'No pude contactar al asesor. Inténtalo más tarde.');
  }
  if (!['cultivo', 'cantidad', 'costo'].includes(estado)) {
    db.setEstado(id);
    return menu(u);
  }
  const { funcion } = datos;
  if (!(await permitido(u, funcion))) return null;
  if (estado === 'cultivo') {
    const cultivo = precios.buscarProducto(t);
    if (!cultivo) return wa.texto(id, 'No tengo ese cultivo. Escribe uno de la lista o *cancelar*.');
    return conCultivo(u, funcion, cultivo);
  }
  const p = precios.principal(datos.cultivo);
  if (!p) {
    db.setEstado(id);
    return wa.texto(id, 'Ese cultivo ya no está en la lista. Escribe *menu*.');
  }
  if (estado === 'cantidad') {
    const kg = calc.leerNumero(original, true);
    if (!kg) return wa.texto(id, 'Escribe una cantidad válida en kilos, por ejemplo *500*.');
    if (funcion === 'ganancia') return resultadoBruto(u, p, kg);
    db.setEstado(id, 'costo', { funcion, cultivo: p.clave, kg });
    return wa.texto(id, `🧾 ¿Cuál es tu *costo total de cosecha* en soles para esos ${dinero(kg)} kg? (Ej: 800)`);
  }
  const costo = calc.leerNumero(original);
  if (costo === null) return wa.texto(id, 'Escribe el costo en soles, solo el número. Ejemplo: *800*.');
  return resultadoNeto(u, p, datos.kg, costo);
}

const guardarConsulta = (id, resumen) => db.ejecutar(
  'INSERT INTO af_consultas (wa_id, resumen, fecha) VALUES (?,?,?)', id, resumen, ciclo.hoy());

function resultadoBruto(u, p, kg) {
  const bruta = calc.gananciaBruta(kg, p.precio_kg);
  db.setEstado(u.wa_id);
  guardarConsulta(u.wa_id, `${p.producto} ${dinero(kg)} kg: bruta S/ ${dinero(bruta)}`);
  return wa.botones(u.wa_id, `📈 *Ganancia bruta: ${p.producto}*\n`
    + `${dinero(kg)} kg × S/ ${p.precio_kg.toFixed(2)} = *S/ ${dinero(bruta)}*\n`
    + `Mercado: ${p.mercado}\n_${lineaFuente(p)}_\nNo descuenta costos, flete ni comisiones.`,
  [['ganancia', 'Otro cálculo'], ['neta', 'Ganancia neta'], ['menu', 'Menú']]);
}

function resultadoNeto(u, p, kg, costo) {
  const r = calc.analisisPremium(kg, costo, precios.mercados(p.clave));
  const [mejor] = r.ranking;
  const base = r.ranking.find((m) => m.principal);
  db.setEstado(u.wa_id);
  guardarConsulta(u.wa_id, `${p.producto} ${dinero(kg)} kg: neta S/ ${dinero(mejor.neta)} en ${nombreMercado(mejor)}`);
  const filas = r.ranking.map((m) => `• ${nombreMercado(m)}: S/ ${dinero(m.neta)}`).join('\n');
  const alcanza = mejor.precio_kg >= r.precioSugerido;
  let consejo = `👉 La mejor opción es *${nombreMercado(mejor)}*, pero no alcanza el 50% de margen.`;
  if (mejor.neta < 0) consejo = '⚠️ Con estos precios ningún mercado cubre tu costo de cosecha.';
  else if (alcanza) consejo = `👉 Vende en *${nombreMercado(mejor)}*: supera tu precio sugerido.`;
  if (r.ranking.length === 1) consejo += '\nℹ️ Es el único mercado con precio para este cultivo.';
  const aviso = r.ranking.some((m) => m.tipo === 'demo') ? AVISO_SIMULADO : '';
  return wa.botones(u.wa_id, `⭐ *Análisis Premium: ${p.producto}*\n`
    + `Cantidad: ${dinero(kg)} kg | Costo de cosecha: S/ ${dinero(costo)}\n\n`
    + `*${base.mercado}*\nBruta: S/ ${dinero(base.bruta)}\nNeta: S/ ${dinero(base.neta)}\n\n`
    + `Costo por kg: S/ ${r.costoKg.toFixed(2)}\n`
    + `💡 Precio sugerido (costo + 50%): *S/ ${r.precioSugerido.toFixed(2)}/kg*\n\n`
    + `*Ganancia neta por mercado*\n${filas}\n\n${consejo}\n`
    + `No incluye flete ni comisiones. Precios al ${ciclo.fmt(base.fecha)}.${aviso}`,
  [['neta', 'Otro cálculo'], ['asesoria', 'Asesoría'], ['menu', 'Menú']]);
}

function mostrarDatos(u) {
  const filas = db.todos('SELECT resumen, fecha FROM af_consultas WHERE wa_id=? ORDER BY id DESC LIMIT 5', u.wa_id);
  const historial = filas.map((f) => `• ${ciclo.fmt(f.fecha)}: ${f.resumen}`).join('\n') || 'Aún no tienes cálculos.';
  return wa.botones(u.wa_id, `🗂️ *Tus datos*\n${resumenEstado(u)}\n\n*Últimos cálculos*\n${historial}`,
    [['mercados', 'Comparar precios'], ['menu', 'Menú']]);
}

module.exports = { manejar };
