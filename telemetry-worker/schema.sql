-- One row per accepted event. No IP address, no headers: the Worker never reads them.
CREATE TABLE IF NOT EXISTS events (
  received_at INTEGER NOT NULL,   -- server time, ms since epoch
  day         TEXT    NOT NULL,   -- server day, YYYY-MM-DD (UTC)
  event       TEXT    NOT NULL,   -- start | crash | exit | call_failed | slow_call
  install_id  TEXT    NOT NULL,   -- random UUID made on the user's machine
  version     TEXT    NOT NULL,
  os          TEXT    NOT NULL,
  tool        TEXT,
  action      TEXT,
  code        TEXT,
  data        TEXT    NOT NULL    -- the event's other validated fields, as JSON
);
CREATE INDEX IF NOT EXISTS events_day ON events (day);
CREATE INDEX IF NOT EXISTS events_event_code ON events (event, code);

-- One row per report the person chose to send (clawdcursor realtime, pill menu > Send report). Same rules: no IP address, no headers.
CREATE TABLE IF NOT EXISTS reports (
  received_at INTEGER NOT NULL,   -- server time, ms since epoch
  day         TEXT    NOT NULL,   -- server day, YYYY-MM-DD (UTC)
  report_id   TEXT    NOT NULL,   -- random, returned to the sender
  install_id  TEXT,               -- the sender's telemetry id, or null
  version     TEXT    NOT NULL,
  os          TEXT    NOT NULL,
  agent       TEXT    NOT NULL,
  payload     TEXT    NOT NULL    -- the validated report, as JSON
);
CREATE INDEX IF NOT EXISTS reports_day ON reports (day);
CREATE INDEX IF NOT EXISTS reports_install_day ON reports (install_id, day);
