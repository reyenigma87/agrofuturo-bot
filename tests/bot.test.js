'use strict';
// Pruebas sin conexión a Meta:  npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'af-'));
Object.assign(process.env, { DB_PATH: path.join(carpeta, 't.db'), META_APP_SECRET: 'secreto',
  ADMIN_WHATSAPP: '987000111', WHATSAPP_PHONE_NUMBER_ID: 'PID', WHATSAPP_ACCESS_TOKEN: 'tok',
  CLAVE_DIAGNOSTICO: 'clave', WHATSAPP_VERIFY_TOKEN: '', WHATSAPP_WABA_ID: 'W' });
console.log = console.warn = console.error = () => {};

const { crearServidor } = require('../app');
const calc = require('../calculadora');
const ciclo = require('../ciclo');
const config = require('../config');
const db = require('../db');
const precios = require('../precios');

const ADMIN = '51987000111';
const A = '51911111111';
let enviados = [];
let base;
let contador = 0;
const fetchReal = global.fetch;

function validarLimites(c) {
  if (c.type === 'text') assert.ok(c.text.body.length > 0 && c.text.body.length <= 4096);
  if (c.type !== 'interactive') return;
  const i = c.interactive;
  assert.ok(i.body.text.length > 0 && i.body.text.length <= 1024);
  if (i.type === 'button') {
    const b = i.action.buttons;
    assert.ok(b.length >= 1 && b.length <= 3);
    assert.ok(b.every((x) => x.reply.title.length <= 20));
  } else {
    const filas = i.action.sections[0].rows;
    assert.ok(filas.length <= 10 && filas.every((f) => f.title.length <= 24 && f.description.length <= 72));
  }
}

global.fetch = async (url, opciones) => {
  if (!String(url).startsWith('https://graph.facebook.com')) return fetchReal(url, opciones);
  if (!String(url).endsWith('/messages')) return new Response(JSON.stringify({ data: [] }));
  const cuerpo = JSON.parse(opciones.body);
  validarLimites(cuerpo);
  enviados.push(cuerpo);
  return new Response('{}');
};

const fecha = (f) => db.guardarEvento('fecha_simulada', f);
const salida = () => JSON.stringify(enviados);

async function post(mensaje, { secreto = 'secreto', pid = 'PID', id } = {}) {
  contador += 1;
  const cuerpo = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages',
    value: { metadata: { phone_number_id: pid }, contacts: [{ profile: { name: 'Rosa' } }],
      messages: [{ ...mensaje, id: id || `wamid.${contador}` }] } }] }] });
  const firma = `sha256=${crypto.createHmac('sha256', secreto).update(cuerpo).digest('hex')}`;
  const r = await fetchReal(`${base}/webhook`, { method: 'POST', body: cuerpo,
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': firma } });
  await r.text();
  return r.status;
}

async function decir(body, from = A) {
  enviados = [];
  assert.equal(await post({ from, type: 'text', text: { body } }), 200);
  return salida();
}

async function tocar(op, from = A) {
  enviados = [];
  await post({ from, type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: op, title: 'x' } } });
  return salida();
}

const botonAdmin = (accion = 'ok') => `pago:${accion}:${db.uno("SELECT codigo FROM af_pagos WHERE estado='pendiente'").codigo}`;

async function suscribir(plan, de = A, operacion = '12345678') {
  await tocar(`plan:${plan}`, de);
  await decir(operacion, de);
  return tocar(botonAdmin(), ADMIN);
}

