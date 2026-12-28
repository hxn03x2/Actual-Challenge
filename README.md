# Actual-Challenge

「청운학사 실전 챌린지」 모의고사 성적 조회·관리 시스템입니다. 학생은 개인식별코드와 생년월일로 공개된 성적을 조회하고, 관리자는 같은 화면에서 학생·성적·등급 기준·정답·시험 자료를 관리합니다.

## 구성

- **화면:** `index.html` 골격과 `assets/css/`, `assets/js/` 파일로 구성됩니다. GitHub Pages로 배포되며, 학생 조회 화면과 관리자 화면이 함께 들어 있습니다.
- **서버:** `worker.ts` Cloudflare Worker와 `src/` 모듈. 모든 요청을 `action` 단위로 처리합니다. 데이터 접근은 `src/db.ts`에서 Neon SQL과 R2 바인딩을 직접 사용합니다.
- **데이터베이스:** Neon Serverless Postgres. 학생, 성적, 등급 기준, 정답, 전국 통계, 작업 기록, 로그인 시도 기록을 저장합니다. 스키마는 [docs/database-schema.md](docs/database-schema.md)와 [db/schema.sql](db/schema.sql)을 참고하십시오. 두 문서 모두 코드 정적 분석 기반이며, 실제 운영 스키마와 대조가 아직 이루어지지 않았습니다.
- **파일 저장소:** Cloudflare R2 버킷 `hxn03x2`. 문제지·정답지·듣기평가 음원을 저장하고, 서명된 주소로만 내려받습니다.

## 로컬 실행과 검증

```bash
npm ci --ignore-scripts   # 의존성 설치
npm run verify            # 타입 검사 + 화면 문법 검사 + Worker 번들 확인(dry-run)
npm run dev               # Worker 로컬 실행 (wrangler dev)
```

- `npm run typecheck`: `worker.ts`와 `src/` 모듈 타입 검사
- `npm run check:frontend`: `assets/js/` 스크립트 문법 검사와 스타일시트 존재 확인 (실행하지 않음)
- `npm run check:bundle`: 실제 배포 없이 Worker 번들 생성 확인

## 배포

- `main`에 병합하면 GitHub Actions가 검증을 먼저 수행하고, 검증이 실패하면 배포가 중단됩니다.
- Pull Request에서는 검증만 수행하고 배포하지 않습니다.
- Worker 관련 파일이 바뀐 경우에만 Worker를 배포합니다. 화면(`index.html`)은 GitHub Pages로 배포됩니다.

## 데이터베이스 마이그레이션

- 시험 정보의 정본은 구조화 컬럼(`academic_year`, `school_grade`, `exam_type`, `exam_date`, `area`)이며, 화면 표시 문자열은 이 컬럼들에서 생성합니다. 저장 API도 표시 문자열이 아니라 구조화 필드를 받습니다.
- 기존 환경의 표시 문자열(`subject`) 컬럼 삭제는 `db/migrations/2026-12-28-drop-subject.sql`을 따릅니다. 순서는 코드 배포 → 구조화 컬럼 누락 0건 확인 → 백업(브랜치 또는 덤프) → SQL 실행입니다.
- 구조화 컬럼이 비어 있는 행은 관리자 점검 항목에 "시험 정보 수동 확인 필요"로 표시됩니다. 표시 문자열을 해석하는 보정 기능은 없으므로, 컬럼 삭제 전에 백업 자료를 근거로 수동으로 채워야 합니다.
- 새 코드는 `subject` 컬럼이 있어도 없어도 동작합니다. 옛 코드는 컬럼 삭제 후 동작하지 않으므로, 삭제 뒤에는 옛 코드로 되돌리지 마십시오. 되돌리는 방법은 마이그레이션 파일에 적혀 있습니다.

## 환경변수와 비밀값

값은 저장소에 적지 않습니다. GitHub Secrets와 Cloudflare 비밀값(`wrangler secret put`)으로 등록합니다.

| 이름 | 용도 |
|---|---|
| `DATABASE_URL` | Neon Postgres 접속 주소 |
| `ADMIN_SESSION_SECRET` | 관리자 세션 토큰 서명 키 |
| `ADMIN_ACCOUNTS_JSON` | 관리자 계정 목록 (코드, 생년월일, 이름) |
| `R2_ACCOUNT_ID` | Cloudflare 계정 ID |
| `R2_ACCESS_KEY_ID` | R2 접근 키 ID |
| `R2_SECRET_ACCESS_KEY` | R2 비밀 접근 키 |
| `R2_BUCKET_NAME` | R2 버킷 이름 (`wrangler.toml` 변수, 비밀값 아님) |

## 작업 기록 원칙

- 모든 작업 내용은 사이트 내 작업 기록에 세세한 것까지 반영합니다. 항목이 많아도 상관없습니다.
- `src/releases.ts`의 `RELEASES`와 `assets/js/changelog.js`의 `CHANGELOG`에 같은 문장으로 새 버전을 추가합니다. 어느 쪽이 배포되든 같은 기록이 남습니다.
- 한 항목에는 한 가지 변경만 적고, 항목당 500자를 넘기지 않습니다. 세세한 내용은 항목 수를 늘려 반영합니다.
- 한 번 배포한 버전에는 항목을 추가하지 않습니다. 추가 변경은 새 버전으로 만듭니다. 기존 항목 문장은 바꾸지 않습니다.
- 동작이 바뀌지 않는 내부 개편과 되돌린 작업도 빠짐없이 기록합니다.

## 디자인 원칙

- 공식 문서에 가까운 형식을 유지합니다. 안내 문구는 습니다체를 사용합니다.
- 색상은 검정·흰색·중성 회색을 중심으로 하고, 강조색은 그래프의 슬레이트 블루 정도로 절제합니다. 누런 베이지·노란 계열은 사용하지 않습니다.
- 모서리는 각지게 표현합니다. 성적표 안에서는 둥근 모서리를 사용하지 않습니다. 로딩 점처럼 기능상 원형인 표시만 예외입니다.
- 빈 공간을 많이 두지 않고 정보 밀도를 높입니다. 위계는 색보다 선과 굵기로 표현합니다.
- 그라데이션, 장식 그림자, 파스텔 배지 등 AI스럽게 보이는 요소는 사용하지 않습니다.
- 숫자는 고정폭 숫자 정렬(tabular-nums)로 자릿수가 흔들리지 않게 합니다.
