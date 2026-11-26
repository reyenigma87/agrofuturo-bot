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

  // 2) Imágenes (captura de Yape) y otros formatos
  if (tipo === 'imagen') {
    if (u.estado === 'pago_operacion') return pagos.registrar(waId, u.datos.plan, { mediaId });
    return wa.texto(waId, 'Para reportar un pago escribe *pagar* y luego envía la captura.');
  }
  if (tipo === 'otro') return wa.texto(waId, 'Por ahora solo entiendo texto, botones y capturas de Yape. Escribe *menu*.');

  // 3) Comandos globales
  if (tipo === 'texto' && SALUDOS.has(t)) {
    db.setEstado(waId);
    return menu(u);
  }
  if (t === 'cancelar' || t === 'salir') {
    db.setEstado(waId);
    return wa.botones(waId, 'Operación cancelada.', [['menu', 'Ver menú']]);
  }
  if (tipo === 'opcion') {
    db.setEstado(waId);
    return opcion(u, contenido);
  }

  const intencion = detectarIntencion(t);
  // En estos pasos el texto es la respuesta, aunque contenga palabras como "yape" o "precio".
  if (u.estado === 'pregunta_asesor' || (u.estado === 'pago_operacion' && /\d{6}/.test(t))) return continuar(u, contenido, t);
  // 4) Respuesta a un flujo en curso
  if (u.estado && !intencion) return continuar(u, contenido, t);
  if (u.estado) db.setEstado(waId);
  // 5) Texto libre
  const cultivo = precios.buscarProducto(t);
  if (['precio', 'ganancia', 'neta', 'mercados', 'asesoria'].includes(intencion)) return iniciar(u, intencion, cultivo);
  if (intencion) return opcion(u, intencion);
  if (cultivo) return iniciar(u, 'precio', cultivo);
  if (/^(hola|buen[oa]s)\b/.test(t)) return menu(u);
  return wa.botones(waId, 'No entendí tu mensaje 🤔. Prueba con *precio papa*, *ganancia* o *menu*.',
    [['menu', 'Ver menú'], ['planes', 'Ver planes']]);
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
  const saludo = `👋 ¡Hola${u.nombre ? ` ${u.nombre}` : ''}! Soy el asistente de *AgroFuturo* 🌱\n\n${resumenEstado(u)}`;
  if (['sin_plan', 'suspendido'].includes(ciclo.estado(u.pagado_hasta))) {
    return wa.botones(u.wa_id, saludo, [['planes', 'Ver planes'], ['pagar', 'Pagar con Yape'], ['ayuda', 'Ayuda']]);
  }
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
  if (op === 'planes') {
    return wa.botones(id, textoPlanes(), [['plan:basico', 'Elegir Básico'], ['plan:premium', 'Elegir Premium'], ['menu', 'Menú']]);
  }
  if (op === 'pagar') {
    return wa.botones(id, `¿Qué plan vas a pagar?\nBásico: S/ ${config.PRECIO_PLAN.basico.toFixed(2)}\n`
      + `Premium: S/ ${config.PRECIO_PLAN.premium.toFixed(2)}`, [['plan:basico', 'Plan Básico'], ['plan:premium', 'Plan Premium']]);
  }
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

// Verifica pago y plan; si no corresponde, explica qué hacer.
async function permitido(u, funcion) {
  const est = ciclo.estado(u.pagado_hasta);
  if (est === 'sin_plan') {
    await wa.botones(u.wa_id, `Para usar esta función necesitas un plan.\n\n${textoPlanes()}`,
      [['plan:basico', 'Elegir Básico'], ['plan:premium', 'Elegir Premium']]);
    return false;
  }
  if (est === 'suspendido') {
    await wa.botones(u.wa_id, resumenEstado(u), [['pagar', 'Pagar con Yape'], ['planes', 'Ver planes']]);
    return false;
  }
  if (FUNCIONES_PREMIUM.has(funcion) && u.plan !== 'premium') {
    await wa.botones(u.wa_id, `🔒 Esa función es del *Plan Premium*.\n\n${textoPlanes()}`
      + '\n\n👉 Para mejorar, toca *Mejorar a Premium*, paga por Yape y envía tu operación.',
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
  if (estado === 'pago_operacion') {
    const numeros = original.match(/\d(?:[ -]?\d)+/g) || [];
    const operacion = numeros.length === 1 ? numeros[0].replace(/\D/g, '') : '';
    if (operacion.length < 6 || operacion.length > 20) {
      return wa.texto(id, 'Envía solo el *número de operación* (6 dígitos o más) o la captura. Escribe *cancelar* para salir.');
    }
    return pagos.registrar(id, datos.plan, { operacion });
  }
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
  if (!(await permitido(u, funcion))) return db.setEstado(id);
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
