const DASHBOARD_VIEWS=new Set(["students","preview","publish","scores","stats","cutoffs","answers","todo"]);
async function loadDashboard(force=false){if(!force&&window.__dashboardAt&&Date.now()-window.__dashboardAt<30000)return;const d=await call("dashboard");students=d.students||[];scores=d.scores||[];cutoffs=d.cutoffs||[];cutoffExtras=d.cutoff_extras||{};nationalStats=d.national||[];answerKeys=d.answer_keys||[];issueRows=d.issues||[];window.__recentLogins=d.recent_student_logins||[];if(d.permission)window.__adminPerm=d.permission;suspectOk=new Set(d.suspect_ok||[]);window.__dashboardAt=Date.now();paintBadges()}
async function render(view){adminView=view;saveAdminSession(typeof lastActive!=="undefined"?lastActive:Date.now());document.querySelectorAll("[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===view));if(view==="dashboard"||view==="home")view="todo";adminView=view;
 // 운영 현황은 전체 자료 조회와 분리하여 먼저 보여 준다. 전체 조회가 실패해도 운영 현황과 다른 메뉴는 막히지 않는다.
 if(view==="operations"){operationsView();return}
 if(view==="files"){filesView();return}
 if(view==="audit"){auditView();return}
 if(view==="access"){accessView();return}
 if(view==="admins"){if(window.__adminCanManage===false){render("operations");return}adminsView();return}
 content.innerHTML='<p class="loading-line"><span>불러오는 중입니다</span><i></i><i></i><i></i></p>';
 try{await loadDashboard(true)}catch(e){content.innerHTML='<div class="notice">관리 데이터를 불러오지 못했습니다.<br>'+esc(e.message)+'<br>운영 현황과 파일 관리, 작업 기록, 접근 기록, 관리자 관리는 왼쪽 메뉴에서 계속 이용하실 수 있습니다.</div>';return}
 if(view==="students")studentView();if(view==="scores")scoreView();if(view==="cutoffs")cutoffView();if(view==="preview")previewView();if(view==="todo")todoView();if(view==="answers")answersView();if(view==="publish")publishView();if(view==="stats")statsView()}
const examOptions=["3월 전국연합학력평가","4월 전국연합학력평가","5월 전국연합학력평가","6월 대학수학능력시험 모의평가","6월 전국연합학력평가","7월 전국연합학력평가","8월 대학수학능력시험 모의평가","8월 전국연합학력평가","9월 대학수학능력시험 모의평가","9월 전국연합학력평가","10월 전국연합학력평가","11월 전국연합학력평가","11월 대학수학능력시험"];
const examsByGrade={"1":["3월 전국연합학력평가","6월 전국연합학력평가","9월 전국연합학력평가","10월 전국연합학력평가"],"2":["3월 전국연합학력평가","6월 전국연합학력평가","9월 전국연합학력평가","10월 전국연합학력평가"],"3":["3월 전국연합학력평가","5월 전국연합학력평가","6월 대학수학능력시험 모의평가","7월 전국연합학력평가","9월 대학수학능력시험 모의평가","10월 전국연합학력평가","11월 대학수학능력시험"]};
const examTypesFor=(y,g,cur)=>{const n=Number(y)||9999,gr=String(g||"");let list=[];if(gr==="3")list=["3월 전국연합학력평가",n>=2024?"5월 전국연합학력평가":"4월 전국연합학력평가","6월 대학수학능력시험 모의평가","7월 전국연합학력평가",n>=2028?"8월 대학수학능력시험 모의평가":"9월 대학수학능력시험 모의평가","10월 전국연합학력평가","11월 대학수학능력시험"];else if(gr)list=["3월 전국연합학력평가","6월 전국연합학력평가",n>=2027?"8월 전국연합학력평가":"9월 전국연합학력평가",n>=2024?"10월 전국연합학력평가":"11월 전국연합학력평가"];return list};
function updateExamOptions(prefix,preferred=""){const grade=$(prefix+"SchoolGrade")?.value;const select=$(prefix+"Type");if(!select)return;const options=grade?examTypesFor($(prefix+"Year")?.value,grade,preferred):[];const current=preferred||select.value;select.innerHTML=`<option value="">시험 선택</option>${options.map(x=>`<option value="${x}">${x}</option>`).join("")}`;if(options.includes(current))select.value=current;}
const areaOptions=["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];
function examLabel(year,event,date){return `${year}학년도 ${event} (응시일 ${date})`}
/* 저장 API에는 표시 문자열이 아니라 구조화 필드를 보낸다. 표시가 필요하면 displayLabelOf로 생성한다. */
function examMetaFields(year,schoolGrade,event,date,area){const y=String(year||"").trim(),g=String(schoolGrade||"").trim(),e=String(event||"").trim(),d=String(date||"").trim(),a=String(area||"").trim();if(!y||!g||!e||!d||!a)throw Error("학년도, 학년, 시험 종류, 응시 일자, 영역을 입력하여 주시기 바랍니다.");return {academic_year:y,school_grade:g,exam_type:e,exam_date:d,area:a}}
/* 시험 단위(응시 일자 없음) 구조화 필드: 등급 기준에 사용한다. */
function examUnitFields(year,schoolGrade,event,area){const y=String(year||"").trim(),g=String(schoolGrade||"").trim(),e=String(event||"").trim(),a=String(area||"").trim();if(!y||!g||!e||!a)throw Error("학년도, 학년, 시험 종류, 영역을 선택하여 주시기 바랍니다.");return {academic_year:y,school_grade:g,exam_type:e,exam_date:null,area:a}}
function examFields(prefix,forCutoff=false,opts={}){const years=[2022,2023,2024,2025,2026,2027];const areas=(forCutoff&&!opts.english)?["국어 영역","수학 영역","사회탐구 영역","과학탐구 영역"]:["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];const showDate=!forCutoff&&!opts.noDate;return `<div class="field"><label for="${prefix}Year">학년도</label><select id="${prefix}Year" required><option value="">학년도 선택</option>${years.map(y=>`<option value="${y}">${y}학년도</option>`).join("")}</select></div><div class="field"><label for="${prefix}SchoolGrade">학년</label><select id="${prefix}SchoolGrade" required><option value="">학년 선택</option><option value="1">고등학교 1학년</option><option value="2">고등학교 2학년</option><option value="3">고등학교 3학년</option></select></div><div class="field"><label for="${prefix}Type">시험 종류</label><select id="${prefix}Type" required><option value="">시험 선택</option></select></div>${showDate?`<div class="field"><label for="${prefix}Date">응시 일자</label><input id="${prefix}Date" type="date" required></div>`:""}<div class="field"><label for="${prefix}Area">영역</label><select id="${prefix}Area" required><option value="">영역 선택</option>${areas.map(x=>`<option>${x}</option>`).join("")}</select></div>`}
function dashboard(){render("todo")}
function genStudentCode(existing){const d="0123456789",a="ABCDEFGHJKLMNPQRSTUVWXYZ";const used=new Set((existing||[]).map(s=>String(s.student_code||"").toUpperCase()));for(let n=0;n<1000;n++){const r=new Uint32Array(5);crypto.getRandomValues(r);const code="M"+d[r[0]%d.length]+a[r[1]%a.length]+d[r[2]%d.length]+a[r[3]%a.length]+d[r[4]%d.length];if(!used.has(code))return code}return ""}

function applyPermissionView(){}
function pagerHtml(page,pages,total,unit){
  if(pages<=1)return "";
  return `<div class="pager"><button type="button" class="btn small" data-page="prev" ${page<=0?"disabled":""}>이전</button><span>${page+1} / ${pages}쪽 (전체 ${total}${unit})</span><button type="button" class="btn small" data-page="next" ${page>=pages-1?"disabled":""}>다음</button></div>`;
}
