CREATE TABLE "appSignIn" (id text primary key, state text not null, challenge text not null, bindingHash text not null, destination text not null, status text not null, userId text, codeHash text unique, expiresAt integer not null, createdAt integer not null);
CREATE INDEX "appSignIn_expiresAt_idx" on "appSignIn" (expiresAt);
