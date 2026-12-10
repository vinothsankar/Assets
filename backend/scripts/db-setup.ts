// Creates roles, runs migrations, applies grants and seeds against the dev database.
// Usage: npm run db:setup   (requires the dev DB: node scripts/dev-db.mjs)
import { setupDatabase } from '../src/db/setup.js';

const adminUrl = process.env.ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54320/postgres';
const ownerPassword = process.env.ITAM_OWNER_PASSWORD ?? 'itam_owner_dev';
const appPassword = process.env.ITAM_APP_PASSWORD ?? 'itam_app_dev';

const { appUrl } = await setupDatabase({
  adminUrl,
  ownerPassword,
  appPassword,
  log: (m) => console.log(m),
});
console.log('db-setup complete. Set DATABASE_URL to the app role URL:');
console.log(appUrl.replace(/:[^:@/]+@/, ':****@'));
