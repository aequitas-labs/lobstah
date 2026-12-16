#!/usr/bin/env node
import { pbkdf2Sync, randomBytes } from 'node:crypto';

const ITERATIONS = 100_000;
const credential = randomBytes(24).toString('base64url');
const salt = randomBytes(16);
const hash = pbkdf2Sync(credential, salt, ITERATIONS, 32, 'sha256');
const verifier = `pbkdf2-sha256$${ITERATIONS}$${salt.toString('base64url')}$${hash.toString('base64url')}`;

process.stdout.write(`App Review password, for App Store Connect only:

  ${credential}

Store its verifier on wharf, from services/wharf:

  printf '%s' '${verifier}' | npx wrangler secret put REVIEW_CREDENTIAL_VERIFIER

Delete the secret to end every review session:

  npx wrangler secret delete REVIEW_CREDENTIAL_VERIFIER
`);
