# 데이터베이스 스키마

> **주의:** 이 문서는 `worker.ts` 코드 정적 분석으로 추론한 내용입니다. 실제 운영 데이터베이스 스키마와 대조가 아직 이루어지지 않았으므로, 실제 타입·제약과 다를 수 있습니다. 신규 환경 구축용 SQL은 `db/schema.sql`을 참고하십시오.

근거: `worker.ts`의 `db.from(...)` 호출 전수 (select/insert/update/upsert/delete, eq/order/onConflict).
운영 데이터베이스에는 접속하지 않았으므로, 실제 타입·제약과 다를 수 있습니다. 각 항목에 근거 강도를 표시합니다.

- **[확정]** 코드가 해당 컬럼·제약을 전제하지 않으면 동작하지 않음
- **[추정]** 코드 사용 방식에서 추론하였으나 실제 타입은 다를 수 있음
- **[불명]** 코드만으로 확정할 수 없음

## 공통 사항

- 모든 테이블에 `id`가 있으며, 정렬·단건 조회·upsert 기본 충돌 키로 사용됩니다. **[확정]**
  - `id`의 타입은 불명입니다. 코드가 `String(x.id)`로 비교하는 곳이 많아, bigint identity와 uuid 모두 가능합니다. **[불명]**
- `items`, `answers` 컬럼은 어댑터의 `JSONB_COLS`에 등록되어 JSON 문자열로 인코딩됩니다. 즉 `jsonb` 타입으로 추정합니다. **[추정]**
- 오류 메시지 여러 곳이 저장소에 없는 `migration.sql`, `SCHEMA_NOTES.sql` 실행을 안내합니다(worker.ts 419, 1487, 1553, 1644, 1654, 1684, 1702, 1757행). 즉 원래 스키마 정의 파일이 저장소 밖에 존재하였던 것으로 보입니다. **[확정]**

## 1. students (학생)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK (타입 불명) | 단건 조회·삭제 |
| `student_code` | text, UNIQUE | 로그인 조회 `eq(student_code)`, 저장 시 "코드 중복 여부" 오류 안내 |
| `birthdate` | text (YYYYMMDD 8자리) | 정규식 `^\d{8}$` 검증 후 문자열 비교 |

- 이름 컬럼은 조회되지 않습니다. 다만 학생 조회 시 `student.name`을 참조하는 코드가 있어, 과거에 이름 컬럼이 있었거나 방어 코드일 수 있습니다. **[불명]**
- `student_code` 형식: `M`으로 시작하는 영문·숫자 6자리. **[확정]**
- 인덱스: `student_code` 유니크 인덱스 필수. **[확정]**

## 2. scores (성적)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK | |
| `student_id` | students 참조 | 삭제 시 코드가 수동으로 성적부터 삭제함 → FK cascade가 없거나, 있어도 코드가 선삭제 |
| `subject` | text (최대 160자 검증) | 시험·영역·응시일을 담은 표시 문자열 |
| `score` | numeric (소수 첫째 자리) | `validScore` 검증, 결시 시 0 |
| `absent` | boolean | 결시 구분 |
| `answers` | jsonb, nullable | `{ variant, a: [...] }` 구조 |
| `published_at` | timestamptz, nullable | null=비공개, 미래=예약 공개, 과거=공개 |
| `academic_year` | text 또는 integer **[불명]** | `metaColumns`는 문자열(`m.year`)로 저장 |
| `school_grade` | text 또는 integer **[불명]** | `metaColumns`는 문자열(`m.grade`)로 저장 |
| `exam_type` | text | 예: "3월 전국연합학력평가" |
| `exam_date` | date 또는 text, nullable | `m.date || null`, "YYYY-MM-DD" |
| `area` | text | 예: "국어 영역" |

- 중복 방지: 같은 학생·시험·영역(응시일 7일 이내 동일 회차) 중복을 코드가 검사합니다. DB 유니크 제약은 회차 개념 때문에 단순 컬럼 조합으로 표현하기 어려우므로, 제약이 없을 가능성이 높습니다. **[추정]**
- 인덱스 필요 지점:
  - `student_id` (학생별 조회, 삭제)
  - `(academic_year, school_grade, exam_type, area)` (회차별 전체 조회, 재채점)
  - `subject` (시험 명칭 변경 시 `like` 검색 — 문자열 개편 후 제거 가능)

## 3. grade_cutoffs (등급 기준)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK | upsert `onConflict: "id"` |
| `subject` | text | 응시일 없는 표시 문자열 |
| `grade` | integer 1~8 | 검증 코드 |
| `min_score` | numeric | 소수 첫째 자리 |
| `academic_year`, `school_grade`, `exam_type`, `area` | scores와 동일 | `metaColumns` |
| `exam_date` | 항상 null | 등급 기준은 응시일 없이 등록하도록 검증 |

