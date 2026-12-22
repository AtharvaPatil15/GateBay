-- Stage 4: plate photos are written once and then only annotated. The web role can add a plate read and set the
-- text it read, the confidence and the confirmed text; it cannot delete a read or touch its image key or delete date
-- (only the retention job, running as the worker, clears image_key).
REVOKE UPDATE, DELETE ON plate_read FROM app_rw;
GRANT UPDATE (text_read, confidence, text_confirmed, gate_event_id, updated_at) ON plate_read TO app_rw;
