'use strict';
// Configuración. Todo secreto se define en Render > Environment, NUNCA en el código.
const path = require('node:path');

const env = (...nombres) => nombres.map((n) => (process.env[n] || '').trim()).find(Boolean) || '';

// Convierte '+51 987 654 321' o '987654321' en '51987654321'.
function normalizarNumero(numero) {
  const d = String(numero || '').replace(/\D/g, '');
  return d.length === 9 && d.startsWith('9') ? `51${d}` : d;
}

const NUMERO_BOT = '906444206';

module.exports = {
  normalizarNumero,
  PUERTO: Number(env('PORT')) || 3000,
  DB_PATH: env('DB_PATH') || path.join(__dirname, 'agrofuturo.db'),
  CSV_PRECIOS: path.join(__dirname, 'data', 'precios.csv'),

  // --- Meta / WhatsApp ---
  VERIFY_TOKEN: env('WHATSAPP_VERIFY_TOKEN') || 'agrofuturo_token_2026',
  ACCESS_TOKEN: env('WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_TOKEN'),
  PHONE_NUMBER_ID: env('WHATSAPP_PHONE_NUMBER_ID', 'PHONE_NUMBER_ID'), // ID de Meta, NO es 906444206
  WABA_ID: env('WHATSAPP_WABA_ID', 'WABA_ID'),
  APP_SECRET: env('META_APP_SECRET'),
  GRAPH_VERSION: env('GRAPH_API_VERSION') || 'v26.0',

  // >>> TU NÚMERO PERSONAL: defínelo en Render como ADMIN_WHATSAPP (ej. 51987654321). <<<
  // >>> Debe ser DISTINTO del número del bot. No lo escribas aquí ni lo subas a GitHub. <<<
  ADMIN_WHATSAPP: normalizarNumero(env('ADMIN_WHATSAPP')),
  CLAVE_DIAGNOSTICO: env('CLAVE_DIAGNOSTICO'),

  // --- Negocio ---
  NUMERO_BOT,
  YAPE_NUMERO: env('YAPE_NUMERO') || NUMERO_BOT,
  YAPE_NOMBRE: env('YAPE_NOMBRE') || 'AgroFuturo',
  // Tarifas mensuales en soles.
  PRECIO_PLAN: { basico: 19.9, premium: 49.9 },
  // Únicos mercados admitidos en data/precios.csv.
  MERCADOS: [
    'Gran Mercado Mayorista de Santa Anita',
    'Mercado Mayorista N.° 2 de Frutas',
    'Mercado Modelo de Frutas',
    'Mercado de Productores de Santa Anita',
  ],
  NOMBRE_PLAN: { basico: 'Básico', premium: 'Premium' },
  MARGEN: 0.5, // precio sugerido = costo por kg x (1 + MARGEN)
  DIA_VENCIMIENTO: 30, // en febrero se usa el último día del mes
  DIA_FIN_GRACIA: 5, // del mes siguiente
  DIAS_MINIMOS_CICLO: 7, // si faltan menos días para el 30, el pago nuevo cubre hasta el 30 siguiente
};
