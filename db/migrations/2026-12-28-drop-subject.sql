-- Actual-Challenge 표시 문자열(subject) 컬럼 제거 마이그레이션
-- 대상 테이블: scores, grade_cutoffs (코드와 docs/database-schema.md로 확인한 두 테이블)
--
-- 실행 순서 (반드시 이 순서를 지키십시오):
--   1. 구조화 컬럼만 읽고 쓰는 새 코드(2026-12-28-9)를 먼저 배포합니다.
--      새 코드는 subject 컬럼이 남아 있어도 동작합니다.
--   2. 아래 실행 전 확인 쿼리로 구조화 컬럼 누락 행이 두 테이블 모두 0건인지 확인합니다.
--      누락 행이 있으면 삭제하지 마십시오. 표시 문자열을 해석해 구조화 컬럼을 채우는
--      보정 기능은 새 코드에서 제거되었으므로, 컬럼 삭제 전에 백업 자료를 근거로
--      해당 행을 수동으로 채워야 합니다. 관리자 화면 점검 항목의
--      "시험 정보 수동 확인 필요" 행에서도 누락 건수를 확인할 수 있습니다.
--   3. 백업을 확보합니다. Neon 콘솔에서 현재 브랜치를 복제한 백업 브랜치를 만들거나,
--      접속 정보를 안전한 경로로 전달하여 덤프를 받습니다. 예:
--        pg_dump "$DATABASE_URL" --format=custom --file=actual-challenge-backup.dump
--      접속 문자열을 저장소나 채팅에 적지 마십시오. 백업이 만들어졌는지 확인한 뒤에만
--      다음 단계로 진행하고, 삭제 후 정상 동작을 확인할 때까지 백업을 보관하십시오.
--   4. 이 파일의 삭제문을 실행합니다. 누락 행이 있으면 삭제 전에 오류로 중단됩니다.
--   5. 아래 삭제 후 확인 쿼리로 컬럼이 사라졌는지 확인합니다.
--
-- 호환성:
--   - 새 코드는 subject 컬럼이 있어도, 없어도 동작합니다.
--   - 옛 코드는 컬럼 삭제 후 동작하지 않습니다. 컬럼을 삭제한 뒤에는 옛 코드로
--     되돌리지 마십시오. 되돌리려면 아래 "되돌리는 방법"으로 컬럼을 먼저 재생성하십시오.

-- ---------------------------------------------------------------------------
-- 1. 실행 전 확인: subject 컬럼이 있는 테이블
-- ---------------------------------------------------------------------------
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public'
  and column_name = 'subject'
  and table_name in ('scores', 'grade_cutoffs')
order by table_name;

-- ---------------------------------------------------------------------------
-- 2. 실행 전 확인: 구조화 컬럼 누락 행 수 (두 값 모두 0이어야 합니다)
--    성적(scores)은 응시일(exam_date)까지, 등급 기준(grade_cutoffs)은 응시일을
--    제외한 네 컬럼이 채워져 있어야 합니다. 등급 기준은 응시일 없이 등록하는 것이
--    정상입니다.
-- ---------------------------------------------------------------------------
select
  (select count(*) from scores
    where nullif(btrim(academic_year::text), '') is null
       or nullif(btrim(school_grade::text), '') is null
       or nullif(btrim(exam_type), '') is null
       or exam_date is null
       or nullif(btrim(area), '') is null) as scores_missing,
  (select count(*) from grade_cutoffs
    where nullif(btrim(academic_year::text), '') is null
       or nullif(btrim(school_grade::text), '') is null
       or nullif(btrim(exam_type), '') is null
       or nullif(btrim(area), '') is null) as grade_cutoffs_missing;

-- 누락 행이 있으면 아래 쿼리로 대상 행을 확인하여 수동으로 채운 뒤 다시 확인하십시오.
-- select id, academic_year, school_grade, exam_type, exam_date, area, subject
-- from scores
-- where nullif(btrim(academic_year::text), '') is null
--    or nullif(btrim(school_grade::text), '') is null
--    or nullif(btrim(exam_type), '') is null
--    or exam_date is null
--    or nullif(btrim(area), '') is null
-- order by id;
--
-- select id, academic_year, school_grade, exam_type, exam_date, area, subject
-- from grade_cutoffs
-- where nullif(btrim(academic_year::text), '') is null
--    or nullif(btrim(school_grade::text), '') is null
--    or nullif(btrim(exam_type), '') is null
--    or nullif(btrim(area), '') is null
-- order by id;

