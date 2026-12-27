-- Actual-Challenge 스키마 (2026-12-28, 코드 정적 분석 기반 초안)
-- 실제 운영 스키마와 대조가 아직 이루어지지 않았습니다. 자세한 내용은 docs/database-schema.md를 참고하십시오.
--
-- 주의:
-- 1. 이 파일은 신규 환경을 재현하기 위한 초안입니다.
-- 2. 운영 데이터베이스에 그대로 실행하지 마십시오.
--    실제 스키마와 대조한 뒤, 차이만 마이그레이션으로 분리하여야 합니다.
-- 3. 타입 중 [불명] 표시 항목은 실제 스키마 확인 후 확정하여야 합니다.

create table if not exists students (
  id           bigint generated always as identity primary key,  -- [불명] uuid일 수 있음
  student_code text not null unique,
  birthdate    text not null check (birthdate ~ '^[0-9]{8}$')
);

create table if not exists scores (
  id            bigint generated always as identity primary key, -- [불명]
  student_id    bigint not null references students(id),
  subject       text not null,              -- 표시 문자열 (개편 후 제거 대상)
  score         numeric(5,1) not null default 0,
  absent        boolean not null default false,
  answers       jsonb,                      -- { variant, a: [...] }
  published_at  timestamptz,                -- null=비공개, 미래=예약, 과거=공개
  academic_year integer,                    -- 현행 코드는 문자열로 저장 [불명]
  school_grade  integer,                    -- 현행 코드는 문자열로 저장 [불명]
  exam_type     text,
  exam_date     date,
  area          text
);
create index if not exists scores_student_idx on scores (student_id);
create index if not exists scores_exam_idx
  on scores (academic_year, school_grade, exam_type, area);

create table if not exists grade_cutoffs (
  id            bigint generated always as identity primary key, -- [불명]
  subject       text not null,              -- 표시 문자열 (개편 후 제거 대상)
  grade         integer not null check (grade between 1 and 8),
  min_score     numeric(5,1) not null,
  academic_year integer,
  school_grade  integer,
  exam_type     text,
  exam_date     date,                       -- 항상 null (검증 코드)
  area          text
);
create index if not exists grade_cutoffs_exam_idx
  on grade_cutoffs (academic_year, school_grade, exam_type, area);
-- 기존 데이터 중복 확인 후에만 추가:
-- create unique index grade_cutoffs_unique_idx
--   on grade_cutoffs (academic_year, school_grade, exam_type, area, grade);

create table if not exists answer_keys (
  id            bigint generated always as identity primary key, -- [불명]
  academic_year integer not null,           -- 현행 코드는 문자열로 저장 [불명]
  school_grade  integer not null,
  exam_type     text not null,
  area          text not null,
  variant       text not null default '',
  items         jsonb not null,             -- [{ ans, pts }, ...]
  updated_at    timestamptz,
  unique (academic_year, school_grade, exam_type, area, variant)  -- onConflict 근거 [확정]
);

create table if not exists national_stats (
  id            bigint generated always as identity primary key, -- [불명]
  academic_year integer not null,           -- 코드는 Number()로 저장
  school_grade  integer not null,
  exam_type     text not null,
  area          text not null,
  mean          numeric,
  stdev         numeric,
  participants  integer,
  updated_at    timestamptz
  -- 개편 권고: unique (academic_year, school_grade, exam_type, area)
  -- 단, 중복 행 누적 여부 확인이 선행되어야 합니다.
);

create table if not exists admin_audit_log (
  id         bigint generated always as identity primary key,    -- [불명]
  created_at timestamptz not null default now(),
  admin_code text not null,   -- 관리자 코드 / 시스템 버전 키 / 이슈 ID 등 다용도
  admin_name text,
  action     text not null,
  summary    text             -- 코드가 500자로 잘라 저장
);
create index if not exists admin_audit_log_action_code_idx
  on admin_audit_log (action, admin_code);
create index if not exists admin_audit_log_created_idx
  on admin_audit_log (created_at desc);

create table if not exists admin_login_attempts (
  ip_hash       text primary key,           -- onConflict 근거 [확정]
  failed_count  integer not null default 0,
  window_start  timestamptz,
  blocked_until timestamptz
);
