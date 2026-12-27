-- Who took a plate photo and on which gate phone, so a photo is linked only to a gate event recorded by the same guard
-- or phone. Set once when the photo is stored: the web role has no UPDATE on these columns (20270101400000).
ALTER TABLE plate_read
  ADD COLUMN user_id   uuid REFERENCES "user" (id) ON DELETE SET NULL,
  ADD COLUMN device_id uuid REFERENCES guard_device (id) ON DELETE SET NULL;
-- Deleting a user or a phone empties these columns; without an index each one would scan every photo read.
CREATE INDEX plate_read_user_idx ON plate_read (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX plate_read_device_idx ON plate_read (device_id) WHERE device_id IS NOT NULL;
