CREATE TABLE "pushDevice" (token text primary key, platform text not null check (platform in ('android', 'ios')), personId text not null, sessionId text not null references "session" ("id") on delete cascade, createdAt integer not null);
CREATE INDEX "pushDevice_personId_idx" on "pushDevice" (personId);
CREATE INDEX "pushDevice_sessionId_idx" on "pushDevice" (sessionId);
