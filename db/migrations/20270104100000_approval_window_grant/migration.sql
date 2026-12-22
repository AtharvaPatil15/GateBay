-- The web role updates only named columns of building. The approval window (added in Stage 3) was never in the list,
-- so a manager could not change it from the settings page (known issue 30).
GRANT UPDATE (approval_window_minutes) ON building TO app_rw;
