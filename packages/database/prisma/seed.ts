/**
 * DEVELOPMENT SEED DATA — never run against production.
 *
 * Everything created here is clearly marked: the organization has is_seed_data = true and a
 * "[DEV]" name, and the users use the reserved example.com domain.
 *
 * The platform Ollama provider is NOT created here; the API registers it from OLLAMA_BASE_URL
 * on startup (see apps/api/src/services/bootstrap.ts), which is real infrastructure config.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { hashPassword } from '@xy/authentication';
import { createPrismaClient } from '../src/client';

const here = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(here, '../../../.env'), quiet: true });

if (process.env.NODE_ENV === 'production' && process.argv[2] !== '--i-know-this-is-production') {
  console.error('Refusing to seed development data while NODE_ENV=production.');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const prisma = createPrismaClient({ url, poolMax: 2 });

const SEED_PASSWORD = process.env.SEED_PASSWORD ?? 'DevPassword123!';

const users = [
  { email: 'admin@example.com', name: 'Dev Super Admin', platformRole: 'SUPER_ADMIN' as const, orgRole: 'OWNER' as const },
  { email: 'developer@example.com', name: 'Dev Developer', platformRole: 'USER' as const, orgRole: 'DEVELOPER' as const },
  { email: 'member@example.com', name: 'Dev Member', platformRole: 'USER' as const, orgRole: 'MEMBER' as const },
  { email: 'viewer@example.com', name: 'Dev Viewer', platformRole: 'USER' as const, orgRole: 'VIEWER' as const },
];

async function main() {
  const passwordHash = await hashPassword(SEED_PASSWORD);

  const org = await prisma.organization.upsert({
    where: { slug: 'dev-demo' },
    update: {},
    create: { name: '[DEV] Demo Organization', slug: 'dev-demo', isSeedData: true },
  });

  for (const u of users) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        email: u.email,
        name: u.name,
        passwordHash,
        platformRole: u.platformRole,
        lastActiveOrganizationId: org.id,
      },
    });
    await prisma.organizationMember.upsert({
      where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
      update: {},
      create: { organizationId: org.id, userId: user.id, role: u.orgRole },
    });
  }

  console.log('Seeded development data:');
  console.log(`  organization: ${org.name} (${org.slug})`);
  for (const u of users) console.log(`  ${u.orgRole.padEnd(10)} ${u.email}`);
  console.log(`  password for all seed users: ${SEED_PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
