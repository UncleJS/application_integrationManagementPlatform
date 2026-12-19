-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Copyright (C) 2026 UncleJS
--
-- Login attempts, for the login rate limit (src/api/routes/auth.ts). A row is
-- written before the password is checked and marked succeeded afterwards.
-- Rate-limit bookkeeping, not configuration data: rows older than a day are
-- deleted by the app.
CREATE TABLE login_attempt (
  id               bigserial   PRIMARY KEY,
  email_norm       text        NOT NULL,
  ip               text        NOT NULL,
  attempted_at_UTC timestamptz NOT NULL DEFAULT now(),
  succeeded        boolean     NOT NULL DEFAULT false
);

CREATE INDEX ix_login_attempt_email ON login_attempt (email_norm, attempted_at_UTC);
CREATE INDEX ix_login_attempt_ip ON login_attempt (ip, attempted_at_UTC);
CREATE INDEX ix_login_attempt_time ON login_attempt (attempted_at_UTC);
