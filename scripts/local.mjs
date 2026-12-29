import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

// The local emulator captures mail in files. Never create deployment secrets
// here, never overwrite an operator's existing development credentials.
try {
  await writeFile(
    '.dev.vars',
    'AUTH_SECRET="' + randomBytes(32).toString('base64') + '"\nEMAIL_FROM="pixiviz@example.com"\n',
    { flag: 'wx', mode: 0o600 },
  );
  console.log('Created .dev.vars for simulated local email.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Using existing .dev.vars unchanged.');
}
