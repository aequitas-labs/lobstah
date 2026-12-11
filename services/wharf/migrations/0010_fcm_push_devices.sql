CREATE TABLE "pushDeviceFcm" (token text primary key, provider text not null check (provider = 'fcm'), platform text not null check (platform in ('android', 'ios')), personId text not null, sessionId text not null references "session" ("id") on delete cascade, createdAt integer not null);
INSERT INTO "pushDeviceFcm" (token, provider, platform, personId, sessionId, createdAt) SELECT token, 'fcm', platform, personId, sessionId, createdAt FROM "pushDevice" WHERE platform = 'android';
DROP TABLE "pushDevice";
ALTER TABLE "pushDeviceFcm" RENAME TO "pushDevice";
CREATE INDEX "pushDevice_personId_idx" ON "pushDevice" (personId);
CREATE INDEX "pushDevice_sessionId_idx" ON "pushDevice" (sessionId);
