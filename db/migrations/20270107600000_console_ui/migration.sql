-- The worker looks every few seconds for failed and cancelled messages that still hold their text (clearClosedMessages
-- in packages/db/src/notify.ts). There are normally none, and this keeps that look cheap however long the table grows.
CREATE INDEX notification_unsent_text_idx ON notification (access_request_id)
  WHERE status IN ('FAILED', 'CANCELLED') AND body_rendered IS NOT NULL;
