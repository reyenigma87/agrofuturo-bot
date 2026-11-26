require('dotenv').config();
const express = require('express');
const axios = require('axios');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

const dbPath = path.join(__dirname, 'agrofuturo.db');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error al abrir SQLite:', err.message);
  } else {
    console.log('Conectado a SQLite en:', dbPath);
    db.run(`
      CREATE TABLE IF NOT EXISTS usuarios (
        telefono TEXT PRIMARY KEY,
        plan TEXT DEFAULT 'basico',
        estado TEXT DEFAULT 'activo',
        ultimo_corte TEXT,
        fecha_pago TEXT,
        actualizado_en TEXT
      )
    `);
  }
});

app.get('/', (req, res) => {
  res.json({
    proyecto: 'AgroFuturo',
    estado: 'Servidor activo',
    regla_ciclo: 'Gracia de 5 dias tras el dia 30; corte automatico al 6.o dia si no pago'
  });
});

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  try {
    const entry = req.body.entry?.[0];
    const change = entry?.changes?.[0];
    const message = change?.value?.messages?.[0];

    if (!message || message.type !== 'text') {
      return res.sendStatus(200);
    }

    const from = message.from;
    const incomingText = message.text.body;
    console.log(`Mensaje recibido de ${from}: ${incomingText}`);

    const replyText = `AgroFuturo recibió tu mensaje: "${incomingText}". Escribe "precios" o "planes" para probar el prototipo.`;

    await axios.post(
      `https://graph.facebook.com/v25.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: from,
        type: 'text',
        text: { body: replyText },
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json',
        },
      }
    );

    return res.sendStatus(200);
  } catch (error) {
    console.error('Error procesando webhook:', error.response?.data || error.message);
    return res.sendStatus(500);
  }
});

app.listen(PORT, () => {
  console.log(`Servidor AgroFuturo escuchando en el puerto ${PORT}`);
});