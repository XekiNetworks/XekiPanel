import { loadMasterConfig } from '../config/index.js';
import { SqliteDatabase } from '../db/database.js';
import { migrate } from '../db/migrate.js';
import { SettingsRepository } from '../db/repositories/settings.js';
import { UserRepository } from '../db/repositories/users.js';
import { AuthService } from '../services/auth-service.js';

function usage(): never {
  console.error('Usage: pnpm admin:create -- <username> <password> [--reset]');
  process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const reset = args.includes('--reset');
  // Root-level `pnpm admin:create -- ...` forwards the literal separator through the nested script.
  const positional = args.filter((arg) => arg !== '--reset' && arg !== '--');
  const [username, password] = positional;
  if (!username || !password) usage();

  const { config } = loadMasterConfig();
  const db = new SqliteDatabase(config.database.path);
  migrate(db);
  try {
    const auth = new AuthService(new UserRepository(db), new SettingsRepository(db), config.security.jwt_secret);
    const result = await auth.createAdmin(username, password, { reset });
    console.log(result.created ? `Admin "${result.user.username}" created.` : `Password for "${result.user.username}" reset.`);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
