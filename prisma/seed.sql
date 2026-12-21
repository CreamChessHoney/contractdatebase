-- 오늘만 계약연애소 개발용 시드 데이터
-- 실행: docker exec -i oneul-mysql mysql -uoneul -poneul oneul < prisma/seed.sql

SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE reports;
TRUNCATE TABLE ledger;
TRUNCATE TABLE chat_messages;
TRUNCATE TABLE chat_rooms;
TRUNCATE TABLE applications;
TRUNCATE TABLE tickets;
TRUNCATE TABLE users;
SET FOREIGN_KEY_CHECKS = 1;

-- users: 성인 2명 + 고등학생 2명
INSERT INTO users (id, kakao_id, nickname, gender, birthyear, birthday, age_range, track, adult_role, is_verified, manner_score, no_show_count)
VALUES
  (1, 'seed-adult-m', '잠실직장인', 'M', '1995', '0101', '30~39', 'ADULT', 'WORKER', 1, 38.5, 0),
  (2, 'seed-adult-f', '성수대학생', 'F', '2003', '0315', '20~29', 'ADULT', 'UNIV', 1, 36.5, 0),
  (3, 'seed-hs-m', '고1남', 'M', '2010', '0707', '15~19', 'HIGH_SCHOOL', NULL, 0, 36.5, 0),
  (4, 'seed-hs-f', '고2여', 'F', '2009', '1120', '15~19', 'HIGH_SCHOOL', NULL, 0, 37.2, 1),
  (5, 'seed-adult-f2', '홍대직장인2', 'F', '1998', '0525', '20~29', 'ADULT', 'ETC', 0, 36.5, 0),
  (6, 'seed-hs-m2', '고3남', 'M', '2008', '0214', '15~19', 'HIGH_SCHOOL', NULL, 0, 35.0, 2);

-- tickets
INSERT INTO tickets (id, host_id, track, region, place_name, event_date, time_range, story, cost_label, skinship_rule, calling_rule, is_urgent, pre_questions, status)
VALUES
  (1, 1, 'ADULT', 'JAMSIL', '롯데월드', '2026-12-24', '12:00~19:00',
   '크리스마스 이브 롯데월드 커플 할인 같이 써요', '인당 2만원', 'LIGHT_ARM', 'CASUAL', 0,
   JSON_ARRAY('매직아일랜드 가본 적 있어?', '회전목마 탈 수 있어?'), 'OPEN'),
  (2, 2, 'ADULT', 'SEONGSU', '포레포레', '2026-12-25', '14:00~20:00',
   '성수 카페 투어 + 디저트 n빵해요', '칼N빵', 'NONE', 'POLITE', 1,
   JSON_ARRAY('커피 좋아해?', '사진 잘 찍어?'), 'OPEN'),
  (3, 3, 'HIGH_SCHOOL', 'HONGDAE', '홍대 피시방 앞', '2026-12-24', '15:00~19:00',
   '방학이라 같이 놀 사람 구해요', '무료', 'NONE', 'CASUAL', 0,
   JSON_ARRAY('몇 학년이야?', '롤 해?'), 'OPEN');

-- applications: 티켓1에 CHATTING 1건 + PENDING 1건, 티켓3에 PENDING 1건
INSERT INTO applications (id, ticket_id, guest_id, answers, message, status)
VALUES
  (1, 1, 2, JSON_ARRAY('O', 'X'), '롯데월드 진짜 좋아해요! 인증 가능해요', 'CHATTING'),
  (2, 1, 5, JSON_ARRAY('O', 'O'), '같이 가요', 'PENDING'),
  (3, 3, 4, JSON_ARRAY('O', 'O'), '저 고2인데 괜찮아요?', 'PENDING');

-- chat_rooms: CHATTING 지원건(1)에 세션 1개
INSERT INTO chat_rooms (id, application_id, ticket_id, host_id, guest_id, session_state)
VALUES
  (1, 1, 1, 1, 2, 'PRE_CHAT');

-- chat_messages
INSERT INTO chat_messages (room_id, sender_id, msg_type, content)
VALUES
  (1, NULL, 'SYSTEM', '예비 대화가 시작됐어요. 서로의 사전질문 답변을 확인해보세요.'),
  (1, 1, 'TEXT', '안녕하세요! 회전목마는 못 타시는군요 ㅋㅋ'),
  (1, 2, 'TEXT', '멀미가 심해서요 ㅠ 대신 어트랙션은 다 타요'),
  (1, 1, 'TEXT', '좋아요 그럼 확정할까요?');

-- reports: 세션1에서 게스트가 방장 신고 (예시)
INSERT INTO reports (reporter_id, target_id, room_id, reason)
VALUES
  (2, 1, 1, '대화 중 부적절한 제안을 했어요');
