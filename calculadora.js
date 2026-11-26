'use strict';
// Cálculos de ganancia. Sin efectos secundarios: fáciles de probar y explicar.
const config = require('./config');

const MAXIMO = 10000000;
const redondear = (v) => Math.round((v + Math.sign(v) * Number.EPSILON) * 100) / 100;

// Entiende '500', '1,500', '2,5', 'S/ 800' y, para cantidades, '3 toneladas'.
function leerNumero(texto, esCantidad = false) {
  let t = String(texto || '').toLowerCase().trim().replace('s/.', '').replace('s/', '').trim();
  let factor = 1;
  if (esCantidad) {
    const m = t.match(/^(.*?)\s*(kg|kilos?|kilogramos?|tn|toneladas?|t)?$/);
    if (!m) return null;
    [, t] = m;
    if (m[2] && m[2].startsWith('t')) factor = 1000;
  } else {
    t = t.replace(/\s*(soles|sol)$/, '');
  }
  t = t.trim();
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) || /^\d{1,3}( \d{3})+$/.test(t)) t = t.replace(/[, ]/g, '');
  else if (/^\d+,\d{1,2}$/.test(t)) t = t.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const v = Number(t) * factor;
  return Number.isFinite(v) && v >= 0 && v <= MAXIMO ? v : null;
}

const gananciaBruta = (kg, precioKg) => redondear(kg * precioKg);

// mercados: filas de precios. Devuelve costo/kg, precio sugerido y ranking.
function analisisPremium(kg, costoCosecha, mercados) {
  const costoKg = costoCosecha / kg;
  const ranking = mercados.map((m) => {
    const bruta = gananciaBruta(kg, m.precio_kg);
    return { ...m, bruta, neta: redondear(bruta - costoCosecha) };
  }).sort((a, b) => b.neta - a.neta || b.principal - a.principal);
  return { costoKg, precioSugerido: redondear(costoKg * (1 + config.MARGEN)), ranking };
}

module.exports = { leerNumero, gananciaBruta, analisisPremium };