- 같은 시험·영역·등급 중복은 코드가 검사합니다. `(academic_year, school_grade, exam_type, area, grade)` 유니크 제약을 추가하는 것이 바람직하나, 기존 데이터 중복 여부 확인이 선행되어야 합니다. **[추정]**
- 인덱스: `(academic_year, school_grade, exam_type, area)`, `grade`.

## 4. answer_keys (정답·배점)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK | |
| `academic_year`, `school_grade`, `exam_type`, `area` | text 계열 | 조회 조건 |
| `variant` | text (빈 문자열 허용) | 선택과목 구분 |
| `items` | jsonb | `[{ ans, pts }, ...]` |
| `updated_at` | timestamptz | 저장 시 ISO 문자열 |

- **유니크 제약 [확정]:** upsert가 `onConflict: "academic_year,school_grade,exam_type,area,variant"`를 사용하므로, 이 조합의 유니크 인덱스가 존재하여야 합니다.

## 5. national_stats (전국 통계)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK (정렬용) | `order("id")` |
| `academic_year` | integer | 저장 시 `Number(m.year)` 변환 — scores와 달리 숫자 |
| `school_grade` | integer | 저장 시 `Number(m.grade)` 변환 |
| `exam_type`, `area` | text | |
| `mean` | numeric | 전국 평균 |
| `stdev` | numeric, nullable | 표준편차 |
| `participants` | integer, nullable | 응시자 수 |
| `updated_at` | timestamptz | |

- upsert에 `onConflict` 지정이 없어 어댑터 기본값인 `id`가 충돌 키가 됩니다. 그런데 저장 payload에 `id`가 없으므로, 실제로는 매번 insert가 될 수 있습니다. 조회 시 맵으로 덮어쓰므로 동작은 하지만, 같은 시험의 행이 누적될 수 있는 구조입니다. 개편 시 `(academic_year, school_grade, exam_type, area)` 유니크 제약과 명시적 `onConflict` 지정을 권고합니다. **[추정 — 실행 단계에서 실제 동작 확인 필요]**
- 타입 불일치 주의: `academic_year`가 scores에서는 문자열, national_stats에서는 숫자로 저장됩니다. 실제 컬럼 타입이 어느 쪽이든 한쪽은 암묵 변환에 의존합니다. 개편 시 integer로 통일하는 것을 권고합니다.

## 6. admin_audit_log (작업 기록)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `id` | PK | |
| `created_at` | timestamptz, 기본값 존재 추정 | 기록 시 생략 가능, 실패 시 `created_at`을 빼고 재시도하는 코드 존재 |
| `admin_code` | text | 관리자 코드, 또는 시스템 기록의 버전 키(`2026-11-02-6#1` 등), 이슈 ID 등 다용도 |
| `admin_name` | text | 표시 이름, 시스템 기록은 "시스템" |
| `action` | text | `admin_login`, `save_score`, `system_update`, `pending_issue` 등 |
| `summary` | text | 500자로 잘라 저장 |

- 이 테이블은 작업 기록 전용이 아닙니다. `pending_issue`(점검 항목), `issue_kept`, `file_checked`, `suspect_ok`, `cutoff_extra`(등급 기준 부가 정보 JSON) 등 상태 저장 용도로도 겸용되고 있습니다. 개편 시 상태성 데이터를 별도 테이블로 분리하는 것을 권고하되, 우선순위는 낮습니다.
- 인덱스 필요 지점: `(action, admin_code)` (시스템 기록 중복 확인, 상태 조회), `created_at` (기간 조회), `(action, created_at)`.

## 7. admin_login_attempts (로그인 시도 제한)

| 컬럼 | 타입 추정 | 근거 |
|---|---|---|
| `ip_hash` | text, UNIQUE/PK | upsert `onConflict: "ip_hash"` **[확정]** |
| `failed_count` | integer | |
| `window_start` | timestamptz | 15분 창 |
| `blocked_until` | timestamptz, nullable | 차단 해제 시각 |

- `id` 컬럼 사용이 확인되지 않습니다. `ip_hash`가 PK일 수 있습니다. **[불명]**

## 코드만으로 확정할 수 없는 항목

1. 각 테이블 `id`의 타입과 생성 방식 (identity / serial / uuid)
2. `academic_year`, `school_grade`, `exam_date`의 실제 타입 (테이블마다 저장 방식이 다름)
3. 외래 키 존재 여부와 삭제 규칙
4. `created_at`, `updated_at` 기본값과 자동 갱신 여부
5. 기존 행 중 구조화 컬럼(`academic_year` 등)이 비어 있는 행의 존재 여부 — 문자열 개편의 전제 조건
6. `national_stats` 중복 행 누적 여부
7. 인덱스 실제 존재 여부
8. RLS·권한 설정 (Neon 직접 접속 구조에서는 코드에 드러나지 않음)

위 항목은 스키마 덤프(`pg_dump --schema-only`) 대조 또는 읽기 전용 조회로 확정하여야 합니다. 비밀값을 채팅으로 전달하는 방식은 사용하지 않습니다.
