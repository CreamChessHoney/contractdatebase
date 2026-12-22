-- Keep the original backfill migration valid for installations that already
-- ran it. Invalid legacy ranges need a schedule correction before any penalty.
UPDATE chat_rooms
SET due_at = NULL
WHERE session_state = 'MATCHED' AND due_at >= expires_at;
