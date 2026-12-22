ALTER TABLE `chat_rooms`
    ADD COLUMN `host_checked_at` DATETIME(3) NULL,
    ADD COLUMN `guest_checked_at` DATETIME(3) NULL,
    ADD COLUMN `due_at` DATETIME(3) NULL,
    ADD INDEX `chat_rooms_due_at_idx` (`due_at`);

-- Keep existing contract times. Fall back to 20:00 / 22:00 KST in UTC.
UPDATE chat_rooms AS r
JOIN tickets AS t ON t.id = r.ticket_id
SET r.expires_at = TIMESTAMP(t.event_date, IF(t.track = 'HIGH_SCHOOL','11:00:00','13:00:00'))
WHERE r.session_state IN ('MATCHED','ACTIVE_DATE','ENDING_PROMPT','CLOSED')
  AND r.expires_at IS NULL;

-- Rebuild only future work. Never reapply a past score change or infer who checked in.
UPDATE chat_rooms AS r
JOIN tickets AS t ON t.id = r.ticket_id
SET r.due_at = CASE
    WHEN r.session_state = 'MATCHED' AND TRIM(SUBSTRING_INDEX(t.time_range,'~',1))
        REGEXP '^([01]?[0-9]|2[0-3]):[0-5][0-9]$'
      THEN TIMESTAMP(t.event_date, CONCAT(TRIM(SUBSTRING_INDEX(t.time_range,'~',1)), ':00'))
             - INTERVAL 9 HOUR + INTERVAL 20 MINUTE
    WHEN r.session_state = 'ACTIVE_DATE' THEN r.expires_at
    WHEN r.session_state = 'ENDING_PROMPT' THEN r.expires_at + INTERVAL 30 MINUTE
    WHEN r.session_state = 'CLOSED' THEN r.expires_at + INTERVAL 7 DAY
    ELSE NULL
END
WHERE r.session_state IN ('MATCHED','ACTIVE_DATE','ENDING_PROMPT','CLOSED');
