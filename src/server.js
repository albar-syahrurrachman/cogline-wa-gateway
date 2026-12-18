require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const wa = require('./whatsappManager');
const projects = require('./projectStore');

const app = express();
const PORT = Number(process.env.PORT || 3100);
const API_KEY = process.env.API_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!API_KEY || !ADMIN_PASSWORD) {
  console.error('[FATAL] API_KEY dan ADMIN_PASSWORD wajib diisi di file .env');
  process.exit(1);
}

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));

function extractToken(req) {
  const headerApiKey = req.headers['x-api-key'];
  const authHeader = req.headers['authorization'] || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
  const adminPass = req.headers['x-admin-password'];
  return { headerApiKey, bearerToken, adminPass };
}

// Auth middleware for API routes (supports Master API Key, Admin Password, or per-project token)
function requireAuth(req, res, next) {
  const { headerApiKey, bearerToken, adminPass } = extractToken(req);
  const candidate = headerApiKey || bearerToken || adminPass;

  if (candidate && (candidate === API_KEY || candidate === ADMIN_PASSWORD)) {
    req.isAdmin = true;
    return next();
  }

  const proj = projects.findByToken(headerApiKey || bearerToken);
  if (proj) {
    req.isAdmin = false;
    req.authProject = proj.name;
    return next();
  }

  return res.status(401).json({
    status: false,
    success: false,
    message: 'Unauthorized: API Key atau Password Admin tidak valid.',
  });
}

function requireAdmin(req, res, next) {
  const { headerApiKey, bearerToken, adminPass } = extractToken(req);
  const candidate = headerApiKey || bearerToken || adminPass;

  if (candidate && (candidate === API_KEY || candidate === ADMIN_PASSWORD)) {
    return next();
  }

  return res.status(403).json({
    status: false,
    success: false,
    message: 'Forbidden: Hanya Admin / Master API Key yang dapat mengakses fitur ini.',
  });
}

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: true,
    service: 'Cogline WA Gateway',
    uptime: Math.floor(process.uptime()),
    sessions: wa.listSessions().map((s) => ({
      id: s.id,
      status: s.status,
      phoneNumber: s.phoneNumber,
    })),
  });
});

// Admin Dashboard Auth Verify
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password === ADMIN_PASSWORD || password === API_KEY) {
    return res.json({ success: true, apiKey: API_KEY });
  }
  return res.status(401).json({ success: false, message: 'Password salah.' });
});

// List all WA sessions
app.get('/api/sessions', requireAuth, (req, res) => {
  res.json({
    success: true,
    data: wa.listSessions(),
  });
});

// Create / start a new WA session
app.post('/api/sessions', requireAdmin, async (req, res) => {
  try {
    const { id } = req.body || {};
    const session = await wa.startSession(id);
    res.json({ success: true, data: session });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Request 8-digit pairing code for a session
app.post('/api/sessions/:id/pairing-code', requireAdmin, async (req, res) => {
  try {
    const { phone } = req.body || {};
    const data = await wa.requestPairingCode(req.params.id, phone);
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Logout & reset session to scan a new WA number
app.post('/api/sessions/:id/logout', requireAdmin, async (req, res) => {
  try {
    const session = await wa.logoutAndResetSession(req.params.id);
    res.json({
      success: true,
      message: 'Sesi diputuskan. Silakan scan QR Code atau gunakan Pairing Code untuk nomor baru.',
      data: session,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Delete a custom session
app.delete('/api/sessions/:id', requireAdmin, async (req, res) => {
  try {
    await wa.deleteSession(req.params.id);
    res.json({ success: true, message: 'Sesi berhasil dihapus.' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Project API Keys management
app.get('/api/projects', requireAdmin, (req, res) => {
  res.json({ success: true, data: projects.list() });
});

app.post('/api/projects', requireAdmin, (req, res) => {
  try {
    const { name } = req.body || {};
    const created = projects.create(name);
    res.status(201).json({ success: true, data: created });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.delete('/api/projects/:id', requireAdmin, (req, res) => {
  try {
    projects.remove(req.params.id);
    res.json({ success: true, message: 'API Key project dihapus.' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// Stats & Logs
app.get('/api/stats', requireAuth, (req, res) => {
  res.json({ success: true, data: wa.getStats() });
});

app.get('/api/logs', requireAuth, (req, res) => {
  const { project, status } = req.query || {};
  res.json({ success: true, data: wa.getLogs({ project, status }) });
});

app.get('/api/logs/export', requireAdmin, (req, res) => {
  const { project, status } = req.query || {};
  const csv = wa.exportLogsCsv({ project, status });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="cogline-wa-logs.csv"');
  res.send(csv);
});

app.delete('/api/logs', requireAdmin, (req, res) => {
  wa.clearLogs();
  res.json({ success: true, message: 'Semua riwayat log berhasil dibersihkan.' });
});

// Validate whether a phone number is registered on WhatsApp (Fonnte-compatible)
app.post('/api/validate', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const target = body.target || body.phone || body.number;
    const sessionId = body.session || body.session_id || req.headers['x-wa-session'];
    const result = await wa.validateNumber(sessionId, target);
    res.json({ status: true, success: true, ...result });
  } catch (err) {
    res.status(422).json({ status: false, success: false, message: err.message });
  }
});

// Send Message / OTP / Media (supports single target or comma-separated bulk targets)
async function handleSend(req, res) {
  try {
    const body = req.body || {};
    const target = body.target || body.phone || body.to || body.number;
    const message = body.message || body.text || body.otp_message;
    const mediaUrl = body.url || body.file || body.mediaUrl;
    const filename = body.filename || body.fileName;
    const mimetype = body.mimetype;
    const sessionId = body.session || body.session_id || req.headers['x-wa-session'];
    const project = req.authProject || body.project || req.headers['x-project-name'] || 'General';

    const result = await wa.sendBulk({
      sessionId,
      targets: target,
      message,
      project,
      mediaUrl,
      filename,
      mimetype,
    });

    return res.json({
      status: true,
      success: true,
      detail: result.bulk
        ? `Bulk selesai: ${result.sent} terkirim, ${result.failed} gagal.`
        : 'Pesan berhasil dikirim via Cogline WA Gateway.',
      ...result,
    });
  } catch (err) {
    return res.status(422).json({
      status: false,
      success: false,
      reason: err.message,
      message: err.message,
    });
  }
}

app.post('/api/send', requireAuth, handleSend);
app.post('/api/send-message', requireAuth, handleSend);
app.post('/api/send-otp', requireAuth, handleSend);

app.listen(PORT, async () => {
  console.log(`[Cogline WA Gateway] Running at http://localhost:${PORT}`);
  await wa.initAll();
});
