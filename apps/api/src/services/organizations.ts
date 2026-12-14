import { randomBytes } from 'node:crypto';
import type { Prisma } from '@xy/database';

type Tx = Pick<Prisma.TransactionClient, 'organization'>;

export function slugify(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'org'
  );
}

export async function uniqueOrgSlug(tx: Tx, name: string): Promise<string> {
  const base = slugify(name);
  if (!(await tx.organization.findUnique({ where: { slug: base } }))) return base;
  for (let i = 0; i < 5; i++) {
    const candidate = `${base}-${randomBytes(3).toString('hex')}`;
    if (!(await tx.organization.findUnique({ where: { slug: candidate } }))) return candidate;
  }
  return `${base}-${randomBytes(6).toString('hex')}`;
}
