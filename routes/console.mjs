import { grantAdmin } from '../app/Console/Commands/GrantAdmin.mjs';

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'admin:grant' && args.length === 1) {
    const result = grantAdmin(args[0]);
    console.log(`${result.email}: ${result.role}${result.verified ? '' : ' (email verification required before access)'}`);
  } else if (command === 'data:relocate' && !args.length) {
    const { relocateLegacyData } = await import('../app/Console/Commands/RelocateLegacyData.mjs');
    const result = await relocateLegacyData();
    console.log(`Verified database installed at ${result.database}. Original files kept for rollback.`);
  } else if (command === 'app:install') {
    const { installApp } = await import('../app/Console/Commands/InstallApp.mjs');
    await installApp(args);
  } else throw new Error('Usage: npm run console -- admin:grant <account-email> | data:relocate | app:install');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
