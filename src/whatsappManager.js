const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

const AUTH_ROOT = path.join(__dirname, '..', 'auth_info');
const DATA_ROOT = path.join(__dirname, '..', 'data');
const SESSIONS_FILE = path.join(DATA_ROOT, 'sessions.json');
const LOGS_FILE = path.join(DATA_ROOT, 'logs.json');
const SEND_DELAY_MS = Math.max(400, Number(process.env.SEND_DELAY_MS || 1200));
const DEFAULT_SESSION = (process.env.DEFAULT_SESSION || 'main').trim() || 'main';
const RATE_LIMIT_MAX = Math.max(1, Number(process.env.RATE_LIMIT_MAX || 5));
const RATE_LIMIT_WINDOW_MS = Math.max(10, Number(process.env.RATE_LIMIT_WINDOW_SEC || 60)) * 1000;
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const ALERT_WEBHOOK_URL = (process.env.ALERT_WEBHOOK_URL || '').trim();

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });

function ensureDirs() {
  if (!fs.existsSync(AUTH_ROOT)) fs.mkdirSync(AUTH_ROOT, { recursive: true });
  if (!fs.existsSync(DATA_ROOT)) fs.mkdirSync(DATA_ROOT, { recursive: true });
}

function normalizePhoneToJid(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) {
    throw new Error('Nomor tujuan tidak valid atau kosong.');
  }
  if (digits.startsWith('0')) {
    digits = '62' + digits.slice(1);
  } else if (digits.startsWith('8')) {
    digits = '62' + digits;
  }
  if (digits.length < 9 || digits.length > 16) {
    throw new Error('Panjang nomor WhatsApp tidak valid.');
  }
  return {
    normalizedPhone: digits,
    jid: `${digits}@s.whatsapp.net`,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildMediaPayload(mediaUrl, caption, filename, mimetype) {
  const cleanUrl = String(mediaUrl || '').trim();
  let parsed;
  try {
    parsed = new URL(cleanUrl);
  } catch (_) {
    throw new Error('URL media tidak valid.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('URL media harus menggunakan http:// atau https://.');
  }

  const ext = path.extname(parsed.pathname || '').toLowerCase();
  const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext)
    || String(mimetype || '').startsWith('image/');

  if (isImage) {
    return {
      image: { url: cleanUrl },
      caption: caption || undefined,
    };
  }

  const isVideo = ['.mp4', '.mov', '.avi', '.mkv'].includes(ext)
    || String(mimetype || '').startsWith('video/');

  if (isVideo) {
    return {
      video: { url: cleanUrl },
      caption: caption || undefined,
    };
  }

  const resolvedName = String(filename || '').trim() || path.basename(parsed.pathname) || 'attachment.pdf';
  const resolvedMime = String(mimetype || '').trim()
    || (ext === '.pdf' ? 'application/pdf' : 'application/octet-stream');

  return {
    document: { url: cleanUrl },
    fileName: resolvedName,
    mimetype: resolvedMime,
    caption: caption || undefined,
  };
}

class WhatsAppManager {
  constructor() {
    ensureDirs();
    this.sessions = new Map();
    this.logs = this._readLogs();
    this.rateMap = new Map();
  }

  _checkRateLimit(normalizedPhone) {
    const now = Date.now();
    const history = (this.rateMap.get(normalizedPhone) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS,
    );
    if (history.length >= RATE_LIMIT_MAX) {
      throw new Error(
        `Terlalu banyak permintaan ke +${normalizedPhone}. Maksimal ${RATE_LIMIT_MAX} pesan per ${Math.round(RATE_LIMIT_WINDOW_MS / 1000)} detik.`,
      );
    }
    history.push(now);
    this.rateMap.set(normalizedPhone, history);
  }

  async _sendAlert(title, detail) {
    const text = `⚠️ *[Cogline WA Gateway] ${title}*\n${detail}\nWaktu: ${new Date().toLocaleString('id-ID')}`;

    if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
      fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text,
          parse_mode: 'Markdown',
        }),
      }).catch(() => {});
    }

    if (ALERT_WEBHOOK_URL) {
      fetch(ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'wa_session_alert',
          title,
          detail,
          timestamp: new Date().toISOString(),
        }),
      }).catch(() => {});
    }
  }

  _readSavedSessionIds() {
    try {
      if (fs.existsSync(SESSIONS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return [...new Set(parsed.map((s) => String(s).trim()).filter(Boolean))];
        }
      }
    } catch (_) {}
    return [DEFAULT_SESSION];
  }

  _persistSessionIds() {
    try {
      const ids = Array.from(this.sessions.keys());
      fs.writeFileSync(SESSIONS_FILE, JSON.stringify(ids, null, 2));
    } catch (_) {}
  }

  _readLogs() {
    try {
      if (fs.existsSync(LOGS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(LOGS_FILE, 'utf8'));
        if (Array.isArray(parsed)) return parsed.slice(0, 300);
      }
    } catch (_) {}
    return [];
  }

  _appendLog(entry) {
    this.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    });
    if (this.logs.length > 300) {
      this.logs = this.logs.slice(0, 300);
    }
    try {
      fs.writeFileSync(LOGS_FILE, JSON.stringify(this.logs, null, 2));
    } catch (_) {}
  }

  async initAll() {
    const ids = this._readSavedSessionIds();
    for (const id of ids) {
      await this.startSession(id);
    }
  }

  async startSession(sessionId) {
    const cleanId = String(sessionId || DEFAULT_SESSION)
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!cleanId) throw new Error('Nama sesi tidak valid.');

    const existing = this.sessions.get(cleanId);
    if (existing && existing.socket && (existing.status === 'connected' || existing.status === 'connecting' || existing.status === 'qr')) {
      return this.getSessionInfo(cleanId);
    }

    const sessionState = existing || {
      id: cleanId,
      socket: null,
      status: 'connecting',
      qrDataUrl: null,
      pairingCode: null,
      phoneNumber: null,
      pushName: null,
      lastConnectedAt: null,
      lastError: null,
      queue: Promise.resolve(),
      reconnectAttempts: 0,
      reconnectTimer: null,
      isDeleted: false,
    };

    if (sessionState.reconnectTimer) {
      clearTimeout(sessionState.reconnectTimer);
      sessionState.reconnectTimer = null;
    }

    sessionState.isDeleted = false;
    sessionState.status = 'connecting';
    sessionState.lastError = null;
    sessionState.pairingCode = null;
    this.sessions.set(cleanId, sessionState);
    this._persistSessionIds();

    const authDir = path.join(AUTH_ROOT, cleanId);
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1015901307] }));

    const sock = makeWASocket({
      version,
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: ['Cogline WA Gateway', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
    });

    sessionState.socket = sock;

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (sessionState.isDeleted) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          sessionState.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          sessionState.status = 'qr';
        } catch (err) {
          sessionState.lastError = err.message;
        }
      }

      if (connection === 'open') {
        sessionState.status = 'connected';
        sessionState.qrDataUrl = null;
        sessionState.pairingCode = null;
        sessionState.reconnectAttempts = 0;
        sessionState.lastConnectedAt = new Date().toISOString();
        sessionState.lastError = null;
        const rawUser = sock.user || {};
        sessionState.phoneNumber = rawUser.id ? String(rawUser.id).split(':')[0].split('@')[0] : null;
        sessionState.pushName = rawUser.name || rawUser.verifiedName || null;
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        sessionState.socket = null;
        sessionState.qrDataUrl = null;
        sessionState.pairingCode = null;

        if (isLoggedOut) {
          sessionState.status = 'logged_out';
          sessionState.phoneNumber = null;
          sessionState.pushName = null;
          this._sendAlert(
            `Sesi '${cleanId}' Terputus (Logged Out)`,
            'Perangkat WhatsApp keluar. Segera scan QR / tautkan ulang nomor di dashboard.',
          );
          try {
            fs.rmSync(authDir, { recursive: true, force: true });
          } catch (_) {}
          sessionState.reconnectTimer = setTimeout(() => {
            this.startSession(cleanId).catch(() => {});
          }, 1500);
        } else {
          sessionState.status = 'disconnected';
          sessionState.lastError = lastDisconnect?.error?.message || 'Koneksi terputus, menyambung ulang...';
          sessionState.reconnectAttempts += 1;
          if (sessionState.reconnectAttempts === 3) {
            this._sendAlert(
              `Sesi '${cleanId}' Mengalami Gangguan`,
              `Gagal terhubung ulang (${sessionState.reconnectAttempts}x): ${sessionState.lastError}`,
            );
          }
          const backoffMs = Math.min(30000, 2000 * sessionState.reconnectAttempts);
          sessionState.reconnectTimer = setTimeout(() => {
            this.startSession(cleanId).catch(() => {});
          }, backoffMs);
        }
      }
    });

    return this.getSessionInfo(cleanId);
  }

  async requestPairingCode(sessionId, phoneNumber) {
    const chosenId = String(sessionId || DEFAULT_SESSION).trim() || DEFAULT_SESSION;
    const s = this.sessions.get(chosenId);
    if (!s) throw new Error(`Sesi '${chosenId}' tidak ditemukan.`);
    if (s.status === 'connected') {
      throw new Error(`Sesi '${chosenId}' sudah terhubung. Logout terlebih dahulu jika ingin ganti nomor.`);
    }

    const { normalizedPhone } = normalizePhoneToJid(phoneNumber);

    if (!s.socket) {
      await this.startSession(chosenId);
      await sleep(1200);
    }

    const active = this.sessions.get(chosenId);
    if (!active?.socket || typeof active.socket.requestPairingCode !== 'function') {
      throw new Error('Socket WhatsApp belum siap membuat pairing code. Coba beberapa detik lagi.');
    }

    const code = await active.socket.requestPairingCode(normalizedPhone);
    const formatted = String(code || '').match(/.{1,4}/g)?.join('-') || String(code || '');
    active.pairingCode = formatted;
    return {
      sessionId: chosenId,
      phoneNumber: normalizedPhone,
      pairingCode: formatted,
    };
  }

  async logoutAndResetSession(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`Sesi '${sessionId}' tidak ditemukan.`);

    if (s.reconnectTimer) {
      clearTimeout(s.reconnectTimer);
      s.reconnectTimer = null;
    }

    try {
      if (s.socket) {
        await s.socket.logout().catch(() => {});
        s.socket.end?.();
      }
    } catch (_) {}

    s.socket = null;
    s.qrDataUrl = null;
    s.pairingCode = null;
    s.phoneNumber = null;
    s.pushName = null;
    s.status = 'connecting';

    const authDir = path.join(AUTH_ROOT, sessionId);
    try {
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (_) {}

    await this.startSession(sessionId);
    return this.getSessionInfo(sessionId);
  }

  async deleteSession(sessionId) {
    if (sessionId === DEFAULT_SESSION) {
      throw new Error('Sesi utama tidak dapat dihapus. Gunakan fitur Ganti Nomor / Logout.');
    }
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`Sesi '${sessionId}' tidak ditemukan.`);

    s.isDeleted = true;
    if (s.reconnectTimer) {
      clearTimeout(s.reconnectTimer);
      s.reconnectTimer = null;
    }

    this.sessions.delete(sessionId);
    this._persistSessionIds();

    try {
      if (s.socket) {
        s.socket.ev?.removeAllListeners?.('connection.update');
        s.socket.ev?.removeAllListeners?.('creds.update');
        await Promise.race([
          s.socket.logout().catch(() => {}),
          sleep(1500),
        ]);
        s.socket.end?.();
      }
    } catch (_) {}

    const authDir = path.join(AUTH_ROOT, sessionId);
    try {
      fs.rmSync(authDir, { recursive: true, force: true });
    } catch (_) {}
  }

  getSessionInfo(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return {
      id: s.id,
      status: s.status,
      phoneNumber: s.phoneNumber,
      pushName: s.pushName,
      qrDataUrl: s.qrDataUrl,
      pairingCode: s.pairingCode,
      lastConnectedAt: s.lastConnectedAt,
      lastError: s.lastError,
      isDefault: s.id === DEFAULT_SESSION,
    };
  }

  listSessions() {
    return Array.from(this.sessions.keys()).map((id) => this.getSessionInfo(id));
  }

  getLogs({ project, status } = {}) {
    return this.logs.filter((l) => {
      if (project && project !== 'all' && String(l.project || '').toLowerCase() !== String(project).toLowerCase()) {
        return false;
      }
      if (status && status !== 'all' && l.status !== status) {
        return false;
      }
      return true;
    });
  }

  clearLogs() {
    this.logs = [];
    try {
      fs.writeFileSync(LOGS_FILE, JSON.stringify([], null, 2));
    } catch (_) {}
  }

  exportLogsCsv({ project, status } = {}) {
    const rows = this.getLogs({ project, status });
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = ['Waktu', 'Project', 'Sesi', 'Target', 'Tipe', 'Status', 'MessageId', 'Pesan/Error'].map(esc).join(',');
    const lines = rows.map((l) =>
      [l.timestamp, l.project, l.sessionId, l.target, l.type || 'text', l.status, l.messageId || '', l.error || l.preview || '']
        .map(esc)
        .join(','),
    );
    return [header, ...lines].join('\n');
  }

  getStats() {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    let sentTotal = 0;
    let failedTotal = 0;
    let sentToday = 0;
    const byProject = {};

    for (const log of this.logs) {
      const proj = log.project || 'General';
      if (!byProject[proj]) byProject[proj] = { sent: 0, failed: 0 };

      if (log.status === 'sent') {
        sentTotal += 1;
        byProject[proj].sent += 1;
        if (String(log.timestamp || '').startsWith(todayPrefix)) {
          sentToday += 1;
        }
      } else {
        failedTotal += 1;
        byProject[proj].failed += 1;
      }
    }

    const sessions = this.listSessions();
    const connectedSessions = sessions.filter((s) => s.status === 'connected').length;

    return {
      sentTotal,
      failedTotal,
      sentToday,
      totalSessions: sessions.length,
      connectedSessions,
      byProject,
    };
  }

  async validateNumber(sessionId, target) {
    const chosenId = String(sessionId || DEFAULT_SESSION).trim() || DEFAULT_SESSION;
    const session = this.sessions.get(chosenId);
    if (!session || session.status !== 'connected' || !session.socket) {
      throw new Error(`Sesi '${chosenId}' belum terhubung ke WhatsApp.`);
    }

    const { normalizedPhone, jid } = normalizePhoneToJid(target);
    const results = await session.socket.onWhatsApp(jid);
    const entry = Array.isArray(results) ? results[0] : null;
    const exists = Boolean(entry?.exists);

    return {
      exists,
      target: normalizedPhone,
      jid: entry?.jid || jid,
      session: chosenId,
    };
  }

  async sendMessage({ sessionId, target, message, project = 'General', mediaUrl, filename, mimetype, allowFailover = true }) {
    let chosenId = String(sessionId || DEFAULT_SESSION).trim() || DEFAULT_SESSION;
    let session = this.sessions.get(chosenId);

    // Auto-failover ke sesi lain yang aktif jika sesi utama sedang terputus
    if ((!session || session.status !== 'connected' || !session.socket) && allowFailover) {
      for (const [altId, altSession] of this.sessions.entries()) {
        if (altSession.status === 'connected' && altSession.socket) {
          chosenId = altId;
          session = altSession;
          break;
        }
      }
    }

    if (!session) {
      throw new Error(`Sesi WhatsApp '${chosenId}' tidak ditemukan.`);
    }
    if (session.status !== 'connected' || !session.socket) {
      throw new Error(`Sesi '${chosenId}' belum terhubung ke WhatsApp (status: ${session.status}). Silakan scan QR atau tautkan kode di dashboard.`);
    }

    const cleanMessage = String(message || '').trim();
    const cleanMedia = String(mediaUrl || '').trim();
    if (!cleanMessage && !cleanMedia) {
      throw new Error('Isi pesan atau URL media tidak boleh kosong.');
    }

    const { normalizedPhone, jid } = normalizePhoneToJid(target);
    this._checkRateLimit(normalizedPhone);
    const contentPayload = cleanMedia
      ? buildMediaPayload(cleanMedia, cleanMessage, filename, mimetype)
      : { text: cleanMessage };

    // Antrean per-sesi + validasi nomor + simulasi mengetik + jeda acak anti-ban
    const resultPromise = session.queue.then(async () => {
      try {
        const waCheck = await session.socket.onWhatsApp(jid).catch(() => null);
        const onWa = Array.isArray(waCheck) ? waCheck[0] : null;
        if (onWa && onWa.exists === false) {
          throw new Error(`Nomor ${normalizedPhone} tidak terdaftar di WhatsApp.`);
        }
        const finalJid = onWa?.jid || jid;

        // Simulasi status sedang mengetik agar pengiriman natural
        await session.socket.presenceSubscribe(finalJid).catch(() => {});
        await session.socket.sendPresenceUpdate('composing', finalJid).catch(() => {});
        await sleep(350 + Math.floor(Math.random() * 450));

        const sent = await session.socket.sendMessage(finalJid, contentPayload);
        await session.socket.sendPresenceUpdate('paused', finalJid).catch(() => {});

        const previewText = cleanMedia
          ? `[Media] ${cleanMessage || cleanMedia}`.slice(0, 80)
          : cleanMessage.slice(0, 80);

        this._appendLog({
          sessionId: chosenId,
          project: String(project || 'General'),
          target: normalizedPhone,
          status: 'sent',
          type: cleanMedia ? 'media' : 'text',
          messageId: sent?.key?.id || null,
          preview: previewText,
        });

        // Jeda antar pesan dengan jitter acak (+0..600ms)
        await sleep(SEND_DELAY_MS + Math.floor(Math.random() * 600));

        return {
          success: true,
          session: chosenId,
          target: normalizedPhone,
          type: cleanMedia ? 'media' : 'text',
          messageId: sent?.key?.id || null,
        };
      } catch (err) {
        const previewText = cleanMedia
          ? `[Media] ${cleanMessage || cleanMedia}`.slice(0, 80)
          : cleanMessage.slice(0, 80);

        this._appendLog({
          sessionId: chosenId,
          project: String(project || 'General'),
          target: normalizedPhone,
          status: 'failed',
          type: cleanMedia ? 'media' : 'text',
          error: err.message,
          preview: previewText,
        });
        throw err;
      }
    });

    session.queue = resultPromise.catch(() => {});
    return resultPromise;
  }

  async sendBulk({ sessionId, targets, message, project = 'General', mediaUrl, filename, mimetype }) {
    const rawList = Array.isArray(targets)
      ? targets
      : String(targets || '')
          .split(/[,;\n]+/)
          .map((t) => t.trim())
          .filter(Boolean);

    const uniqueTargets = [...new Set(rawList)];
    if (uniqueTargets.length === 0) {
      throw new Error('Nomor tujuan tidak boleh kosong.');
    }

    if (uniqueTargets.length === 1) {
      return this.sendMessage({
        sessionId,
        target: uniqueTargets[0],
        message,
        project,
        mediaUrl,
        filename,
        mimetype,
      });
    }

    const results = [];
    let sent = 0;
    let failed = 0;

    for (const target of uniqueTargets) {
      try {
        const res = await this.sendMessage({
          sessionId,
          target,
          message,
          project,
          mediaUrl,
          filename,
          mimetype,
        });
        sent += 1;
        results.push(res);
      } catch (err) {
        failed += 1;
        results.push({ success: false, target, error: err.message });
      }
    }

    return {
      success: sent > 0,
      bulk: true,
      total: uniqueTargets.length,
      sent,
      failed,
      results,
    };
  }
}

module.exports = new WhatsAppManager();
