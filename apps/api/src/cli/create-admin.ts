/**
 * Create or promote a platform super admin.
 *   pnpm admin:create --email admin@company.com --name "Ops Admin" --password '...'
 * In containers: docker compose exec api node dist/cli/create-admin.js --email ... --password ...
 */
import { parseArgs } from 'node:util';
import { hashPassword } from '@xy/authentication';
import { createPrismaClient } from '@xy/database';
import { baseEnvSchema, loadEnv } from '@xy/platform';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    name: { type: 'string', default: 'Platform Admin' },
    password: { type: 'string' },
  },
});

async function main() {
  const env = loadEnv(baseEnvSchema.pick({ DATABASE_URL: true, NODE_ENV: true }));
  const email = values.email?.trim().toLowerCase();
  if (!email || !email.includes('@')) throw new Error('--email is required');
  const db = createPrismaClient({ url: env.DATABASE_URL, poolMax: 1 });
  try {
    const existing = await db.user.findUnique({ where: { email } });
    if (existing) {
      await db.user.update({
        where: { id: existing.id },
        data: {
          platformRole: 'SUPER_ADMIN',
          ...(values.password ? { passwordHash: await hashPassword(values.password), passwordChangedAt: new Date() } : {}),
        },
      });
      console.log(`Promoted ${email} to SUPER_ADMIN${values.password ? ' and reset the password' : ''}.`);
      return;
    }
    if (!values.password || values.password.length < 10) throw new Error('--password (at least 10 characters) is required for a new user');
    await db.user.create({
      data: { email, name: values.name!, passwordHash: await hashPassword(values.password), platformRole: 'SUPER_ADMIN' },
    });
    console.log(`Created super admin ${email}. Sign in and create an organization from the dashboard.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
