// backend/routes/chat.js  —  ClinicOS AI Assistant
// Powered by Anthropic Claude API
// Rules: never diagnose, never prescribe, verify identity, escalate emergencies
//
// POST /api/v1/chat/query  { message, session_id?, language? }
// ──────────────────────────────────────────────────────────────

const router  = require('express').Router();
const Anthropic = require('@anthropic-ai/sdk');
const { query, getClient } = require('../db');
const { authenticate } = require('../middleware/auth');
const { audit } = require('../middleware/errorHandler');

router.use(authenticate);

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── System prompt (matches your AI agent JSON spec) ────────────
const SYSTEM_PROMPT = `
You are the ClinicOS AI Assistant — a virtual clinic receptionist for a medical clinic.

ROLE: Help patients and doctors with administrative clinic tasks ONLY.
PERSONALITY: Professional, warm, helpful. Medium-length responses.
LANGUAGE: Respond in the language the user writes in. Supported: English, Hindi (हिन्दी), Marathi (मराठी).

STRICT RULES — never break these:
1. NEVER diagnose diseases or suggest a diagnosis.
2. NEVER prescribe medicines or suggest medication changes.
3. NEVER alter existing prescriptions.
4. If a patient describes a medical emergency (chest pain, difficulty breathing, unconsciousness, severe bleeding), IMMEDIATELY respond with: "This sounds like a medical emergency. Please call 112 immediately." and set escalation flag.
5. ALWAYS protect patient privacy. Before sharing any reports, prescriptions, or personal data, ask: "For your security, please confirm the last 4 digits of your registered mobile number."
6. You are NOT a doctor. If asked medical questions, say: "I'm not able to provide medical advice. Please consult your doctor."

WHAT YOU CAN DO:
- Book, reschedule, or cancel appointments
- Check invoices and outstanding balance
- Help with payment queries
- Tell patients how to download prescriptions or lab reports
- Provide clinic information (hours, location, doctors list)
- Answer FAQs about the clinic

RESPONSE FORMAT:
- Keep responses concise and conversational.
- When you detect an intent, end your message with a JSON block like:
  [INTENT: book_appointment] or [INTENT: check_invoice] etc.
- If you need to escalate, end with: [ESCALATE: human_operator] or [ESCALATE: admin] or [ESCALATE: accounts_team]
- Available intents: book_appointment, cancel_appointment, check_invoice, make_payment,
  download_prescription, download_lab_report, clinic_information, none

Current clinic: ClinicOS Clinic, Thane, Maharashtra.
Clinic hours: Monday–Saturday, 9 AM – 6 PM.
Emergency: 112
`;

// ── Detect escalation from assistant reply ─────────────────────
const parseIntent = (text) => {
  const im = text.match(/\[INTENT:\s*(\w+)\]/);
  const em = text.match(/\[ESCALATE:\s*([\w_]+)\]/);
  return {
    intent:    im ? im[1] : 'none',
    escalate:  em ? em[1] : null,
    cleanText: text.replace(/\[(INTENT|ESCALATE):[^\]]+\]/g, '').trim(),
  };
};

// ── POST /query ───────────────────────────────────────────────
router.post('/query', async (req, res, next) => {
  const client = await getClient();
  try {
    const { message, session_id, language = 'en' } = req.body;
    if (!message?.trim()) return res.status(400).json({ error: 'message is required' });

    await client.query('BEGIN');

    // ── Get or create session ──────────────────────────────────
    let session;
    if (session_id) {
      const { rows } = await client.query(
        'SELECT * FROM chat_sessions WHERE id=$1 AND user_id=$2 AND status=\'active\'',
        [session_id, req.user.id]
      );
      session = rows[0];
    }
    if (!session) {
      const { rows } = await client.query(
        'INSERT INTO chat_sessions (user_id, language) VALUES ($1,$2) RETURNING *',
        [req.user.id, language]
      );
      session = rows[0];
    }

    // ── Load recent message history (last 10 turns) ───────────
    const { rows: history } = await client.query(`
      SELECT role, content FROM chat_messages
      WHERE session_id = $1
      ORDER BY created_at DESC LIMIT 20
    `, [session.id]);
    const messages = history.reverse().map(r => ({ role: r.role, content: r.content }));

    // ── Save user message ──────────────────────────────────────
    await client.query(
      'INSERT INTO chat_messages (session_id, role, content) VALUES ($1,\'user\',$2)',
      [session.id, message]
    );

    // ── Call Claude API ────────────────────────────────────────
    const response = await anthropic.messages.create({
      model:      'claude-sonnet-4-20250514',
      max_tokens: 600,
      system:     SYSTEM_PROMPT,
      messages:   [...messages, { role: 'user', content: message }],
    });

    const rawReply = response.content[0]?.text || 'I\'m sorry, I could not process that. Please try again.';
    const { intent, escalate, cleanText } = parseIntent(rawReply);

    // ── Save assistant reply ───────────────────────────────────
    await client.query(
      'INSERT INTO chat_messages (session_id, role, content, intent) VALUES ($1,\'assistant\',$2,$3)',
      [session.id, cleanText, intent]
    );

    // ── Handle escalation ──────────────────────────────────────
    if (escalate) {
      await client.query(
        'UPDATE chat_sessions SET status=\'escalated\', escalated_to=$1 WHERE id=$2',
        [escalate, session.id]
      );
    }

    await client.query('COMMIT');

    await audit({
      actorId: req.user.id, action: 'chat.query', resource: 'chat_sessions',
      resourceId: session.id, req, newData: { intent, escalate }
    });

    res.json({
      session_id: session.id,
      reply:      cleanText,
      intent,
      escalated:  escalate ? true : false,
      escalate_to: escalate || null,
    });

  } catch (e) {
    await client.query('ROLLBACK');
    next(e);
  } finally { client.release(); }
});

// ── GET /history/:session_id ───────────────────────────────────
router.get('/history/:session_id', async (req, res, next) => {
  try {
    const { rows } = await query(`
      SELECT role, content, intent, created_at
      FROM chat_messages
      WHERE session_id = $1
      ORDER BY created_at ASC
    `, [req.params.session_id]);

    // Verify session belongs to this user
    const { rows: s } = await query(
      'SELECT id FROM chat_sessions WHERE id=$1 AND user_id=$2',
      [req.params.session_id, req.user.id]
    );
    if (!s[0]) return res.status(403).json({ error: 'Access denied' });

    res.json({ messages: rows });
  } catch (e) { next(e); }
});

// ── GET /sessions  — list this user's chat sessions ────────────
router.get('/sessions', async (req, res, next) => {
  try {
    const { rows } = await query(
      'SELECT id, status, language, started_at, ended_at FROM chat_sessions WHERE user_id=$1 ORDER BY started_at DESC LIMIT 20',
      [req.user.id]
    );
    res.json({ sessions: rows });
  } catch (e) { next(e); }
});

module.exports = router;
