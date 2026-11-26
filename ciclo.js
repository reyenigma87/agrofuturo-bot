'use strict';
// Ciclo mensual: vence el 30, gracia hasta el 5 y suspensión desde el 6.
// El estado se CALCULA en cada mensaje, así la suspensión es automática sin tareas programadas.
const config = require('./config');
const db = require('./db');

const iso = (anio, mes, dia) => new Date(Date.UTC(anio, mes - 1, dia)).toISOString().slice(0, 10);
const partes = (f) => f.split('-').map(Number);

function esFecha(f) {
  return /^\d{4}-\d{2}-\d{2}$/.test(f) && iso(...partes(f)) === f;
}

function hoy() {
  const simulada = db.leerEvento('fecha_simulada'); // solo para la demostración
  if (simulada && simulada.valor) return simulada.valor;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function vencimientoDelMes(anio, mes) {
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return iso(anio, mes, Math.min(config.DIA_VENCIMIENTO, ultimo));
}

function mesSiguiente(f) {
  const [a, m] = partes(f);
  return m === 12 ? [a + 1, 1] : [a, m + 1];
}

const finDeGracia = (vence) => iso(...mesSiguiente(vence), config.DIA_FIN_GRACIA);

// Devuelve 'sin_plan', 'activo', 'gracia' o 'suspendido'.
function estado(pagadoHasta, fecha = hoy()) {
  if (!pagadoHasta) return 'sin_plan';
  if (fecha <= pagadoHasta) return 'activo';
  return fecha <= finDeGracia(pagadoHasta) ? 'gracia' : 'suspendido';
}

// Vencimiento que corresponde al confirmar un pago de un mes.
function nuevoVencimiento(pagadoHasta, fecha = hoy()) {
  if (['activo', 'gracia'].includes(estado(pagadoHasta, fecha))) {
    return vencimientoDelMes(...mesSiguiente(pagadoHasta)); // renovación
  }
  const [a, m] = partes(fecha);
  const vence = vencimientoDelMes(a, m); // usuario nuevo o suspendido
  const dias = (Date.parse(vence) - Date.parse(fecha)) / 86400000;
  return dias < config.DIAS_MINIMOS_CICLO ? vencimientoDelMes(...mesSiguiente(fecha)) : vence;
}

const fmt = (f) => f.split('-').reverse().join('/');

module.exports = { esFecha, hoy, estado, finDeGracia, nuevoVencimiento, fmt };
