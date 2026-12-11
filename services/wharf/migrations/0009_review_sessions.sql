CREATE TABLE "reviewSession" (sessionId text primary key references "session" ("id") on delete cascade, verifierHash text not null, createdAt integer not null);
