-- 오늘만 계약연애소 개발용 시드 데이터 (비파괴·멱등)
-- 실행: docker exec -i oneul-mysql mysql -uoneul -poneul oneul < prisma/seed.sql
-- 전체 초기화가 필요하면: prisma/reset.sql을 먼저 실행
--
-- users.id 같은 PK는 하드코딩하지 않는다 — 기존 로컬 데이터와 PK가 겹치면
-- 자식 레코드가 엉뚱한 유저에게 붙는다. kakao_id(UQ)로 실제 id를 조회해 사용.

-- 기존 티켓과 방은 수정하거나 데이터를 보충하지 않는다.
-- MySQL 8.4 회귀 검사 실행은 test/seed.mysql.sh (일회용 컨테이너).
START TRANSACTION;

-- users: 성인 3명 + 고등학생 3명 (kakao_id UQ 기준 멱등)
INSERT IGNORE INTO users (kakao_id, nickname, gender, birthyear, birthday, age_range, track, adult_role, is_verified, manner_score, no_show_count)
VALUES
  ('seed-adult-m', '잠실직장인', 'M', '1995', '0101', '30~39', 'ADULT', 'WORKER', 1, 38.5, 0),
  ('seed-adult-f', '성수대학생', 'F', '2003', '0315', '20~29', 'ADULT', 'UNIV', 1, 36.5, 0),
  ('seed-hs-m', '고1남', 'M', '2010', '0707', '15~19', 'HIGH_SCHOOL', NULL, 0, 36.5, 0),
  ('seed-hs-f', '고2여', 'F', '2009', '1120', '15~19', 'HIGH_SCHOOL', NULL, 0, 37.2, 1),
  ('seed-adult-f2', '홍대직장인2', 'F', '1998', '0525', '20~29', 'ADULT', 'ETC', 0, 36.5, 0),
  ('seed-hs-m2', '고3남', 'M', '2008', '0214', '15~19', 'HIGH_SCHOOL', NULL, 0, 35.0, 2);

-- 개발 로그인에서 동일한 ID로 다른 트랙을 선택했다면 해당 시나리오는 건너뛴다.
SET @u_host   = (SELECT id FROM users WHERE kakao_id = 'seed-adult-m'  AND track = 'ADULT');
SET @u_adult  = (SELECT id FROM users WHERE kakao_id = 'seed-adult-f'  AND track = 'ADULT');
SET @u_hs_m   = (SELECT id FROM users WHERE kakao_id = 'seed-hs-m'     AND track = 'HIGH_SCHOOL');
SET @u_hs_f   = (SELECT id FROM users WHERE kakao_id = 'seed-hs-f'     AND track = 'HIGH_SCHOOL');
SET @u_adult2 = (SELECT id FROM users WHERE kakao_id = 'seed-adult-f2' AND track = 'ADULT');

-- 티켓의 방장·장소·날짜 조합은 고유키가 아니다. 새로 만든 티켓에만 하위 데이터를 추가한다.
INSERT INTO tickets (host_id, track, region, place_name, event_date, time_range, story, cost_label, skinship_rule, calling_rule, is_urgent, pre_questions, status)
SELECT @u_host, 'ADULT', 'JAMSIL', '롯데월드', '2026-12-24', '12:00~19:00',
  '크리스마스 이브 롯데월드 커플 할인 같이 써요', '인당 2만원', 'LIGHT_ARM', 'CASUAL', 0,
  JSON_ARRAY('매직아일랜드 가본 적 있어?', '회전목마 탈 수 있어?'), 'OPEN'
WHERE @u_host IS NOT NULL AND @u_adult IS NOT NULL AND @u_adult2 IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM tickets
  WHERE host_id = @u_host AND place_name = '롯데월드' AND event_date = '2026-12-24');
SET @t_lotte = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);

INSERT INTO tickets (host_id, track, region, place_name, event_date, time_range, story, cost_label, skinship_rule, calling_rule, is_urgent, pre_questions, status)
SELECT @u_adult, 'ADULT', 'SEONGSU', '포레포레', '2026-12-25', '14:00~20:00',
  '성수 카페 투어 + 디저트 n빵해요', '칼N빵', 'NONE', 'POLITE', 1,
  JSON_ARRAY('커피 좋아해?', '사진 잘 찍어?'), 'OPEN'
WHERE @u_adult IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM tickets
  WHERE host_id = @u_adult AND place_name = '포레포레' AND event_date = '2026-12-25');

INSERT INTO tickets (host_id, track, region, place_name, event_date, time_range, story, cost_label, skinship_rule, calling_rule, is_urgent, pre_questions, status)
SELECT @u_hs_m, 'HIGH_SCHOOL', 'HONGDAE', '홍대 피시방 앞', '2026-12-24', '15:00~19:00',
  '방학이라 같이 놀 사람 구해요', '무료', 'NONE', 'CASUAL', 0,
  JSON_ARRAY('고등학생 맞아?', '롤 해?'), 'OPEN'
WHERE @u_hs_m IS NOT NULL AND @u_hs_f IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM tickets
  WHERE host_id = @u_hs_m AND place_name = '홍대 피시방 앞' AND event_date = '2026-12-24');
SET @t_hongdae = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);

INSERT INTO applications (ticket_id, guest_id, answers, message, status)
SELECT @t_lotte, @u_adult, JSON_ARRAY('O', 'X'), '롯데월드 진짜 좋아해요! 인증 가능해요', 'CHATTING'
WHERE @t_lotte IS NOT NULL;
SET @a1 = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);

INSERT INTO applications (ticket_id, guest_id, answers, message, status)
SELECT @t_lotte, @u_adult2, JSON_ARRAY('O', 'O'), '같이 가요', 'PENDING'
WHERE @t_lotte IS NOT NULL;

INSERT INTO applications (ticket_id, guest_id, answers, message, status)
SELECT @t_hongdae, @u_hs_f, JSON_ARRAY('O', 'O'), '저 고2인데 괜찮아요?', 'PENDING'
WHERE @t_hongdae IS NOT NULL;

INSERT INTO chat_rooms (application_id, ticket_id, host_id, guest_id, session_state)
SELECT @a1, @t_lotte, @u_host, @u_adult, 'PRE_CHAT'
WHERE @a1 IS NOT NULL;
SET @r1 = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);

-- 기존 방에 파기된 채팅이나 처리된 신고를 다시 넣지 않는다.
INSERT INTO chat_messages (room_id, sender_id, msg_type, content)
SELECT @r1, NULL, 'SYSTEM', '예비 대화가 시작됐어요. 서로의 사전질문 답변을 확인해보세요.' WHERE @r1 IS NOT NULL
UNION ALL SELECT @r1, @u_host, 'TEXT', '안녕하세요! 회전목마는 못 타시는군요 ㅋㅋ' WHERE @r1 IS NOT NULL
UNION ALL SELECT @r1, @u_adult, 'TEXT', '멀미가 심해서요 ㅠ 대신 어트랙션은 다 타요' WHERE @r1 IS NOT NULL
UNION ALL SELECT @r1, @u_host, 'TEXT', '좋아요 그럼 확정할까요?' WHERE @r1 IS NOT NULL;

INSERT INTO reports (reporter_id, target_id, room_id, reason)
SELECT @u_adult, @u_host, @r1, '대화 중 부적절한 제안을 했어요'
WHERE @r1 IS NOT NULL;

COMMIT;
