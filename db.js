'use strict';
// Base de datos SQLite incluida en Node. Las tablas usan el prefijo af_ para no chocar con las anteriores.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

fs.mkdirSync(path.dirname(config.DB_PATH), { recursive: true });
const con = new DatabaseSync(config.DB_PATH);
con.exec(`
PRAGMA busy_timeout = 15000;
CREATE TABLE IF NOT EXISTS af_usuarios (
  wa_id TEXT PRIMARY KEY,
  nombre TEXT,
  plan TEXT CHECK (plan IN ('basico','premium')),
  pagado_hasta TEXT,               -- fecha de vencimiento YYYY-MM-DD
  estado TEXT,                     -- paso actual de la conversación
  datos TEXT NOT NULL DEFAULT '{}',
  creado TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS af_pagos (
  codigo TEXT PRIMARY KEY,         -- aleatorio: un botón antiguo nunca confirma otro pago
  wa_id TEXT NOT NULL,
  plan TEXT NOT NULL CHECK (plan IN ('basico','premium')),
  monto REAL NOT NULL,
  operacion TEXT,
  media_id TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','confirmado','rechazado')),
  creado TEXT NOT NULL,
  resuelto TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS af_un_pendiente ON af_pagos(wa_id) WHERE estado='pendiente';
CREATE UNIQUE INDEX IF NOT EXISTS af_operacion_unica ON af_pagos(operacion)
  WHERE operacion IS NOT NULL AND estado<>'rechazado';
CREATE TABLE IF NOT EXISTS af_planes_pendientes (
  wa_id TEXT PRIMARY KEY,          -- plan elegido que aún no está pagado y confirmado
  plan TEXT NOT NULL CHECK (plan IN ('basico','premium')),
  creado TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS af_mensajes (msg_id TEXT PRIMARY KEY, fecha TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS af_precios (
  clave TEXT NOT NULL, producto TEXT NOT NULL, alias TEXT NOT NULL,
  mercado TEXT NOT NULL, precio_kg REAL NOT NULL, fecha TEXT NOT NULL,
  fuente TEXT NOT NULL, tipo TEXT NOT NULL, principal INTEGER NOT NULL,
  PRIMARY KEY (clave, mercado)
);
CREATE TABLE IF NOT EXISTS af_consultas (
  id INTEGER PRIMARY KEY AUTOINCREMENT, wa_id TEXT NOT NULL, resumen TEXT NOT NULL, fecha TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS af_eventos (clave TEXT PRIMARY KEY, valor TEXT, fecha TEXT NOT NULL);
`);

const ahora = () => new Date().toISOString();
const uno = (sql, ...p) => con.prepare(sql).get(...p) || null;
const todos = (sql, ...p) => con.prepare(sql).all(...p);
const ejecutar = (sql, ...p) => Number(con.prepare(sql).run(...p).changes);

function transaccion(fn) {
  con.exec('BEGIN');
  try {
    fn();
    con.exec('COMMIT');
  } catch (e) {
    con.exec('ROLLBACK');
    throw e;
  }
}

function usuario(waId, nombre = null) {
  ejecutar('INSERT OR IGNORE INTO af_usuarios (wa_id, nombre, creado) VALUES (?,?,?)', waId, nombre, ahora());
  if (nombre) ejecutar('UPDATE af_usuarios SET nombre=? WHERE wa_id=?', nombre, waId);
  const u = uno('SELECT * FROM af_usuarios WHERE wa_id=?', waId);
  return { ...u, datos: JSON.parse(u.datos || '{}') };
}

function setEstado(waId, estado = null, datos = {}) {
  ejecutar('UPDATE af_usuarios SET estado=?, datos=? WHERE wa_id=?', estado, JSON.stringify(datos), waId);
}

function guardarEvento(clave, valor) {
  ejecutar('INSERT OR REPLACE INTO af_eventos (clave, valor, fecha) VALUES (?,?,?)',
    clave, String(valor).slice(0, 600), ahora());
}

const leerEvento = (clave) => uno('SELECT valor, fecha FROM af_eventos WHERE clave=?', clave);

const planPendiente = (waId) => (uno('SELECT plan FROM af_planes_pendientes WHERE wa_id=?', waId) || {}).plan || null;
const guardarPlanPendiente = (waId, plan) => ejecutar(
  'INSERT OR REPLACE INTO af_planes_pendientes (wa_id, plan, creado) VALUES (?,?,?)', waId, plan, ahora());
const borrarPlanPendiente = (waId) => ejecutar('DELETE FROM af_planes_pendientes WHERE wa_id=?', waId);

module.exports = { planPendiente, guardarPlanPendiente, borrarPlanPendiente, ahora, uno, todos, ejecutar, transaccion, usuario, setEstado, guardarEvento, leerEvento };
