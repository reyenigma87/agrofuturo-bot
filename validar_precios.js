'use strict';
// Revisa data/precios.csv. Render lo ejecuta al construir: si falla, no se publica el cambio.
process.env.DB_PATH = ':memory:';
const config = require('./config');
const { leerCsv } = require('./precios');

const { filas, errores } = leerCsv(process.argv[2] || config.CSV_PRECIOS);
if (errores.length) {
  console.error(`ERROR en el archivo de precios:\n${errores.join('\n')}`);
  process.exit(1);
}
console.log(`Precios correctos: ${filas.length} filas, ${new Set(filas.map((f) => f.clave)).size} cultivos.`);
