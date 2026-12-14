import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM envelope for secrets at rest (provider API keys, integration credentials).
 * Format: `v1:<keyId>:<iv b64url>:<tag b64url>:<ciphertext b64url>`.
 *
 * The keyring supports rotation: encrypt with the current key, decrypt with any key whose id
 * appears in the ciphertext.
 */
export interface Keyring {
  currentKeyId: string;
  keys: Map<string, Buffer>;
}

const VERSION = 'v1';

/**
 * Parses `ENCRYPTION_KEYS` such as `k1:<base64 32 bytes>,k2:<base64 32 bytes>`.
 * The first entry is the current key.
 */
export function parseKeyring(spec: string): Keyring {
  const entries = spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error('ENCRYPTION_KEYS is empty');
  const keys = new Map<string, Buffer>();
  for (const entry of entries) {
    const idx = entry.indexOf(':');
    if (idx <= 0) throw new Error('ENCRYPTION_KEYS entries must look like "<id>:<base64 key>"');
    const id = entry.slice(0, idx);
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) throw new Error(`Invalid encryption key id "${id}"`);
    const key = Buffer.from(entry.slice(idx + 1), 'base64');
    if (key.length !== 32) throw new Error(`Encryption key "${id}" must decode to 32 bytes`);
    keys.set(id, key);
  }
  return { currentKeyId: entries[0]!.slice(0, entries[0]!.indexOf(':')), keys };
}

export function encryptSecret(plaintext: string, keyring: Keyring): string {
  const key = keyring.keys.get(keyring.currentKeyId)!;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, keyring.currentKeyId, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join(':');
}

export function decryptSecret(payload: string, keyring: Keyring): string {
  const parts = payload.split(':');
  if (parts.length !== 5 || parts[0] !== VERSION) throw new Error('Unsupported ciphertext format');
  const [, keyId, ivB64, tagB64, dataB64] = parts as [string, string, string, string, string];
  const key = keyring.keys.get(keyId);
  if (!key) throw new Error(`Unknown encryption key id "${keyId}"`);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
}

export function secretHint(secret: string): string {
  return secret.length <= 8 ? '••••' : secret.slice(-4);
}