-- ---------------------------------------------------------------------------
-- 3. 삭제 (누락 행이 남아 있으면 오류로 중단되며, 아무것도 삭제되지 않습니다)
--    subject 컬럼에만 걸린 인덱스는 컬럼과 함께 삭제됩니다. 뷰 등 의존 객체가
--    있으면 오류가 나므로, 그 경우 의존 객체를 먼저 확인하십시오. (cascade 사용 안 함)
-- ---------------------------------------------------------------------------
begin;

do $$
declare
  missing_scores bigint;
  missing_cutoffs bigint;
begin
  select count(*) into missing_scores
  from scores
  where nullif(btrim(academic_year::text), '') is null
     or nullif(btrim(school_grade::text), '') is null
     or nullif(btrim(exam_type), '') is null
     or exam_date is null
     or nullif(btrim(area), '') is null;

  select count(*) into missing_cutoffs
  from grade_cutoffs
  where nullif(btrim(academic_year::text), '') is null
     or nullif(btrim(school_grade::text), '') is null
     or nullif(btrim(exam_type), '') is null
     or nullif(btrim(area), '') is null;

  if missing_scores > 0 or missing_cutoffs > 0 then
    raise exception '구조화 컬럼 누락 행이 남아 있어 subject 컬럼을 삭제하지 않았습니다. scores %, grade_cutoffs %건입니다. 백업 자료를 근거로 수동 보정을 마친 뒤 다시 실행하십시오.',
      missing_scores, missing_cutoffs;
  end if;
end $$;

alter table scores drop column if exists subject;
alter table grade_cutoffs drop column if exists subject;

commit;

-- ---------------------------------------------------------------------------
-- 4. 삭제 후 확인: 아래 쿼리 결과가 0행이어야 합니다.
-- ---------------------------------------------------------------------------
select table_name, column_name
from information_schema.columns
where table_schema = 'public'
  and column_name = 'subject'
  and table_name in ('scores', 'grade_cutoffs');

-- 행 수가 삭제 전과 같은지, 구조화 컬럼 누락이 여전히 0건인지 확인합니다.
select
  (select count(*) from scores) as scores_rows,
  (select count(*) from grade_cutoffs) as grade_cutoffs_rows;

-- ---------------------------------------------------------------------------
-- 5. 되돌리는 방법 (컬럼 재생성 + 구조화 컬럼에서 백필)
--    아래 문장은 주석 상태입니다. 되돌릴 때에만 주석을 풀어 실행하십시오.
--    표시 문자열은 구조화 컬럼에서 기존 형식 그대로 다시 만들 수 있습니다.
--    다만 구조화 컬럼이 비어 있던 행은 이 방법으로 복원할 수 없으므로,
--    그 행은 삭제 전 백업(브랜치 또는 덤프)에서 subject 값을 가져와야 합니다.
--    원래 컬럼의 null 허용 여부와 인덱스는 백업 스키마를 확인하여 맞추십시오.
--
-- alter table scores add column if not exists subject text;
-- alter table grade_cutoffs add column if not exists subject text;
--
-- update scores
-- set subject =
--   academic_year::text || '학년도 '
--   || case when nullif(btrim(school_grade::text), '') is null then ''
--           else '고등학교 ' || school_grade::text || '학년 ' end
--   || exam_type
--   || case when exam_date is null then ''
--           else ' (응시일 ' || exam_date::text || ')' end
--   || ' / ' || area
-- where subject is null
--   and academic_year is not null and exam_type is not null and area is not null;
--
-- update grade_cutoffs
-- set subject =
--   academic_year::text || '학년도 '
--   || case when nullif(btrim(school_grade::text), '') is null then ''
--           else '고등학교 ' || school_grade::text || '학년 ' end
--   || exam_type
--   || ' / ' || area
-- where subject is null
--   and academic_year is not null and exam_type is not null and area is not null;
--
-- 백필 후 subject가 비어 있는 행이 없는지 확인하고, 필요하면 원래 제약과
-- 인덱스를 복원한 뒤에야 옛 코드를 배포하십시오.
