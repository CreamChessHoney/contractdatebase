# 신고 운영 API

서버 환경의 `ADMIN_TOKEN`에 JWT 서명 키와 다른 운영자 전용 난수를 설정한다. 값이 없으면 두 API를 모두 차단한다. 서버와 운영 도구에서만 이 값을 관리한다.

| 요청 | 동작 |
| --- | --- |
| `GET /api/admin/reports` | 두 트랙의 미처리 신고를 ID 오름차순으로 반환 |
| `PATCH /api/admin/reports/:id` | 본문 없이 최초 처리 시각을 기록하고 `id`, `handledAt` 반환 |

두 요청 모두 `Authorization: Bearer <ADMIN_TOKEN>` 헤더를 사용한다. 사용자 JWT는 운영 권한이 없다. 처리 요청은 반복해도 같은 처리 시각을 반환한다. ID는 문자열, 일시는 UTC ISO 8601 형식이다.

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/admin/reports
curl -X PATCH -H "Authorization: Bearer $ADMIN_TOKEN" http://localhost:3000/api/admin/reports/1
```

전용 MySQL 데이터베이스(이름이 `oneul_test_`로 시작)에 `DATABASE_URL`을 연결하고 JWT_SECRET을 설정한다. `npx prisma generate`, `npx prisma migrate deploy`, `npm run test:e2e -- --runInBand admin-reports` 순으로 실행한다. 테스트에서 임시 운영 토큰을 만들고 생성한 신고와 연관 데이터를 정리한다.
