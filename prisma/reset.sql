-- ⚠️ 전체 데이터 초기화 — 로컬 개발 DB에만 사용
-- 실행: docker exec -i oneul-mysql mysql -uoneul -poneul oneul < prisma/reset.sql
SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE reports;
TRUNCATE TABLE ledger;
TRUNCATE TABLE chat_messages;
TRUNCATE TABLE chat_rooms;
TRUNCATE TABLE applications;
TRUNCATE TABLE tickets;
TRUNCATE TABLE users;
SET FOREIGN_KEY_CHECKS = 1;
