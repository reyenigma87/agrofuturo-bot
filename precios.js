'use strict';
// Carga y consulta de precios desde data/precios.csv.
const fs = require('node:fs');
const config = require('./config');
const db = require('./db');
const { esFecha } = require('./ciclo');

const COLUMNAS = ['producto', 'alias', 'mercado', 'precio_kg', 'fecha', 'fuente', 'tipo', 'principal'];

const normalizar = (texto) => String(texto || '').toLowerCase().normalize('NFKD')
  .replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();

// Lector CSV sencillo: admite comillas dobles y saltos de línea de Windows.
function partirCsv(texto) {
  const filas = [];
  let fila = [];
  let campo = '';
  let comillas = false;
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i += 1; } else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { fila.push(campo); campo = ''; } else if (c === '\n') {
      fila.push(campo); filas.push(fila); fila = []; campo = '';
    } else if (c !== '\r') campo += c;
  }
  if (comillas) throw new Error('hay unas comillas sin cerrar');
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}

// Devuelve { filas, errores }. Si hay un solo error, no se debe cargar nada.
function leerCsv(ruta) {
  let tabla;
  try {
    const texto = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(ruta));
    tabla = partirCsv(texto);
  } catch (e) {
    return { filas: [], errores: [`No se pudo leer el archivo (guárdalo como CSV UTF-8): ${e.message}`] };
  }
  if (!tabla.length || tabla[0].join(',') !== COLUMNAS.join(',')) {
    return { filas: [], errores: [`Encabezado incorrecto. Debe ser exactamente: ${COLUMNAS.join(',')}`] };
  }
  const mapa = new Map();
  const errores = [];
  tabla.slice(1).forEach((valores, i) => {
    if (valores.length === 1 && !valores[0].trim()) return;
    const falla = (m) => errores.push(`Línea ${i + 2}: ${m}`);
    if (valores.length !== COLUMNAS.length) return falla('número de columnas incorrecto (usa punto decimal, no coma)');
    const r = Object.fromEntries(COLUMNAS.map((c, j) => [c, valores[j].trim()]));
    if (!r.producto || !r.mercado || !r.fuente) return falla('producto, mercado y fuente son obligatorios');
    const precio = Number(r.precio_kg);
    if (!/^\d+(\.\d+)?$/.test(r.precio_kg) || !(precio > 0 && precio < 1000)) return falla('precio inválido');
    if (!config.MERCADOS.includes(r.mercado)) {
      return falla(`mercado no admitido. Usa uno de: ${config.MERCADOS.join('; ')}`);
    }
    if (!esFecha(r.fecha)) return falla('fecha inválida (usa AAAA-MM-DD)');
    if (!['referencial', 'demo'].includes(r.tipo)) return falla('tipo debe ser referencial o demo');
    if (!['0', '1'].includes(r.principal)) return falla('principal debe ser 0 o 1');
    const fila = { ...r, clave: normalizar(r.producto), precio_kg: precio, principal: Number(r.principal) };
    const llave = `${fila.clave}|${fila.mercado}`;
    // Si hay historial, queda la fecha más reciente.
    if (!mapa.has(llave) || fila.fecha >= mapa.get(llave).fecha) mapa.set(llave, fila);
  });
  const filas = [...mapa.values()];
  for (const clave of new Set(filas.map((f) => f.clave))) {
    const n = filas.filter((f) => f.clave === clave && f.principal).length;
    if (n !== 1) errores.push(`'${clave}' debe tener exactamente un mercado principal=1 (tiene ${n})`);
  }
  if (!filas.length && !errores.length) errores.push('El archivo no tiene precios');
  return { filas, errores };
}

// Reemplaza los precios solo si TODO el archivo es válido.
function cargar(ruta = config.CSV_PRECIOS) {
  const { filas, errores } = leerCsv(ruta);
  if (errores.length) {
    db.guardarEvento('error_precios', errores.join(' | '));
    return { ok: false, errores };
  }
  db.transaccion(() => {
    db.ejecutar('DELETE FROM af_precios');
    for (const f of filas) {
      db.ejecutar('INSERT INTO af_precios (clave,producto,alias,mercado,precio_kg,fecha,fuente,tipo,principal)'
        + ' VALUES (?,?,?,?,?,?,?,?,?)', f.clave, f.producto, f.alias, f.mercado, f.precio_kg, f.fecha,
      f.fuente, f.tipo, f.principal);
    }
  });
  db.guardarEvento('error_precios', '');
  return { ok: true, errores: [] };
}

const productos = () => db.todos('SELECT clave, producto, alias FROM af_precios WHERE principal=1 ORDER BY clave');

const escapar = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Encuentra un cultivo mencionado como palabra completa (admite alias y plurales).
function buscarProducto(texto) {
  const t = normalizar(texto);
  let mejor = null;
  for (const p of productos()) {
    const nombres = [p.clave, ...p.alias.split('|').map(normalizar).filter(Boolean)];
    for (const n of nombres) {
      if (new RegExp(`(?<![a-z])${escapar(n)}(es|s)?(?![a-z])`).test(t) && (!mejor || n.length > mejor.largo)) {
        mejor = { largo: n.length, clave: p.clave };
      }
    }
  }
  return mejor ? mejor.clave : null;
}

const principal = (clave) => db.uno('SELECT * FROM af_precios WHERE clave=? AND principal=1', clave);
const mercados = (clave) => db.todos(
  'SELECT * FROM af_precios WHERE clave=? ORDER BY precio_kg DESC, principal DESC', clave);

module.exports = { COLUMNAS, normalizar, leerCsv, cargar, productos, buscarProducto, principal, mercados };
