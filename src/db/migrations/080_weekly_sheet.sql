-- 080: the company's weekly sheet (Dispatch panel).
--
-- The sheet itself is computed from loads, postings and the ledger on every
-- read; nothing about it is stored. What IS stored is a hand correction, in
-- its own table, so a correction never rewrites a load or a finance record,
-- and "restore" is simply deleting the row.
--
-- week_start is a Monday on the company calendar (sim_day), not the real one.
CREATE TABLE IF NOT EXISTS weekly_sheet_overrides (
  week_start    date        NOT NULL,
  dispatcher_id uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  field         text        NOT NULL,
  value         integer     NOT NULL,
  updated_by    uuid        NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (week_start, dispatcher_id, field),
  CONSTRAINT weekly_sheet_overrides_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  CONSTRAINT weekly_sheet_overrides_field CHECK (field IN ('loads', 'gross', 'miles', 'expenses')),
  CONSTRAINT weekly_sheet_overrides_value CHECK (
    value >= 0 AND value <= 10000000 AND (field <> 'loads' OR value <= 999)
  )
);

-- Append-only: who changed what, when, from what to what. old_value or
-- new_value is NULL where the sheet showed "—" (expenses nobody recorded).
-- People leaving must not erase the history, hence SET NULL.
-- numeric: a computed original can carry cents (accessorials), even though a
-- hand-entered value is whole.
CREATE TABLE IF NOT EXISTS weekly_sheet_edits (
  id            bigserial   PRIMARY KEY,
  week_start    date        NOT NULL,
  dispatcher_id uuid        NULL REFERENCES users(id) ON DELETE SET NULL,
  field         text        NOT NULL,
  action        text        NOT NULL,
  old_value     numeric(12,2) NULL,
  new_value     numeric(12,2) NULL,
  changed_by    uuid        NULL REFERENCES users(id) ON DELETE SET NULL,
  changed_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT weekly_sheet_edits_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  CONSTRAINT weekly_sheet_edits_field CHECK (field IN ('loads', 'gross', 'miles', 'expenses')),
  CONSTRAINT weekly_sheet_edits_action CHECK (action IN ('edit', 'restore'))
);

CREATE INDEX IF NOT EXISTS weekly_sheet_edits_week_idx
  ON weekly_sheet_edits (week_start, id DESC);
