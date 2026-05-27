const router     = require('express').Router();
const bcrypt     = require('bcryptjs');
const nodemailer = require('nodemailer');
const db         = require('../config/db');
const { authenticate, authorize } = require('../middleware/auth');

// ─── Email transporter ────────────────────────────────────────
function getTransporter() {
  return nodemailer.createTransport({
    service: process.env.EMAIL_SERVICE || 'gmail',
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });
}

function generateOTP() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// ─── GET /api/users ───────────────────────────────────────────
router.get('/', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, nom, prenom, email, role, is_active, created_at FROM users ORDER BY created_at DESC'
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// GET /api/users/by-role/:role
router.get('/by-role/:role', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, nom, prenom, email, role FROM users WHERE role = ? AND is_active = 1',
      [req.params.role]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// GET /api/users/:id
router.get('/:id', authenticate, async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, nom, prenom, email, role, is_active FROM users WHERE id = ?',
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Utilisateur introuvable' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// ─── POST /api/users  (Admin only) ───────────────────────────
router.post('/', authenticate, authorize('administrateur'), async (req, res) => {
  const { nom, prenom, email, role } = req.body;
  if (!nom || !prenom || !email || !role)
    return res.status(400).json({ message: 'Tous les champs sont requis' });

  try {
    // Check existing email
    const [exists] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
    if (exists.length) return res.status(409).json({ message: 'Email déjà utilisé' });

    // Create inactive user with temp password
    const tempHash = await bcrypt.hash('temp_' + Date.now(), 10);
    const [result] = await db.query(
      'INSERT INTO users (nom, prenom, email, password, role, is_active, first_login) VALUES (?,?,?,?,?,0,1)',
      [nom, prenom, email, tempHash, role]
    );

    // Generate OTP
    const otp = generateOTP();
    await db.query('DELETE FROM codes WHERE email = ?', [email]);
    await db.query('INSERT INTO codes (email, code) VALUES (?,?)', [email, otp]);

    // Send email
    try {
      const transporter = getTransporter();
      await transporter.sendMail({
        from: `"Planning Médical" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: 'Confirmation de votre compte — Planning Médical',
        html: `
          <div style="font-family:sans-serif;max-width:480px;margin:auto;padding:32px;border:1px solid #e2e8f0;border-radius:12px">
            <h2 style="color:#0ea5e9;margin-bottom:8px">Planning Médical</h2>
            <p>Bonjour <strong>${prenom} ${nom}</strong>,</p>
            <p>Un compte a été créé pour vous. Votre code de confirmation est :</p>
            <div style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#0f172a;background:#f1f5f9;padding:16px;border-radius:8px;text-align:center;margin:16px 0">
              ${otp}
            </div>
            <p style="color:#64748b;font-size:13px">Ce code expire dans 15 minutes.</p>
          </div>
        `,
      });
    } catch (mailErr) {
      console.warn('Email non envoyé (vérifiez .env EMAIL_*):', mailErr.message);
    }

    res.status(201).json({
      message: 'Utilisateur créé. Code OTP envoyé par email.',
      userId: result.insertId,
      otp_sent: true,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// ─── POST /api/users/verify-otp  (Admin only) ────────────────
router.post('/verify-otp', authenticate, authorize('administrateur'), async (req, res) => {
  const { email, code, temp_password } = req.body;
  if (!email || !code || !temp_password)
    return res.status(400).json({ message: 'Champs requis manquants' });

  try {
    const [rows] = await db.query(
      'SELECT * FROM codes WHERE email = ? AND code = ? AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1',
      [email, code]
    );
    if (!rows.length) return res.status(400).json({ message: 'Code invalide ou expiré' });

    const hashed = await bcrypt.hash(temp_password, 10);
    await db.query(
      'UPDATE users SET password = ?, is_active = 1 WHERE email = ?',
      [hashed, email]
    );
    await db.query('DELETE FROM codes WHERE email = ?', [email]);

    res.json({ message: 'Compte activé avec succès' });
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// ─── PUT /api/users/:id  (Admin only) ────────────────────────
router.put('/:id', authenticate, authorize('administrateur'), async (req, res) => {
  const { nom, prenom, email, role, is_active } = req.body;
  try {
    await db.query(
      'UPDATE users SET nom=?, prenom=?, email=?, role=?, is_active=? WHERE id=?',
      [nom, prenom, email, role, is_active ? 1 : 0, req.params.id]
    );
    res.json({ message: 'Utilisateur mis à jour' });
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

// ─── DELETE /api/users/:id  (Admin only) ─────────────────────
router.delete('/:id', authenticate, authorize('administrateur'), async (req, res) => {
  try {
    if (parseInt(req.params.id) === req.user.id)
      return res.status(400).json({ message: 'Impossible de supprimer votre propre compte' });
    await db.query('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ message: 'Utilisateur supprimé' });
  } catch (err) {
    res.status(500).json({ message: 'Erreur serveur' });
  }
});

module.exports = router;
