-- 규모 대응 색인 추가 (2026-12-28)
-- 학생 수가 늘어날 때 자주 찾는 조건의 조회 속도를 유지하기 위한 색인입니다.
-- 실행 안내:
-- 1. 코드 배포와 무관하게 먼저 실행하여도 됩니다. 색인은 자료를 바꾸지 않습니다.
-- 2. Neon SQL 편집기에서 이 파일 전체를 한 번 실행하십시오.
-- 3. 이미 있는 색인은 건너뛰므로 다시 실행하여도 안전합니다.
-- 4. 실제 운영 스키마와 컬럼 이름이 다르면 오류가 난 문장만 확인하여
--    docs/database-schema.md와 대조한 뒤 조정하십시오.

create index if not exists students_student_code_idx
  on students (student_code);
create index if not exists scores_student_exam_idx
  on scores (student_id, academic_year, school_grade, exam_type, area);
create index if not exists scores_exam_sitting_idx
  on scores (academic_year, school_grade, exam_type, area, exam_date);
create index if not exists scores_published_idx
  on scores (published_at);
create index if not exists grade_cutoffs_exam_grade_idx
  on grade_cutoffs (academic_year, school_grade, exam_type, area, grade);
create index if not exists answer_keys_exam_idx
  on answer_keys (academic_year, school_grade, exam_type, area, variant);
create index if not exists admin_audit_log_action_created_idx
  on admin_audit_log (action, created_at desc);
create index if not exists admin_audit_log_code_created_idx
  on admin_audit_log (admin_code, created_at desc);
