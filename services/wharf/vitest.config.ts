import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' },
    miniflare: { bindings: {
      GLASS_ORIGIN: 'https://glass.test', API_ORIGIN: 'https://state.test', GITHUB_CLIENT_ID: 'stub-client',
      GITHUB_ALLOWLIST: '["123","456"]', AUTH_SECRET: 'test-only-auth-secret-not-a-real-credential-32bytes', GITHUB_CLIENT_SECRET: 'stub-secret',
      TOKEN_SECRET: 'test-only-token-signing-secret-not-for-deployment', SLACK_CLIENT_ID: 'stub-slack-client', SLACK_CLIENT_SECRET: 'stub-slack-secret', SLACK_SIGNING_SECRET: 'stub-signing-secret',
      REVIEW_CREDENTIAL_VERIFIER: 'pbkdf2-sha256$1000$dGVzdC1vbmx5LXJldmlldy1zYWx0$rxFPA3rgXiyYdkCCAqY9girFvC0iN-XTwgZK9iA4ers',
    } } })],
  test: {
    include: ['test/**/*.test.ts'],
    fileParallelism: false,
    ...(process.platform === 'win32' && { testTimeout: 30_000, hookTimeout: 30_000 }),
  },
});
