async function render(view){document.querySelectorAll("[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===view));content.innerHTML='<p class="loading-line"><span>불러오는 중</span><i></i><i></i><i></i></p>';try{const d=await call("dashboard");students=d.students||[];scores=d.scores||[];cutoffs=d.cutoffs||[];cutoffExtras=d.cutoff_extras||{};nationalStats=d.national||[];answerKeys=d.answer_keys||[];issueRows=d.issues||[];window.__recentLogins=d.recent_student_logins||[];window.__notices=d.notices||[];if(d.permission)window.__adminPerm=d.permission;suspectOk=new Set(d.suspect_ok||[]);paintBadges();if(view==="dashboard")view="home";if(view==="home")homeView();if(view==="students")studentView();if(view==="scores")scoreView();if(view==="cutoffs")cutoffView();if(view==="files")filesView();if(view==="preview")previewView();if(view==="audit")auditView();if(view==="access")accessView();if(view==="todo")todoView();if(view==="answers")answersView();if(view==="publish")publishView();if(view==="stats")statsView();if(view==="notices")noticesView();applyPermissionView()}catch(e){content.innerHTML='<div class="notice">관리 데이터를 불러오지 못했습니다.<br>'+esc(e.message)+'</div>'}}
const examOptions=["3월 전국연합학력평가","4월 전국연합학력평가","5월 전국연합학력평가","6월 대학수학능력시험 모의평가","6월 전국연합학력평가","7월 전국연합학력평가","8월 대학수학능력시험 모의평가","8월 전국연합학력평가","9월 대학수학능력시험 모의평가","9월 전국연합학력평가","10월 전국연합학력평가","11월 전국연합학력평가","11월 대학수학능력시험"];
const examsByGrade={"1":["3월 전국연합학력평가","6월 전국연합학력평가","9월 전국연합학력평가","10월 전국연합학력평가"],"2":["3월 전국연합학력평가","6월 전국연합학력평가","9월 전국연합학력평가","10월 전국연합학력평가"],"3":["3월 전국연합학력평가","5월 전국연합학력평가","6월 대학수학능력시험 모의평가","7월 전국연합학력평가","9월 대학수학능력시험 모의평가","10월 전국연합학력평가","11월 대학수학능력시험"]};
const examTypesFor=(y,g,cur)=>{const n=Number(y)||9999,gr=String(g||"");let list=[];if(gr==="3")list=["3월 전국연합학력평가",n>=2024?"5월 전국연합학력평가":"4월 전국연합학력평가","6월 대학수학능력시험 모의평가","7월 전국연합학력평가",n>=2027?"8월 대학수학능력시험 모의평가":"9월 대학수학능력시험 모의평가","10월 전국연합학력평가","11월 대학수학능력시험"];else if(gr)list=["3월 전국연합학력평가","6월 전국연합학력평가",n>=2027?"8월 전국연합학력평가":"9월 전국연합학력평가",n>=2024?"10월 전국연합학력평가":"11월 전국연합학력평가"];return list};
function updateExamOptions(prefix,preferred=""){const grade=$(prefix+"SchoolGrade")?.value;const select=$(prefix+"Type");if(!select)return;const options=grade?examTypesFor($(prefix+"Year")?.value,grade,preferred):[];const current=preferred||select.value;select.innerHTML=`<option value="">시험 선택</option>${options.map(x=>`<option value="${x}">${x}</option>`).join("")}`;if(options.includes(current))select.value=current;}
const areaOptions=["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];
function examLabel(year,event,date){return `${year}학년도 ${event} (응시일 ${date})`}
/* 저장 API에는 표시 문자열이 아니라 구조화 필드를 보낸다. 표시가 필요하면 displayLabelOf로 생성한다. */
function examMetaFields(year,schoolGrade,event,date,area){const y=String(year||"").trim(),g=String(schoolGrade||"").trim(),e=String(event||"").trim(),d=String(date||"").trim(),a=String(area||"").trim();if(!y||!g||!e||!d||!a)throw Error("학년도, 학년, 시험 종류, 응시 일자, 영역을 입력하여 주시기 바랍니다.");return {academic_year:y,school_grade:g,exam_type:e,exam_date:d,area:a}}
/* 시험 단위(응시 일자 없음) 구조화 필드: 등급 기준에 사용한다. */
function examUnitFields(year,schoolGrade,event,area){const y=String(year||"").trim(),g=String(schoolGrade||"").trim(),e=String(event||"").trim(),a=String(area||"").trim();if(!y||!g||!e||!a)throw Error("학년도, 학년, 시험 종류, 영역을 선택하여 주시기 바랍니다.");return {academic_year:y,school_grade:g,exam_type:e,exam_date:null,area:a}}
function examFields(prefix,forCutoff=false,opts={}){const years=[2022,2023,2024,2025,2026,2027];const areas=(forCutoff&&!opts.english)?["국어 영역","수학 영역","사회탐구 영역","과학탐구 영역"]:["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];const showDate=!forCutoff&&!opts.noDate;return `<div class="field"><label for="${prefix}Year">학년도</label><select id="${prefix}Year" required><option value="">학년도 선택</option>${years.map(y=>`<option value="${y}">${y}학년도</option>`).join("")}</select></div><div class="field"><label for="${prefix}SchoolGrade">학년</label><select id="${prefix}SchoolGrade" required><option value="">학년 선택</option><option value="1">고등학교 1학년</option><option value="2">고등학교 2학년</option><option value="3">고등학교 3학년</option></select></div><div class="field"><label for="${prefix}Type">시험 종류</label><select id="${prefix}Type" required><option value="">시험 선택</option></select></div>${showDate?`<div class="field"><label for="${prefix}Date">응시 일자</label><input id="${prefix}Date" type="date" required></div>`:""}<div class="field"><label for="${prefix}Area">영역</label><select id="${prefix}Area" required><option value="">영역 선택</option>${areas.map(x=>`<option>${x}</option>`).join("")}</select></div>`}
function dashboard(){render("home")}
function genStudentCode(existing){const d="0123456789",a="ABCDEFGHJKLMNPQRSTUVWXYZ";const used=new Set((existing||[]).map(s=>String(s.student_code||"").toUpperCase()));for(let n=0;n<1000;n++){const r=new Uint32Array(5);crypto.getRandomValues(r);const code="M"+d[r[0]%d.length]+a[r[1]%a.length]+d[r[2]%d.length]+a[r[3]%a.length]+d[r[4]%d.length];if(!used.has(code))return code}return ""}

function homeView(){
 const kst=d=>new Date(new Date(d).getTime()+9*3600*1000).toISOString();
 const today=kst(Date.now()).slice(0,10),now=Date.now();
 const scheduled=scores.filter(x=>x.published_at&&new Date(x.published_at).getTime()>now&&kst(x.published_at).slice(0,10)===today);
 const publishedToday=scores.filter(x=>x.published_at&&new Date(x.published_at).getTime()<=now&&kst(x.published_at).slice(0,10)===today);
 const exams=new Map();scheduled.forEach(x=>{const p=resultParts(x);const k=p.exam||"기타 시험";exams.set(k,(exams.get(k)||0)+1)});
 const todos=typeof todoItems==="function"?todoItems():[];
 const logins=window.__recentLogins||[];
 const row=(label,value,view,note)=>`<tr><td>${label}</td><td class="home-num">${value}</td><td>${note}</td><td><button type="button" class="btn small" data-goto="${view}">해당 화면 열기</button></td></tr>`;
 const lastLogin=window.__adminLastLogin?new Date(window.__adminLastLogin).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}):"기록이 없습니다";
 content.innerHTML=`<div class="admin-title"><h2>요약</h2><p class="muted">지금 확인할 것만 모았습니다. ${today} 기준입니다.</p></div>
 <div class="tablewrap"><table class="table home-table"><tbody>
 <tr><td>마지막 로그인 시각</td><td colspan="3">${esc(lastLogin)}</td></tr>
 </tbody></table></div>
 <div class="tablewrap"><table class="table home-table"><thead><tr><th>확인 항목</th><th>건수</th><th>내용</th><th></th></tr></thead><tbody>
 ${row("오늘 공개 예정인 성적",scheduled.length+"건","publish",exams.size?[...exams].map(([k,v])=>esc(k)+" "+v+"건").join(", "):"오늘 공개 예정인 성적이 없습니다.")}
 ${row("오늘 공개된 성적",publishedToday.length+"건","publish","오늘 공개 시점이 지난 성적입니다.")}
 ${row("게시 중인 공지",(window.__notices||[]).filter(n=>n.active).length+"건","notices",(window.__notices||[]).filter(n=>n.active).length?"학생 화면 상단에 표시되는 공지입니다.":"게시 중인 공지가 없습니다.")}
 ${row("점검 항목",todos.length+"건","todo",todos.length?"직접 확인하거나 수정해야 하는 항목이 있습니다.":"점검할 항목이 없습니다.")}
 ${row("최근 학생 로그인",logins.length+"건","audit",logins.length?logins.map(l=>esc(l.admin_code||"")+" ("+esc(new Date(l.created_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}))+")").join(", "):"최근 학생 로그인 기록이 없습니다.")}
 </tbody></table></div>`;
 content.querySelectorAll("[data-goto]").forEach(b=>b.onclick=()=>render(b.dataset.goto));
}

function applyPermissionView(){
  if(window.__adminPerm!=="view")return;
  if(!$("permNotice"))content.insertAdjacentHTML("afterbegin",'<div class="notice perm-notice" id="permNotice">조회 권한으로 로그인하였습니다. 등록, 수정, 삭제 작업은 할 수 없으며, 자료 확인만 가능합니다.</div>');
  content.querySelectorAll("button,input,select,textarea").forEach(el=>{
    if(el.closest(".search")||el.classList.contains("sort-head")||el.hasAttribute("data-goto")||el.hasAttribute("data-page")||el.id==="auditImportant"||el.closest("#auditFilter"))return;
    el.disabled=true;
  });
}
function pagerHtml(page,pages,total,unit){
  if(pages<=1)return `<p class="field-note pager-note">전체 ${total}${unit}을 한 화면에 표시합니다.</p>`;
  return `<div class="pager"><button type="button" class="btn small" data-page="prev" ${page<=0?"disabled":""}>이전</button><span>${page+1} / ${pages}쪽 (전체 ${total}${unit})</span><button type="button" class="btn small" data-page="next" ${page>=pages-1?"disabled":""}>다음</button></div>`;
}
