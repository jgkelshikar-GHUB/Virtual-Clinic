# ClinicOS v1.0 — Developer Setup Guide

## Project Structure

```
clinicos/
├── database/
│   └── schema.sql          ← PostgreSQL schema (14 tables)
├── backend/
│   ├── server.js           ← Express app entry point
│   ├── db.js               ← PostgreSQL connection pool
│   ├── package.json
│   ├── .env.example        ← Copy to .env
│   ├── middleware/
│   │   ├── auth.js         ← JWT verify, role guard
│   │   └── errorHandler.js ← Global error + audit logger
│   └── routes/
│       ├── auth.js         ← Register, login, OTP
│       ├── patients.js     ← Patient profile
│       ├── doctors.js      ← Doctor list and profile
│       ├── appointments.js ← Book, reschedule, cancel, slots
│       ├── billing.js      ← Generate and fetch invoices
│       ├── payments.js     ← Razorpay create order + webhook
│       ├── prescriptions.js← Patient prescriptions
│       ├── labreports.js   ← Lab report upload + list
│       ├── chat.js         ← AI assistant (Claude-powered)
│       └── notifications.js← Push/SMS notification list
└── README.md
```

---

## Step 1 — Prerequisites

- Node.js 18+
- PostgreSQL 15+
- An [Anthropic API key](https://console.anthropic.com)
- A [Razorpay account](https://dashboard.razorpay.com) (for payments)

---

## Step 2 — Database Setup

```bash
# Create the database
psql -U postgres -c "CREATE DATABASE clinicos;"

# Run the schema (creates all 14 tables + seed data)
psql -U postgres -d clinicos -f database/schema.sql
```

---

## Step 3 — Backend Setup

```bash
cd backend

# Install dependencies
npm install

# Copy environment file and fill in your values
cp .env.example .env
nano .env          # edit DB_PASSWORD, JWT_SECRET, ANTHROPIC_API_KEY, RAZORPAY keys

# Start the server
npm run dev        # development (auto-restart)
npm start          # production
```

Server starts on `http://localhost:3000`

---

## Step 4 — Test the API

```bash
# Health check
curl http://localhost:3000/health

# Register a patient
curl -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"mobile":"9876543210","full_name":"Rahul Patil","password":"Test@123","role":"patient"}'

# Send OTP
curl -X POST http://localhost:3000/api/v1/auth/send-otp \
  -H "Content-Type: application/json" \
  -d '{"mobile":"9876543210"}'

# Login with OTP (check server console for OTP in dev mode)
curl -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"mobile":"9876543210","otp":"123456"}'
# → returns { token: "eyJ..." }

# Use token for protected routes
TOKEN="eyJ..."

# Get available doctors
curl http://localhost:3000/api/v1/doctors/list \
  -H "Authorization: Bearer $TOKEN"

# Chat with AI assistant
curl -X POST http://localhost:3000/api/v1/chat/query \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"I want to book an appointment with Dr. Sharma"}'
```

---

## API Reference

### Authentication
| Method | Path | Description |
|--------|------|-------------|
| POST | /api/v1/auth/register | Register new user |
| POST | /api/v1/auth/send-otp | Send OTP to mobile |
| POST | /api/v1/auth/login | Login (password or OTP) |
| GET  | /api/v1/auth/me | Get current user |

### Appointments
| Method | Path | Description |
|--------|------|-------------|
| GET  | /api/v1/appointments/list | List appointments |
| GET  | /api/v1/appointments/slots | Available time slots |
| POST | /api/v1/appointments/book | Book appointment |
| PUT  | /api/v1/appointments/reschedule | Reschedule |
| DELETE | /api/v1/appointments/cancel | Cancel |

### Billing & Payments
| Method | Path | Description |
|--------|------|-------------|
| GET  | /api/v1/billing/invoices | Fetch invoices |
| POST | /api/v1/billing/generate | Generate invoice |
| POST | /api/v1/payments/create | Create Razorpay order |
| POST | /api/v1/payments/webhook | Razorpay callback |
| POST | /api/v1/payments/verify | Verify payment signature |

### Clinical
| Method | Path | Description |
|--------|------|-------------|
| GET  | /api/v1/prescriptions/list | Get prescriptions |
| POST | /api/v1/prescriptions/create | Create prescription (doctor) |
| GET  | /api/v1/labreports/list | Get lab reports |
| POST | /api/v1/labreports/upload | Upload lab report |

### AI Chat
| Method | Path | Description |
|--------|------|-------------|
| POST | /api/v1/chat/query | Send message to AI assistant |
| GET  | /api/v1/chat/history/:id | Get chat history |
| GET  | /api/v1/chat/sessions | List chat sessions |

---

## Razorpay Payment Flow

```
Frontend                    Backend                      Razorpay
   │                           │                             │
   │── POST /payments/create ──►│                             │
   │                           │── Create Order ─────────────►│
   │                           │◄── order_id ────────────────│
   │◄── { order_id, amount } ──│                             │
   │                           │                             │
   │── Razorpay Checkout ───────────────────────────────────►│
   │◄── payment_id, signature ─────────────────────────────-│
   │                           │                             │
   │── POST /payments/verify ──►│                             │
   │◄── { verified: true } ────│                             │
   │                           │◄── Webhook (captured) ──────│
   │                           │── Mark invoice PAID         │
```

---

## AI Assistant Rules (from your spec)

The Claude-powered assistant follows these hard rules:
- Never diagnoses diseases
- Never prescribes medicines  
- Never alters prescriptions
- Escalates emergencies immediately → `[ESCALATE: human_operator]`
- Verifies identity before sharing reports
- Supports English, Hindi, Marathi automatically

---

## Production Checklist

- [ ] Change `JWT_SECRET` to a 64-char random string
- [ ] Enable SSL on PostgreSQL
- [ ] Set `NODE_ENV=production`
- [ ] Use Redis for OTP store (replace in-memory Map)
- [ ] Set up MSG91 for real SMS OTP
- [ ] Configure S3 for file uploads (prescriptions, reports)
- [ ] Add HTTPS (nginx reverse proxy)
- [ ] Set `CORS_ORIGIN` to your actual frontend domain
- [ ] Set up database backups
- [ ] Monitor with PM2 or systemd
