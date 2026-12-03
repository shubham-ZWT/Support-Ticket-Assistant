/**
 * Operator commands that need no signed-in user. Used once to create the first super admin.
 *
 *   npm run auth:create-super-admin -- you@company.com "Your Name"
 *
 * It creates the account and sends the invitation email. If email is not configured it prints the link instead,
 * which is the only copy: treat it like a password.
 */
import { prisma } from '../db/prisma';
import { normalizeEmail, sendInvite } from './auth.service';

async function createSuperAdmin(emailArg: string | undefined, nameArg: string | undefined) {
  const email = emailArg ? normalizeEmail(emailArg) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Usage: npm run auth:create-super-admin -- <email> [name]');

  let user = await prisma.user.findUnique({ where: { email } });
  if (user) {
    if (user.role !== 'super_admin') throw new Error(`${email} already exists as a ${user.role}.`);
    if (user.status !== 'invited') throw new Error(`${email} is already an active super admin. Use "Forgot password" to regain access.`);
  } else {
    user = await prisma.user.create({ data: { email, name: nameArg?.trim() ?? '', role: 'super_admin', status: 'invited' } });
  }

  const invite = await sendInvite(user, 'The platform operator');
  if (invite.emailSent) console.log(`Invitation emailed to ${email}.`);
  else console.log(`Email is not configured. Open this link to set the password for ${email} (single use):\n\n${invite.inviteUrl}\n`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'create-super-admin') await createSuperAdmin(args[0], args[1]);
  else throw new Error('Commands: create-super-admin <email> [name]');
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
