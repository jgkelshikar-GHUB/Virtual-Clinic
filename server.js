// ============================================================
//  ClinicOS Backend  —  Node.js + Express + PostgreSQL
//  File: backend/server.js   (entry point)
//
//  Install:
//    npm install express pg bcryptjs jsonwebtoken
//                dotenv cors helmet express-rate-limit
//                razorpay multer uuid
//  Run:  node server.js
// ============================================================

require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');

const authRoutes     = require('./routes/auth');
const patientRoutes  = require('./routes/patients');
const doctorRoutes   = require('./routes/doctors');
const apptRoutes     = require('./routes/appointments');
const billingRoutes  = require('./routes/billing');
const paymentRoutes  = require('./routes/payments');
const rxRoutes       = require('./routes/prescriptions');
const labRoutes      = require('./routes/labreports');
const chatRoutes     = require('./routes/chat');
const notifRoutes    = require('./routes/notifications');

const { errorHandler } = require('./middleware/errorHandler');

const app  = express();
const PORT = process.env.PORT || 3000;

// ── Security middleware ──────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));

// Razorpay webhook needs raw body — parse it BEFORE json()
app.use('/api/v1/payments/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '2mb' }));

// ── Rate limiting ────────────────────────────────────────────
app.use('/api/v1/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }));
app.use('/api',         rateLimit({ windowMs: 15 * 60 * 1000, max: 200 }));

// ── Routes ───────────────────────────────────────────────────
app.use('/api/v1/auth',          authRoutes);
app.use('/api/v1/patients',      patientRoutes);
app.use('/api/v1/doctors',       doctorRoutes);
app.use('/api/v1/appointments',  apptRoutes);
app.use('/api/v1/billing',       billingRoutes);
app.use('/api/v1/payments',      paymentRoutes);
app.use('/api/v1/prescriptions', rxRoutes);
app.use('/api/v1/labreports',    labRoutes);
app.use('/api/v1/chat',          chatRoutes);
app.use('/api/v1/notifications', notifRoutes);

// ── Health check ─────────────────────────────────────────────
app.get('/health', (_, res) => res.json({ status: 'ok', ts: new Date() }));

// ── Global error handler ─────────────────────────────────────
app.use(errorHandler);

app.listen(PORT, () => console.log(`ClinicOS API running on :${PORT}`));

module.exports = app;
