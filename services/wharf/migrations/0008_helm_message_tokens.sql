CREATE TABLE "helmMessageToken" (tokenHash text primary key, personId text not null, sessionId text not null unique references "session" ("id") on delete cascade, createdAt integer not null);
