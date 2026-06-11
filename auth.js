// backend/middleware/auth.js  —  JWT verification middleware
const jwt = require('jsonwebtoken');
const { query } = require('../db');

const SECRET = process.env.JWT_SECRET || 'change-this-in-production';

// Verify JWT and attach user to req
const authenticate = async (req, res, next) => {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Bearer '))
    return res.status(401).json({ error: 'Missing or invalid token' });

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, SECRET);
    // Fetch fresh user to catch deactivations
    const { rows } = await query(
      'SELECT id, role, full_name, is_active FROM users WHERE id = $1',
      [payload.sub]
    );
    if (!rows[0] || !rows[0].is_active)
      return res.status(401).json({ error: 'Account not found or deactivated' });
    req.user = rows[0];
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token expired or invalid' });
  }
};

// Role guard — call after authenticate
const requireRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role))
    return res.status(403).json({ error: 'Insufficient permissions' });
  next();
};

const signToken = (userId, role) =>
  jwt.sign({ sub: userId, role }, SECRET, { expiresIn: '7d' });

module.exports = { authenticate, requireRole, signToken };
