const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_ROOT = path.join(__dirname, '..', 'data');
const PROJECTS_FILE = path.join(DATA_ROOT, 'projects.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_ROOT)) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
  }
}

class ProjectStore {
  constructor() {
    ensureDataDir();
    this.projects = this._read();
  }

  _read() {
    try {
      if (fs.existsSync(PROJECTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return [];
  }

  _save() {
    try {
      ensureDataDir();
      fs.writeFileSync(PROJECTS_FILE, JSON.stringify(this.projects, null, 2));
    } catch (_) {}
  }

  list() {
    return this.projects.map((p) => ({
      id: p.id,
      name: p.name,
      token: p.token,
      createdAt: p.createdAt,
    }));
  }

  findByToken(token) {
    if (!token) return null;
    return this.projects.find((p) => p.token === token) || null;
  }

  create(name) {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 50) {
      throw new Error('Nama project wajib diisi (maksimal 50 karakter).');
    }
    if (this.projects.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`Project '${cleanName}' sudah terdaftar.`);
    }

    const project = {
      id: crypto.randomBytes(6).toString('hex'),
      name: cleanName,
      token: `cgl_${crypto.randomBytes(18).toString('hex')}`,
      createdAt: new Date().toISOString(),
    };

    this.projects.unshift(project);
    this._save();
    return project;
  }

  remove(id) {
    const idx = this.projects.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error('Project tidak ditemukan.');
    }
    this.projects.splice(idx, 1);
    this._save();
  }
}

module.exports = new ProjectStore();
