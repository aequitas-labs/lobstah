import { env } from 'cloudflare:test';
import { getMigrations } from 'better-auth/db/migration';
import { wharfAuth } from '../src/auth.js';
import slackSchema from '../migrations/0002_slack.sql?raw';
import slackGroundsSchema from '../migrations/0003_slack_grounds.sql?raw';
import slackWharfSchema from '../migrations/0004_slack_link_wharf.sql?raw';
import appSignInSchema from '../migrations/0005_app_sign_in.sql?raw';
import pushDeviceSchema from '../migrations/0006_push_devices.sql?raw';
import fcmPushDeviceSchema from '../migrations/0010_fcm_push_devices.sql?raw';
import widgetTokenSchema from '../migrations/0007_widget_tokens.sql?raw';
import helmMessageTokenSchema from '../migrations/0008_helm_message_tokens.sql?raw';
import reviewSessionSchema from '../migrations/0009_review_sessions.sql?raw';

export const slackMigrations = (...files: string[]) => files.join('\n').replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)
  .map((s) => s.replace(/^CREATE (TABLE|INDEX) /, 'CREATE $1 IF NOT EXISTS '));
export const SLACK_MIGRATIONS = { slackSchema, slackGroundsSchema, slackWharfSchema };

export async function authFixtures() {
  const auth = wharfAuth(env);
  await (await getMigrations(auth.options)).runMigrations();
  await env.AUTH_DB.exec('CREATE TABLE IF NOT EXISTS deletionReceipt (account text primary key, credentialHash text not null, keyHash text not null)');
  await env.AUTH_DB.exec('DELETE FROM deletionReceipt');
  await env.AUTH_DB.batch(slackMigrations(slackSchema, slackGroundsSchema, slackWharfSchema, appSignInSchema, pushDeviceSchema, fcmPushDeviceSchema, widgetTokenSchema, helmMessageTokenSchema, reviewSessionSchema).map((s) => env.AUTH_DB.prepare(s)));
  await env.AUTH_DB.exec('DELETE FROM appSignIn');
  await env.AUTH_DB.exec('DELETE FROM pushDevice');
  await env.AUTH_DB.exec('DELETE FROM widgetToken');
  await env.AUTH_DB.exec('DELETE FROM helmMessageToken');
  await env.AUTH_DB.exec('DELETE FROM reviewSession');
  for (const table of ['slackInstallation', 'slackLink', 'slackConnect']) await env.AUTH_DB.exec(`DELETE FROM ${table}`);
  await env.AUTH_DB.exec('DELETE FROM rateLimit');
  const context = await auth.$context;
  for (const [id, githubId, token] of [['a', '123', 'test-helm-a'], ['b', '456', 'test-helm-b']]) {
    if (!await context.internalAdapter.findUserById(id)) await context.adapter.create({ model: 'user', forceAllowId: true, data: { id, name: id, email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() } });
    await context.adapter.deleteMany({ model: 'account', where: [{ field: 'userId', value: id }] });
    await context.adapter.create({ model: 'account', data: { providerId: 'github', accountId: githubId, userId: id, createdAt: new Date(), updatedAt: new Date() } });
    await context.adapter.deleteMany({ model: 'session', where: [{ field: 'token', value: token }] });
    await context.adapter.create({ model: 'session', data: { token, userId: id, expiresAt: new Date(Date.now() + 3600000), createdAt: new Date(), updatedAt: new Date() } });
  }
}
