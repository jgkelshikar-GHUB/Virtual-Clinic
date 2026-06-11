// backend/routes/appointments.js
const router = require('express').Router();
const { query, getClient } = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { audit } = require('../middleware/errorHandler');

// All appointment routes require auth
router.use(authenticate);

// ── GET /list  ─────────────────────────────────────────────────
// Patient sees their own; doctor sees theirs; admin sees all
router.get('/list', async (req, res, next) => {
  try {
    const { status, from, to, limit = 20, offset = 0 } = req.query;
    const conditions = [];
    const params = [];

    if (req.user.role === 'patient') {
      const { rows: p } = await query('SELECT id FROM patients WHERE user_id=$1', [req.user.id]);
      if (!p[0]) return res.status(404).json({ error: 'Patient profile not found' });
      params.push(p[0].id);
      conditions.push(`a.patient_id = $${params.length}`);
    } else if (req.user.role === 'doctor') {
      const { rows: d } = await query('SELECT id FROM doctors WHERE user_id=$1', [req.user.id]);
      if (!d[0]) return res.status(404).json({ error: 'Doctor profile not found' });
      params.push(d[0].id);
      conditions.push(`a.doctor_id = $${params.length}`);
    }

    if (status) { params.push(status); conditions.push(`a.status = $${params.length}`); }
    if (from)   { params.push(from);   conditions.push(`a.scheduled_at >= $${params.length}`); }
    if (to)     { params.push(to);     conditions.push(`a.scheduled_at <= $${params.length}`); }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    const { rows } = await query(`
      SELECT a.*,
        u_p.full_name AS patient_name,
        u_d.full_name AS doctor_name,
        d.specialisation
      FROM appointments a
      JOIN patients pt ON pt.id = a.patient_id
      JOIN users u_p   ON u_p.id = pt.user_id
      JOIN doctors doc  ON doc.id = a.doctor_id
      JOIN users u_d   ON u_d.id = doc.user_id
      JOIN doctors d   ON d.id = a.doctor_id
      ${where}
      ORDER BY a.scheduled_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, limit, offset]);

    res.json({ appointments: rows });
  } catch (e) { next(e); }
});

// ── POST /book ─────────────────────────────────────────────────
router.post('/book', requireRole('patient', 'receptionist', 'admin'), async (req, res, next) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    const { doctor_id, scheduled_at, reason } = req.body;
    if (!doctor_id || !scheduled_at)
      return res.status(400).json({ error: 'doctor_id and scheduled_at are required' });

    // Get patient id
    const { rows: p } = await client.query(
      'SELECT id FROM patients WHERE user_id = $1', [req.user.id]
    );
    if (!p[0]) return res.status(404).json({ error: 'Patient profile not found' });
    const patient_id = p[0].id;

    // Check slot availability
    const conflict = await client.query(`
      SELECT id FROM appointments
      WHERE doctor_id = $1 AND scheduled_at = $2
        AND status NOT IN ('cancelled','no_show')
    `, [doctor_id, scheduled_at]);
    if (conflict.rows[0])
      return res.status(409).json({ error: 'This time slot is already booked' });

    // Assign token number for today
    const { rows: t } = await client.query(`
      SELECT COALESCE(MAX(token_number), 0) + 1 AS next_token
      FROM appointments
      WHERE doctor_id = $1 AND DATE(scheduled_at) = DATE($2)
        AND status NOT IN ('cancelled','no_show')
    `, [doctor_id, scheduled_at]);

    const { rows } = await client.query(`
      INSERT INTO appointments (patient_id, doctor_id, scheduled_at, reason, token_number, status)
      VALUES ($1, $2, $3, $4, $5, 'confirmed')
      RETURNING *
    `, [patient_id, doctor_id, scheduled_at, reason, t[0].next_token]);

    await client.query('COMMIT');
    await audit({ actorId: req.user.id, action: 'appointment.book', resource: 'appointments', resourceId: rows[0].id, req });

    // TODO: trigger SMS notification
    res.status(201).json({ appointment: rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    next(e);
  } finally { client.release(); }
});

// ── PUT /reschedule ────────────────────────────────────────────
router.put('/reschedule', async (req, res, next) => {
  try {
    const { appointment_id, scheduled_at } = req.body;
    if (!appointment_id || !scheduled_at)
      return res.status(400).json({ error: 'appointment_id and scheduled_at required' });

    const { rows: existing } = await query('SELECT * FROM appointments WHERE id=$1', [appointment_id]);
    if (!existing[0]) return res.status(404).json({ error: 'Appointment not found' });

    // Check slot
    const conflict = await query(`
      SELECT id FROM appointments
      WHERE doctor_id=$1 AND scheduled_at=$2 AND id != $3
        AND status NOT IN ('cancelled','no_show')
    `, [existing[0].doctor_id, scheduled_at, appointment_id]);
    if (conflict.rows[0]) return res.status(409).json({ error: 'New slot already taken' });

    const { rows } = await query(`
      UPDATE appointments SET scheduled_at=$1, status='confirmed', updated_at=NOW()
      WHERE id=$2 RETURNING *
    `, [scheduled_at, appointment_id]);

    await audit({ actorId: req.user.id, action: 'appointment.reschedule', resource: 'appointments',
      resourceId: appointment_id, req, oldData: existing[0], newData: rows[0] });

    res.json({ appointment: rows[0] });
  } catch (e) { next(e); }
});

// ── DELETE /cancel ─────────────────────────────────────────────
router.delete('/cancel', async (req, res, next) => {
  try {
    const { appointment_id, reason } = req.body;
    if (!appointment_id) return res.status(400).json({ error: 'appointment_id required' });

    const { rows } = await query(`
      UPDATE appointments
      SET status='cancelled', cancelled_by=$1, cancel_reason=$2, updated_at=NOW()
      WHERE id=$3 AND status NOT IN ('completed','cancelled')
      RETURNING *
    `, [req.user.id, reason || null, appointment_id]);

    if (!rows[0]) return res.status(404).json({ error: 'Appointment not found or already cancelled' });

    await audit({ actorId: req.user.id, action: 'appointment.cancel', resource: 'appointments',
      resourceId: appointment_id, req });

    res.json({ message: 'Appointment cancelled', appointment: rows[0] });
  } catch (e) { next(e); }
});

// ── GET /slots  — available slots for a doctor on a date ───────
router.get('/slots', async (req, res, next) => {
  try {
    const { doctor_id, date } = req.query;
    if (!doctor_id || !date) return res.status(400).json({ error: 'doctor_id and date required' });

    const { rows: doc } = await query(
      'SELECT slot_duration, available_days FROM doctors WHERE id=$1', [doctor_id]
    );
    if (!doc[0]) return res.status(404).json({ error: 'Doctor not found' });

    const booked = await query(`
      SELECT TO_CHAR(scheduled_at AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS slot
      FROM appointments
      WHERE doctor_id=$1 AND DATE(scheduled_at AT TIME ZONE 'Asia/Kolkata')=DATE($2)
        AND status NOT IN ('cancelled','no_show')
    `, [doctor_id, date]);

    const bookedSet = new Set(booked.rows.map(r => r.slot));

    // Generate 9 AM–5 PM slots
    const slots = [];
    for (let min = 9 * 60; min < 17 * 60; min += (doc[0].slot_duration || 15)) {
      const h = String(Math.floor(min / 60)).padStart(2, '0');
      const m = String(min % 60).padStart(2, '0');
      slots.push({ time: `${h}:${m}`, available: !bookedSet.has(`${h}:${m}`) });
    }

    res.json({ slots });
  } catch (e) { next(e); }
});

module.exports = router;
