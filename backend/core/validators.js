import { AppError } from './errors.js';

export const CHATMAIL_DOMAIN = 'chatx';
export const MAX_BIO_LENGTH = 150;
export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB exact
export const MEDIA_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours exact

export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'support',
  'chatx',
  'system',
  'root',
  'mod',
  'moderator',
  'security',
  'help',
  'null',
  'undefined',
  'api',
  'www',
  'mail',
  'postmaster',
  'abuse',
  'official',
  'staff',
  'owner',
  'bot',
  'info',
  'contact',
  'team',
  'status',
  'statuses',
  'groups',
  'group',
  'calls',
  'call',
  'settings',
  'you',
  'auth',
  'login',
  'register',
  'signup',
  'logout',
  'me',
  'profile',
  'qr',
  'chat',
  'chats',
  'everyone',
  'all',
]);

/**
 * Normalizes and validates username format & reserved words.
 * Rules: lowercase 3-24 chars, starts with letter, ends with alphanumeric,
 * allows letters, digits, single '.' or '_' (no consecutive punctuation).
 */
export function validateUsername(raw) {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_USERNAME', 'Username must be a string.');
  }
  const username = raw.trim().toLowerCase();
  if (username.length < 3 || username.length > 24) {
    throw new AppError(400, 'INVALID_USERNAME', 'Username must be between 3 and 24 characters.');
  }
  if (!/^[a-z][a-z0-9._]{1,22}[a-z0-9]$/.test(username)) {
    throw new AppError(
      400,
      'INVALID_USERNAME',
      'Username must start with a letter, end with a letter or number, and contain only lowercase letters, numbers, dots, or underscores.',
    );
  }
  if (/(\.\.|__|\._|_\.)/.test(username)) {
    throw new AppError(400, 'INVALID_USERNAME', 'Username cannot contain consecutive dots or underscores.');
  }
  if (RESERVED_USERNAMES.has(username)) {
    throw new AppError(400, 'RESERVED_USERNAME', 'This username is reserved and cannot be used.');
  }
  return username;
}

export function buildChatMail(username) {
  return `${username}@${CHATMAIL_DOMAIN}`;
}

export function validateEmail(raw) {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_EMAIL', 'Email is required.');
  }
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AppError(400, 'INVALID_EMAIL', 'Enter a valid email address.');
  }
  return email;
}

export function validatePassword(raw) {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 128) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Password must be between 8 and 128 characters.');
  }
  if (!/[A-Za-z]/.test(raw) || !/[0-9]/.test(raw)) {
    throw new AppError(400, 'WEAK_PASSWORD', 'Password must contain at least one letter and one number.');
  }
  return raw;
}

export function validateDisplayName(raw) {
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_NAME', 'Display name is required.');
  }
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (cleaned.length < 1 || cleaned.length > 50) {
    throw new AppError(400, 'INVALID_NAME', 'Display name must be between 1 and 50 characters.');
  }
  return cleaned;
}

export function validateBio(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_BIO', 'Bio must be text.');
  }
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (cleaned.length > MAX_BIO_LENGTH) {
    throw new AppError(400, 'BIO_TOO_LONG', `Bio cannot exceed ${MAX_BIO_LENGTH} characters.`);
  }
  return cleaned;
}

export function validateOptionalPhone(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'INVALID_PHONE', 'Phone number must be text.');
  }
  const cleaned = raw.trim();
  if (!/^\+?[0-9\s\-()]{7,20}$/.test(cleaned)) {
    throw new AppError(400, 'INVALID_PHONE', 'Phone number format is invalid.');
  }
  return cleaned;
}

export function sanitizeFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return 'image.jpg';
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

/**
 * Inspects actual binary magic bytes to prevent extension/MIME spoofing.
 * Only allows JPG/JPEG, PNG, and WEBP up to 5 MB.
 * Also extracts dimensions where available.
 */
export function validateImageBinary(bytes, declaredMime, filename = 'image.jpg') {
  if (!(bytes instanceof Uint8Array)) {
    throw new AppError(400, 'INVALID_MEDIA', 'Binary image payload required.');
  }
  if (bytes.byteLength === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Image file cannot be empty.');
  }
  if (bytes.byteLength > MAX_IMAGE_SIZE_BYTES) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `Image exceeds the maximum allowed size of ${MAX_IMAGE_SIZE_BYTES / (1024 * 1024)} MB.`,
    );
  }

  let detectedMime = null;
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detectedMime = 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    detectedMime = 'image/png';
  }
  // WEBP: RIFF....WEBP
  else if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    detectedMime = 'image/webp';
  }

  if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(detectedMime)) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Only JPG, JPEG, PNG, and WEBP image files are allowed.',
    );
  }

  const normalizedDeclared = typeof declaredMime === 'string' ? declaredMime.split(';')[0].trim().toLowerCase() : '';
  const normalizedDeclAlias = normalizedDeclared === 'image/jpg' ? 'image/jpeg' : normalizedDeclared;
  if (normalizedDeclAlias && normalizedDeclAlias !== detectedMime) {
    throw new AppError(
      415,
      'MIME_MISMATCH',
      `Declared file type (${normalizedDeclared}) does not match actual binary image signature (${detectedMime}).`,
    );
  }

  const safeName = sanitizeFilename(filename);
  const extMatch = safeName.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (extMatch) {
    const ext = extMatch[1];
    const validExts = {
      'image/jpeg': new Set(['jpg', 'jpeg']),
      'image/png': new Set(['png']),
      'image/webp': new Set(['webp']),
    };
    if (!validExts[detectedMime].has(ext)) {
      throw new AppError(
        415,
        'EXTENSION_MISMATCH',
        `File extension .${ext} does not match detected image type (${detectedMime}).`,
      );
    }
  }

  const dims = extractImageDimensions(bytes, detectedMime);
  return {
    mimeType: detectedMime,
    sizeBytes: bytes.byteLength,
    filename: safeName,
    width: dims.width,
    height: dims.height,
  };
}

function extractImageDimensions(bytes, mimeType) {
  try {
    if (mimeType === 'image/png' && bytes.length >= 24) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
    }
    if (mimeType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) break;
        const marker = bytes[i + 1];
        if (marker === 0xd8 || marker === 0xd9) {
          i += 2;
          continue;
        }
        const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)) {
          const height = (bytes[i + 5] << 8) | bytes[i + 6];
          const width = (bytes[i + 7] << 8) | bytes[i + 8];
          return { width, height };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
    if (mimeType === 'image/webp' && bytes.length >= 30) {
      const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
      if (chunk === 'VP8X' && bytes.length >= 30) {
        const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
        const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && bytes.length >= 30) {
        const w = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
        const h = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
        return { width: w, height: h };
      }
    }
  } catch {
    // Dimensions are optional metadata; never fail valid image parsing here
  }
  return { width: null, height: null };
}
