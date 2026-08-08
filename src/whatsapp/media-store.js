import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MEDIA_DIR = path.join(__dirname, '..', '..', 'data', 'media');

/**
 * In-memory index of latest WhatsApp media per phone, with files on disk.
 * Raw images are deleted after field extraction (privacy contract).
 */
export function createMediaStore({ dir = DEFAULT_MEDIA_DIR } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  /** @type {Map<string, { phone: string, path: string, contentType: string, receivedAt: string }>} */
  const latest = new Map();

  return {
    /**
     * @param {string} phone
     * @param {Buffer} buffer
     * @param {string} contentType
     */
    save(phone, buffer, contentType) {
      const safePhone = phone.replace(/[^\d+]/g, '');
      const ext = extensionFor(contentType);
      const filename = `${safePhone}-${Date.now()}${ext}`;
      const filePath = path.join(dir, filename);
      fs.writeFileSync(filePath, buffer);

      // Replace previous media for this phone — delete old file.
      const prev = latest.get(safePhone);
      if (prev?.path && prev.path !== filePath) {
        try {
          fs.unlinkSync(prev.path);
        } catch {
          /* ignore */
        }
      }

      const entry = {
        phone: safePhone,
        path: filePath,
        contentType,
        receivedAt: new Date().toISOString(),
      };
      latest.set(safePhone, entry);
      logger.info({ phone: safePhone, contentType, bytes: buffer.length }, 'whatsapp media saved');
      return entry;
    },

    getLatest(phone) {
      const safePhone = phone.replace(/[^\d+]/g, '');
      return latest.get(safePhone) ?? null;
    },

    readLatest(phone) {
      const entry = this.getLatest(phone);
      if (!entry) return null;
      return {
        ...entry,
        buffer: fs.readFileSync(entry.path),
      };
    },

    /** Delete raw image after vision extraction. */
    deleteLatest(phone) {
      const safePhone = phone.replace(/[^\d+]/g, '');
      const entry = latest.get(safePhone);
      if (!entry) return false;
      try {
        fs.unlinkSync(entry.path);
      } catch {
        /* ignore */
      }
      latest.delete(safePhone);
      return true;
    },

    clear() {
      for (const entry of latest.values()) {
        try {
          fs.unlinkSync(entry.path);
        } catch {
          /* ignore */
        }
      }
      latest.clear();
    },
  };
}

function extensionFor(contentType) {
  if (!contentType) return '.bin';
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return '.jpg';
  if (contentType.includes('png')) return '.png';
  if (contentType.includes('webp')) return '.webp';
  if (contentType.includes('pdf')) return '.pdf';
  return '.bin';
}
