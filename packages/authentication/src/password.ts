import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with OWASP-recommended parameters (19 MiB, t=2, p=1). Kept modest on purpose:
 * the platform shares a 16 GB host with CPU inference, and login bursts must not starve it.
 */
const ARGON2_OPTIONS = {
  // @node-rs/argon2 defaults to Argon2id.
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** A real hash of a random string, used to equalize timing when the user does not exist. */
let dummyHash: Promise<string> | undefined;
export function getDummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword('timing-equalizer-' + Math.random().toString(36));
  return dummyHash;
}