let servidor;
test.before(async () => {
  servidor = crearServidor();
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
test.after(() => servidor.close());
test.beforeEach(() => {
  for (const t of ['af_usuarios', 'af_pagos', 'af_mensajes', 'af_consultas', 'af_eventos']) db.ejecutar(`DELETE FROM ${t}`);
  enviados = [];
  fecha('2026-11-10');
});

test('verificación del webhook', async () => {
  const q = '/webhook?hub.mode=subscribe&hub.challenge=42&hub.verify_token=';
  assert.equal(await (await fetchReal(`${base}${q}agrofuturo_token_2026`)).text(), '42');
  assert.equal((await fetchReal(`${base}${q}malo`)).status, 403);
});

test('firma, número configurado y duplicados', async () => {
  const m = { from: A, type: 'text', text: { body: 'Hola' } };
  assert.equal(await post(m, { secreto: 'otro' }), 403);
  await post(m, { pid: '123456123' });
  assert.equal(enviados.length, 0);
  await Promise.all([post(m, { id: 'igual' }), post(m, { id: 'igual' })]);
  assert.equal(enviados.length, 1);
});

test('pago completo y botones del administrador', async () => {
  assert.match(await decir('precio papa'), /necesitas un plan/);
  await tocar('plan:basico');
  assert.match(await decir('ya está'), /número de operación/);
  await decir('yape operación 12345678');
  assert.ok(enviados.some((e) => e.to === ADMIN && JSON.stringify(e).includes('Confirmar pago')));
  assert.equal(db.usuario(A).pagado_hasta, null);
  const boton = botonAdmin();
  assert.match(await tocar(boton, A), /permiso/);
  assert.match(await tocar(boton, ADMIN), /Pago confirmado/);
  assert.equal(db.usuario(A).pagado_hasta, '2026-11-30');
  assert.match(await tocar(boton, ADMIN), /ya estaba confirmado/);
  assert.equal(db.usuario(A).pagado_hasta, '2026-11-30');
});

test('rechazo, captura y operación repetida', async () => {
  await tocar('plan:premium');
  enviados = [];
  await post({ from: A, type: 'image', image: { id: 'MEDIA' } });
  assert.ok(enviados.some((e) => e.type === 'image' && e.to === ADMIN));
  assert.match(await tocar(botonAdmin('no'), ADMIN), /No pudimos verificar/);
  await suscribir('basico', A, '999999');
  await tocar('plan:basico', '51922222222');
  assert.match(await decir('999999', '51922222222'), /ya fue registrado/);
});

test('Básico: precio, ganancia bruta y bloqueo Premium', async () => {
  await suscribir('basico');
  assert.match(await decir('precio de la papa en el mercado'), /1\.97/);
  for (const pedido of ['ganancia neta', 'donde vender tomate', 'asesoria', 'en que mercado vendo mi papa']) {
    assert.match(await decir(pedido), /Mejorar a Premium/);
  }
  await decir('ganancia papa');
  assert.match(await decir('1000'), /1,970\.00/);
});

test('Premium: neta, precio sugerido, mercados, asesoría y datos', async () => {
  await suscribir('premium');
  await decir('ganancia neta papa');
  await decir('1,000 kg');
  const r = await decir('S/ 800');
  assert.match(r, /1,170\.00/);
  assert.match(r, /1\.20\/kg/);
  assert.match(r, /Gran Mercado Mayorista de Santa Anita/);
  assert.match(r, /único mercado/);
  assert.doesNotMatch(r, /simulado/);
  await decir('ganancia neta mango');
  await decir('1000');
  const fruta = await decir('800');
  for (const mercado of config.MERCADOS.slice(1)) assert.ok(fruta.includes(mercado), mercado);
  assert.match(fruta, /Mercado Modelo de Frutas \(simulado\)/);
  assert.match(await tocar('datos'), /neta/);
  assert.match(await decir('donde vender cebolla'), /Dónde vender/);
  assert.match(await decir('consejos para tomate'), /Asesoría/);
  await tocar('asesor');
  await decir('¿qué precio tiene curar mi papa?');
  assert.ok(enviados.some((e) => e.to === ADMIN));
  for (const op of ['menu', 'precio', 'ganancia', 'neta', 'mercados', 'asesoria', 'estado', 'planes', 'pagar', 'ayuda']) {
    await tocar(op);
    assert.ok(enviados.length, op);
  }
  for (const p of precios.productos()) {
    await decir(`ganancia neta ${p.clave}`);
    await decir('100');
    assert.match(await decir('9000000'), /Precio sugerido/);
  }
});

test('gracia, suspensión y reactivación', async () => {
  await suscribir('basico');
  fecha('2026-12-05');
  let r = await decir('precio papa');
  assert.match(r, /gracia/);
  assert.match(r, /1\.97/);
  fecha('2026-12-06');
  r = await decir('precio papa');
  assert.match(r, /suspendido/);
  assert.doesNotMatch(r, /1\.97/);
  await suscribir('basico', A, '7777777');
  assert.equal(db.usuario(A).pagado_hasta, '2026-12-30');
});

test('vencimientos y estados', () => {
  const casos = [[null, '2026-11-25', '2026-12-30'], [null, '2026-11-10', '2026-11-30'],
    ['2026-11-30', '2026-11-28', '2026-12-30'], ['2026-11-30', '2026-12-05', '2026-12-30'],
    ['2026-12-30', '2027-01-05', '2027-01-30'], ['2027-01-30', '2027-02-01', '2027-02-28'],
    ['2027-02-28', '2027-03-05', '2027-03-30'], ['2026-09-30', '2026-11-10', '2026-11-30']];
  for (const [pagado, hoy, esperado] of casos) assert.equal(ciclo.nuevoVencimiento(pagado, hoy), esperado);
  assert.deepEqual(['2026-11-30', '2026-12-01', '2026-12-05', '2026-12-06'].map((f) => ciclo.estado('2026-11-30', f)),
    ['activo', 'gracia', 'gracia', 'suspendido']);
});

test('lectura de números y búsqueda de cultivos', () => {
  const n = calc.leerNumero;
  assert.deepEqual([n('1,500'), n('2,5'), n('S/ 800'), n('2 toneladas', true), n('500 kg', true)], [1500, 2.5, 800, 2000, 500]);
  for (const malo of ['-5', 'nan', 'Infinity', 'abc', '', '5 sacos']) assert.equal(n(malo, true), null);
  assert.equal(precios.buscarProducto('precio de limones'), 'limon');
  assert.equal(precios.buscarProducto('quiero papaya'), 'papaya');
  assert.equal(precios.buscarProducto('trabajo'), null);
});

test('comandos del administrador', async () => {
  assert.match(await decir('admin', ADMIN), /Comandos/);
  await decir('activar 911 111 111 premium', ADMIN);
  assert.equal(db.usuario(A).plan, 'premium');
  await decir('suspender 911111111', ADMIN);
  assert.equal(ciclo.estado(db.usuario(A).pagado_hasta), 'suspendido');
  await decir('activar 911111111 básico');
  assert.equal(db.usuario(A).plan, 'premium');
  assert.match(await decir('fecha 2026-02-31', ADMIN), /inválida/);
});

test('sin App Secret no se confirman pagos', async () => {
  await tocar('plan:basico');
  await decir('12345678');
  const boton = botonAdmin();
  config.APP_SECRET = '';
  try {
    assert.match(await tocar(boton, ADMIN), /META_APP_SECRET/);
    assert.equal(db.usuario(A).pagado_hasta, null);
  } finally {
    config.APP_SECRET = 'secreto';
  }
});

test('usuario sin teléfono visible', async () => {
  await post({ from_user_id: 'PE.123abc', type: 'text', text: { body: 'hola' } });
  assert.equal(enviados.at(-1).recipient, 'PE.123abc');
});

test('un CSV defectuoso no borra los precios', () => {
  const malo = path.join(carpeta, 'malo.csv');
  fs.writeFileSync(malo, `${precios.COLUMNAS.join(',')}\nPapa,,Lima,1,97,2026-11-21,x,referencial,1\n`);
  assert.equal(precios.cargar(malo).ok, false);
  assert.equal(precios.principal('papa').precio_kg, 1.97);
});

test('tarifas S/ 19.90 y S/ 49.90 en planes, pagos y base de datos', async () => {
  const planes = await decir('planes');
  assert.match(planes, /Básico: S\/ 19\.90/);
  assert.match(planes, /Premium \(Pro\): S\/ 49\.90/);
  assert.match(await tocar('pagar'), /19\.90.*49\.90/);
  assert.match(await decir('quiero el plan pro'), /49\.90/);
  for (const [plan, monto, numero] of [['basico', 19.9, A], ['premium', 49.9, '51922222222']]) {
    assert.ok((await tocar(`plan:${plan}`, numero)).includes(`S/ ${monto.toFixed(2)}`));
    await decir(`1234560${Math.round(monto)}`, numero);
    assert.ok(salida().includes(`S/ ${monto.toFixed(2)}`));
    assert.equal(db.uno('SELECT monto FROM af_pagos WHERE wa_id=?', numero).monto, monto);
  }
  await decir('activar 933333333 pro', ADMIN);
  assert.equal(db.usuario('51933333333').plan, 'premium');
});

test('solo se admiten los cuatro mercados', () => {
  const usados = new Set(db.todos('SELECT mercado FROM af_precios').map((f) => f.mercado));
  assert.deepEqual([...usados].sort(), [...config.MERCADOS].sort());
  for (const p of precios.productos()) {
    const fruta = ['palta', 'mango', 'naranja', 'platano', 'papaya'].includes(p.clave);
    assert.equal(precios.principal(p.clave).mercado, config.MERCADOS[fruta ? 1 : 0], p.clave);
  }
  const malo = path.join(carpeta, 'mercado.csv');
  fs.writeFileSync(malo, `${precios.COLUMNAS.join(',')}\nPapa,,Mercado de Arequipa,1.97,2026-11-21,x,referencial,1\n`);
  assert.match(precios.cargar(malo).errores.join(), /mercado no admitido/);
});

test('guion de la feria', async () => {
  fecha('2026-11-25');
  assert.match(await decir('Hola'), /no tienes un plan/);
  await suscribir('basico');
  await suscribir('premium', A, '87654321');
  assert.equal(db.usuario(A).pagado_hasta, '2027-01-30');
});

test('salud, privacidad y diagnóstico', async () => {
  assert.equal((await (await fetchReal(`${base}/health`)).json()).cultivos, 19);
  assert.match(await (await fetchReal(`${base}/privacidad`)).text(), /privacidad/);
  assert.equal((await fetchReal(`${base}/diagnostico?clave=mala`)).status, 403);
  const t = await (await fetchReal(`${base}/diagnostico?clave=clave`)).text();
  assert.match(t, /suscribir/);
  assert.ok(!t.includes('"tok"'));
});
