// backend/routes/payments.js  —  Razorpay
const router   = require('express').Router();
const Razorpay = require('razorpay');
const crypto   = require('crypto');
const { query, getClient } = require('../db');
const { authenticate } = require('../middleware/auth');
const { audit } = require('../middleware/errorHandler');

const razorpay = new Razorpay({
  key_id:     process.env.RAZORPAY_KEY_ID     || 'rzp_test_XXXX',
  key_secret: process.env.RAZORPAY_KEY_SECRET || 'secret',
});

router.use(authenticate);

// ── POST /create  —  create Razorpay order ─────────────────────
router.post('/create', async (req, res, next) => {
  try {
    const { invoice_id } = req.body;
    if (!invoice_id) return res.status(400).json({ error: 'invoice_id required' });

    const { rows } = await query(
      'SELECT * FROM invoices WHERE id=$1 AND status IN (\'unpaid\',\'partially_paid\')',
      [invoice_id]
    );
    const invoice = rows[0];
    if (!invoice) return res.status(404).json({ error: 'Invoice not found or already paid' });

    const order = await razorpay.orders.create({
      amount:   Math.round(invoice.total * 100),  // paise
      currency: 'INR',
      receipt:  invoice.invoice_number,
      notes:    { invoice_id },
    });

    // Store pending payment record
    const { rows: pay } = await query(`
      INSERT INTO payments (invoice_id, patient_id, gateway_order_id, amount, status)
      VALUES ($1, $2, $3, $4, 'created') RETURNING *
    `, [invoice_id, invoice.patient_id, order.id, invoice.total]);

    res.json({
      order_id:   order.id,
      amount:     order.amount,
      currency:   order.currency,
      payment_id: pay[0].id,
      key_id:     process.env.RAZORPAY_KEY_ID,
    });
  } catch (e) { next(e); }
});

// ── POST /webhook  —  Razorpay callback (raw body) ─────────────
router.post('/webhook', async (req, res) => {
  const secret    = process.env.RAZORPAY_WEBHOOK_SECRET || 'webhook_secret';
  const signature = req.headers['x-razorpay-signature'];
  const body      = req.body; // raw Buffer

  // Verify signature
  const expected = crypto
    .createHmac('sha256', secret)
    .update(body)
    .digest('hex');

  if (expected !== signature) {
    console.warn('Webhook signature mismatch');
    return res.status(400).json({ error: 'Invalid signature' });
  }

  const event   = JSON.parse(body.toString());
  const payment = event.payload?.payment?.entity;

  if (event.event === 'payment.captured' && payment) {
    const client = await getClient();
    try {
      await client.query('BEGIN');

      // Update payment record
      await client.query(`
        UPDATE payments
        SET status='captured', gateway_pay_id=$1, method=$2,
            webhook_payload=$3, paid_at=NOW()
        WHERE gateway_order_id=$4
      `, [payment.id, payment.method, JSON.stringify(event), payment.order_id]);

      // Mark invoice paid
      const { rows } = await client.query(`
        UPDATE invoices SET status='paid', updated_at=NOW()
        WHERE id = (
          SELECT invoice_id FROM payments WHERE gateway_order_id=$1 LIMIT 1
        ) RETURNING id, patient_id
      `, [payment.order_id]);

      await client.query('COMMIT');

      if (rows[0]) {
        await audit({ action: 'payment.captured', resource: 'invoices',
          resourceId: rows[0].id, newData: { razorpay_payment_id: payment.id } });
        // TODO: send receipt SMS / email
      }
    } catch (e) {
      await client.query('ROLLBACK');
      console.error('Webhook processing error', e);
    } finally { client.release(); }
  }

  res.json({ received: true });
});

// ── POST /verify  —  client-side signature verify ─────────────
router.post('/verify', authenticate, async (req, res) => {
  const { order_id, payment_id, signature } = req.body;
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || 'secret')
    .update(`${order_id}|${payment_id}`)
    .digest('hex');

  if (expected !== signature)
    return res.status(400).json({ verified: false, error: 'Signature mismatch' });

  res.json({ verified: true });
});

module.exports = router;
