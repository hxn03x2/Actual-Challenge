async function call(action,payload={}){if(!adminToken)throw Error("관리자 인증이 만료되었습니다. 다시 인증하여 주시기 바랍니다.");const r=await fetch(ADMIN_URL,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json","Authorization":"Bearer "+adminToken},body:JSON.stringify({action,...payload})});const d=await r.json().catch(()=>({error:"서버 응답 오류"}));if(r.status===401){endAdminSession();const lm=$("message");if(lm){lm.textContent="관리자 인증이 만료되었습니다. 다시 로그인하여 주시기 바랍니다.";lm.className="message error"}throw Error(d.error||"관리자 인증이 만료되었습니다.")}if(!r.ok)throw Error(d.error||"요청 실패");return d}
/* ===== 점검 항목 항목, 붉은 점, 3학년 영역 목록 ===== */
let issueRows=[];
const keyMatch=(k,i)=>String(k.academic_year)===String(i.y)&&String(k.school_grade)===String(i.g)&&k.exam_type===i.t&&k.area===i.a&&String(k.variant||"")===String(i.v||"");
const conflictsOf=k=>issueRows.filter(i=>i.k==="conflict"&&keyMatch(k,i));
const keyTitleOf=k=>`${k.academic_year}학년도 고등학교 ${k.school_grade}학년 ${k.exam_type} / ${k.area}${k.variant?`(${k.variant})`:""}`;
const issueTitleOf=i=>`${i.y}학년도 고등학교 ${i.g}학년 ${i.t} / ${i.a}${i.v?`(${i.v})`:""}`;
const fixedType=(y,g,t)=>{const n=Number(y);if(!n||n<2024)return "";if(t==="9월 전국연합학력평가"&&n>=2027)return "8월 전국연합학력평가";if(t==="8월 전국연합학력평가"&&n<=2026)return "9월 전국연합학력평가";if(t==="9월 대학수학능력시험 모의평가"&&n>=2028)return "8월 대학수학능력시험 모의평가";if(t==="8월 대학수학능력시험 모의평가"&&n<=2027)return "9월 대학수학능력시험 모의평가";if(String(g)==="3"){if(t==="5월 전국연합학력평가"&&n<2024)return "4월 전국연합학력평가";if(t==="4월 전국연합학력평가"&&n>=2024)return "5월 전국연합학력평가";return ""}if(t==="10월 전국연합학력평가"&&n<2024)return "11월 전국연합학력평가";if(t==="11월 전국연합학력평가"&&n>=2024)return "10월 전국연합학력평가";return ""};
let suspectOk=new Set();
/* 객관적 기준: 응시 5명 이상, 정답률 40% 미만, 가장 많이 고른 오답이 응시자의 절반 이상이면 등록 정답을 의심한다. */
function suspectItems(){const out=[];try{const by=new Map();(scores||[]).forEach(sc=>{if(isAbsRow(sc)||!sc.answers||!Array.isArray(sc.answers.a))return;const p=resultParts(sc);const k=`${p.year}|${p.schoolGrade}|${p.event}|${p.area}|${String(sc.answers.variant||"")}`;if(!by.has(k))by.set(k,[]);by.get(k).push(sc)});
answerKeys.forEach(k=>{if(!keyDone(k))return;const gr=by.get(`${k.academic_year}|${k.school_grade}|${k.exam_type}|${k.area}|${String(k.variant||"")}`);if(!gr||gr.length<5)return;const hits=[];k.items.forEach((it,i)=>{const okList=String(it.ans).split(",").map(x=>x.trim());let right=0;const wrong=new Map();gr.forEach(sc=>{const g=String((sc.answers.a||[])[i]||"");if(g&&okList.includes(g))right++;else{const w=g||"무응답";wrong.set(w,(wrong.get(w)||0)+1)}});const tot=gr.length,rate=Math.round(right/tot*100);const top=[...wrong].sort((a,b)=>b[1]-a[1])[0];if(top&&top[0]!=="무응답"&&rate<40&&top[1]/tot>=0.5)hits.push({n:i+1,reg:String(it.ans),top:top[0],cnt:top[1],tot,rate,short:isMathShort(k.academic_year,k.area,i,k.school_grade)||okList.some(x=>x.length>1)})});
if(!hits.length)return;const sig=`${k.id}|${hits.map(x=>`${x.n}:${x.reg}>${x.top}`).join(",")}`;if(suspectOk.has(sig))return;const fv=(v,s)=>s?v:`${v}번`;const shown=hits.slice(0,5).map(x=>`${x.n}번(등록 정답 ${fv(x.reg,x.short)}, 응시자 ${x.tot}명 중 ${x.cnt}명이 ${fv(x.top,x.short)} 선택, 정답률 ${x.rate}%)`).join(" / ");out.push({t:"suspect",id:k.id,sig,title:keyTitleOf(k),detail:`${shown}${hits.length>5?` 외 ${hits.length-5}문항`:""}. 응시자 과반이 같은 오답을 골랐으므로 등록된 정답이 맞는지 확인해 주시기 바랍니다.`})})}catch(e){}return out}
function todoItems(){const out=suspectItems();
 answerKeys.forEach(k=>{if(keyDone(k))return;const noA=k.items.filter(x=>String(x.ans||"")==="").length,noP=k.items.filter(x=>!(Number(x.pts)>0)).length;out.push({t:"draft",id:k.id,title:keyTitleOf(k),detail:`${noA&&noP?`정답 ${noA}문항, 배점 ${noP}문항`:noA?`정답 ${noA}문항`:`배점 ${noP}문항`}이 아직 등록되지 않았습니다.`})});
 const grp=new Map();answerKeys.forEach(k=>{if(!hasVariants(k.academic_year,k.school_grade,k.area))return;const g=`${k.academic_year}|${k.school_grade}|${k.exam_type}|${k.area}`;if(!grp.has(g))grp.set(g,{k,set:new Set()});grp.get(g).set.add(String(k.variant||""))});
 grp.forEach(({k,set})=>{const miss=VARIANT_INFO[k.area].list.filter(v=>!set.has(v));if(miss.length)out.push({t:"missing",y:String(k.academic_year),g:String(k.school_grade),ty:k.exam_type,a:k.area,miss,title:`${k.academic_year}학년도 고등학교 ${k.school_grade}학년 ${k.exam_type} / ${k.area}`,detail:`선택과목 ${miss.join(", ")}의 정답이 아직 등록되지 않았습니다.`})});
 issueRows.forEach(i=>{if(i.k==="conflict"){const key=answerKeys.find(k=>keyMatch(k,i));const f=String(i.f||"").split(",");const shown=(i.d||[]).slice(0,6).map(n=>{const it=key&&key.items[n-1];return `${n}번 ${it?(i.w==="배점"?fmt(it.pts):it.ans):"—"} → ${f[n-1]||"—"}`}).join(", ");out.push({t:"conflict",id:i.id,keyId:key&&key.id,y:i.y,g:i.g,ty:i.t,a:i.a,v:i.v,title:issueTitleOf(i),detail:`파일의 ${i.w==="배점"?"배점이":"정답이"} 저장된 값과 다릅니다. (${shown}${(i.d||[]).length>6?` 외 ${(i.d||[]).length-6}개`:""})`})}else out.push({t:"readfail",w:i.w,id:i.id,y:i.y,g:i.g,ty:i.t,a:i.a,v:i.v,title:issueTitleOf(i),detail:i.w==="등급컷"?`링크에서 등급 기준 원점수를 자동으로 읽지 못하였습니다. ${i.r||""}`:`${i.w}을 파일에서 읽지 못하였습니다. ${i.r||""}`})});const seen=new Map();const addN=(y,g,t)=>{const to=fixedType(y,g,t);if(to)seen.set(`${y}|${g}|${t}`,{y:String(y),g:String(g),from:t,to})};answerKeys.forEach(k=>addN(k.academic_year,k.school_grade,k.exam_type));scores.forEach(sc=>{const p=resultParts(sc);addN(p.year,p.schoolGrade,p.event)});cutoffs.forEach(c=>{const p=resultParts(c);addN(p.year,p.schoolGrade,p.event)});issueRows.forEach(i=>addN(i.y,i.g,i.t));seen.forEach(v=>out.push({t:"naming",y:v.y,g:v.g,ty:v.from,title:`${v.y}학년도 고등학교 ${v.g}학년 ${v.from}`,detail:`${v.y}학년도에 사용하는 시험 명칭은 ${v.to}입니다. 시험 명칭은 학년도에 따라 달라집니다. 2023학년도까지는 고등학교 3학년은 4월, 고등학교 1학년과 2학년은 11월 전국연합학력평가였고, 2024학년도부터는 고등학교 3학년은 5월, 고등학교 1학년과 2학년은 10월 전국연합학력평가입니다. 9월 시험은 2026학년도까지, 8월 시험은 2027학년도부터 사용합니다. 명칭을 변경하면 파일, 정답, 성적, 등급 기준이 함께 옮겨집니다.`,naming:`${v.y}|${v.g}|${v.from}|${v.to}`}));

 // 등급 기준 자동 점검: 비어 있는 등급, 순서가 뒤집힌 원점수, 만점 초과를 세밀히 표시한다.
 const cutGroups=new Map();
 (cutoffs||[]).forEach(c=>{if(c.area==="영어 영역")return;const key=examKeyOf(c);if(!cutGroups.has(key))cutGroups.set(key,[]);cutGroups.get(key).push(c)});
 cutGroups.forEach(rows=>{
   const first=rows[0],parts=resultParts(first);
   if(parts.event==="기타 시험")return;
   const maxScore=["사회탐구 영역","과학탐구 영역"].includes(first.area)?50:100;
   const byGrade=new Map(rows.map(c=>[Number(c.grade),c]));
   const problems=[];
   const present=[1,2,3,4,5,6,7,8].filter(g=>byGrade.has(g)&&byGrade.get(g).min_score!=null&&String(byGrade.get(g).min_score)!=="");
   const missing=[1,2,3,4,5,6,7,8].filter(g=>!present.includes(g));
   if(present.length&&missing.length)problems.push(`${missing.map(g=>g+"등급").join(", ")} 기준 원점수가 비어 있습니다.`);
   present.forEach(g=>{const v=Number(byGrade.get(g).min_score);if(!Number.isFinite(v))problems.push(`${g}등급 기준 원점수가 숫자가 아닙니다.`);else if(v>maxScore)problems.push(`${g}등급 기준 원점수 ${fmt(v)}점이 만점 ${maxScore}점을 넘습니다.`);else if(v<0)problems.push(`${g}등급 기준 원점수 ${fmt(v)}점이 0점보다 낮습니다.`)});
   for(let i=0;i<present.length-1;i++){const g=present[i],next=present[i+1];const v=Number(byGrade.get(g).min_score),nv=Number(byGrade.get(next).min_score);if(Number.isFinite(v)&&Number.isFinite(nv)&&nv>v)problems.push(`${next}등급 기준 원점수 ${fmt(nv)}점이 ${g}등급 기준 원점수 ${fmt(v)}점보다 높아 등급 순서와 원점수 순서가 뒤집혔습니다.`);else if(Number.isFinite(v)&&Number.isFinite(nv)&&nv===v)problems.push(`${g}등급과 ${next}등급의 기준 원점수가 ${fmt(v)}점으로 같습니다.`)}
   const dupGrades=[1,2,3,4,5,6,7,8].filter(g=>rows.filter(c=>Number(c.grade)===g).length>1);
   if(dupGrades.length)problems.push(`${dupGrades.map(g=>g+"등급").join(", ")} 기준이 중복되어 등록되어 있습니다.`);
   if(problems.length)out.push({t:"cutoff-check",y:parts.year,g:parts.schoolGrade,ty:parts.event,a:first.area,v:parts.variant||"",title:`${parts.exam} / ${cutoffAreaLabel(first)}`,detail:"실제 자료 오류입니다. 등급 기준 관리에서 해당 시험의 기준 원점수를 확인하여 수정하여 주시기 바랍니다. "+problems.join(" ")});
 });
 const missScores=(scores||[]).filter(sc=>metaMissing(sc,true)).length,missCuts=(cutoffs||[]).filter(c=>metaMissing(c,false)).length;
 if(missScores||missCuts)out.push({t:"meta-missing",title:"시험 정보 수동 확인 필요",detail:`구조화 컬럼(학년도, 학년, 시험 종류, 응시일, 영역)이 비어 있는 행이 성적 ${missScores}건, 등급 기준 ${missCuts}건 있습니다. 표시 문자열 컬럼을 삭제하기 전에, 삭제 전 백업 자료를 근거로 해당 행의 구조화 컬럼을 채워야 합니다. 컬럼 삭제 후에는 이 행들의 시험 정보를 복원할 수 없으며, 화면에는 "기타 시험"으로 표시됩니다.`});
 return out}
function paintBadges(){const it=todoItems();const set=(v,on)=>{const b=document.querySelector(`[data-view="${v}"] .nd`);if(b)b.classList.toggle("on",!!on)};set("todo",it.length>0)}
async function refreshBadges(){try{const d=await call("pending_summary");answerKeys=d.answer_keys||answerKeys;issueRows=d.issues||[];suspectOk=new Set(d.suspect_ok||[]);paintBadges()}catch(e){}}
function todoView(){const order={"meta-missing":0,naming:0,"cutoff-check":0.5,conflict:1,suspect:1.5,readfail:2,draft:3,missing:4};const items=todoItems().sort((a,b)=>order[a.t]-order[b.t]||a.title.localeCompare(b.title,"ko",{numeric:true}));
 const badge=t=>t==="meta-missing"?'<span class="ak-badge red">수동 확인 필요</span>':t==="suspect"?'<span class="ak-badge red">정답 오류 의심</span>':t==="cutoff-check"?'<span class="ak-badge red">등급 기준 점검</span>':t==="naming"?'<span class="ak-badge">명칭 정리</span>':t==="conflict"?'<span class="ak-badge red">내용 상이</span>':t==="readfail"?'<span class="ak-badge red">읽기 실패</span>':t==="draft"?'<span class="ak-badge">편집 대기</span>':'<span class="ak-badge">선택과목 누락</span>';
 const acts=(x,xi)=>(x.t==="meta-missing"?"":`<button class="btn quiet small" data-todo-goto="${xi}">해당 화면 열기</button>`)+(x.t==="suspect"?`<button class="btn quiet small" data-suspect-ok="${esc(x.sig)}" data-suspect-title="${esc(x.title)}">정답 이상 없음</button>`:x.t==="naming"?`<button class="btn quiet small" data-naming="${esc(x.naming)}">명칭 변경</button>`:x.t==="conflict"?`<button class="btn quiet small" data-issue-apply="${esc(x.id)}">파일 값으로 변경</button><button class="btn quiet small" data-issue-keep="${esc(x.id)}">기존 값 유지</button>`:x.t==="readfail"?(x.w==="등급컷"?`<button class="btn quiet small" data-todo-cutoffs="${xi}">등급 기준 관리</button><button class="btn quiet small" data-issue-keep="${esc(x.id)}">확인 완료</button>`:`<button class="btn quiet small" data-todo-files="${xi}">파일 관리</button><button class="btn quiet small" data-issue-keep="${esc(x.id)}">확인 완료</button>`):"");
 content.innerHTML=`<div class="admin-title todo-title"><h2>점검 항목</h2><button class="btn quiet" id="todoReview">전체 파일 다시 검토</button></div><div id="todoList">${items.length?`<div class="ak-list todo-list">${items.map((x,xi)=>`<div class="ak-card"><div><strong>${badge(x.t)}${esc(x.title)}</strong><span class="muted">${esc(x.detail)}</span></div><div class="row-actions">${acts(x,xi)}</div></div>`).join("")}</div>`:'<div class="empty">확인하실 항목이 없습니다.</div>'}</div><section id="registrationStatus" aria-label="자료 등록 상태"><p class="loading-line"><span>자료 등록 상태를 불러오는 중입니다</span><i></i><i></i><i></i></p></section>`;
 loadRegistrationStatus();
 $("todoReview").onclick=()=>{runAnswerReview(true)};if(reviewRunning){const b=$("todoReview");b.disabled=true;b.textContent=($("reviewStatus")||{}).textContent||"점검 중입니다"}
 $("todoList").onclick=async e=>{const so=e.target.closest("[data-suspect-ok]");if(so){if(!await confirmDialog("등록된 정답이 맞는 것으로 확인하시겠습니까?\n정답이 바뀌지 않는 한 이 항목은 다시 표시되지 않습니다."))return;so.disabled=true;try{await call("suspect_dismiss",{sig:so.dataset.suspectOk,title:so.dataset.suspectTitle||""});suspectOk.add(so.dataset.suspectOk);say("확인 완료로 처리하였습니다.","success");await render("todo")}catch(err){say(err.message,"error");so.disabled=false}return}const nm=e.target.closest("[data-naming]");if(nm){const [y,g,from,to]=nm.dataset.naming.split("|");if(!await confirmDialog(`${y}학년도 고등학교 ${g}학년의 시험 명칭을 '${from}'에서 '${to}'(으)로 변경하시겠습니까?\n해당 시험의 파일, 정답, 성적, 등급 기준이 함께 옮겨집니다.`))return;nm.disabled=true;try{const d=await call("rename_exam_type",{year:y,grade:g,from,to});say(`시험 명칭을 변경하였습니다. (파일 ${d.files||0}건, 정답 ${d.keys||0}건, 성적 ${d.scores||0}건, 등급 기준 ${d.cuts||0}건)${d.failed?` 이동하지 못한 파일 ${d.failed}건은 다시 시도해 주시기 바랍니다.`:""}`,d.failed?"error":"success");await render("todo");runAnswerReview(false)}catch(err){say(err.message,"error");nm.disabled=false}return}const ap=e.target.closest("[data-issue-apply]");if(ap){if(!await confirmDialog("저장된 값을 파일에서 읽은 값으로 변경하시겠습니까?\n이미 채점된 성적은 새 정답, 배점으로 다시 계산됩니다."))return;ap.disabled=true;try{const d=await call("resolve_issue",{id:ap.dataset.issueApply,mode:"apply"});say(`파일의 값으로 변경하였습니다.${d.regraded?` 채점된 성적 ${d.regraded}건을 다시 계산하였으며, 점수가 바뀐 성적은 ${d.changed}건입니다.`:""}`,"success");await render("todo")}catch(err){say(err.message,"error");ap.disabled=false}return}
  const kp=e.target.closest("[data-issue-keep]");if(kp){if(!await confirmDialog("저장된 값을 그대로 두고 이 항목을 확인 완료로 처리하시겠습니까?"))return;kp.disabled=true;try{await call("resolve_issue",{id:kp.dataset.issueKeep,mode:"keep"});say("확인 완료로 처리하였습니다.","success");await render("todo")}catch(err){say(err.message,"error");kp.disabled=false}return}
  const fillExam=(prefix,x)=>{if(!x||!x.y)return;const set=(id,v)=>{const el=$(id);if(el&&v!=null&&v!==""){el.value=v;el.dispatchEvent(new Event("change",{bubbles:true}))}};set(prefix+"Year",x.y);set(prefix+"SchoolGrade",x.g);if(typeof updateExamOptions==="function")updateExamOptions(prefix,x.ty);set(prefix+"Type",x.ty);set(prefix+"Area",x.a);if(prefix==="cut"&&x.v)set("cutVariant",x.v)};
  const fillFiles=x=>{if(!x||!x.y)return;const set=(id,v)=>{const el=$(id);if(el&&v!=null&&v!==""){el.value=v;el.dispatchEvent(new Event("change",{bubbles:true}))}};set("fileYear",x.y);set("fileGrade",x.g);set("fileType",x.ty);const areaSel=$("fileArea");if(areaSel&&x.a){const opt=[...areaSel.options].find(o=>o.textContent.trim()===x.a);if(opt)areaSel.value=opt.value}};
  const fl=e.target.closest("[data-todo-files]");if(fl){const x=items[Number(fl.dataset.todoFiles)];await render("files");fillFiles(x);return}
  const ct=e.target.closest("[data-todo-cutoffs]");if(ct){const x=items[Number(ct.dataset.todoCutoffs)];await render("cutoffs");fillExam("cut",x);return}
  const go=e.target.closest("[data-todo-goto]");
  if(go){
    const x=items[Number(go.dataset.todoGoto)];if(!x)return;
    const highlight=el=>{if(!el)return false;el.classList.add("goto-highlight");el.scrollIntoView({behavior:"smooth",block:"center"});setTimeout(()=>el.classList.remove("goto-highlight"),4000);return true};
    const openDetails=sel=>{const d=document.querySelector(sel);if(d){d.open=true;let p=d.parentElement;while(p){if(p.tagName==="DETAILS")p.open=true;p=p.parentElement}}return d};
    if(x.t==="cutoff-check"||(x.t==="readfail"&&x.w==="등급컷")){
      await render("cutoffs");
      fillExam("cut",x);
      const q=$("cutSearch");if(q){q.value=x.t==="cutoff-check"?`${x.y}학년도 ${x.ty}`:`${x.y}학년도`;q.dispatchEvent(new Event("input"))}
      setTimeout(()=>{const cards=[...document.querySelectorAll("#cutTable .cutoff-area")];highlight(cards.find(c=>c.textContent.includes(x.a))||document.querySelector("#cutTable .cutoff-group"))},250);
      return;
    }
    if(x.t==="readfail"){
      await render("files");
      fillFiles(x);
      setTimeout(()=>{
        openDetails(`details[data-ykey="${CSS.escape(x.y+"|"+x.g)}"]`);
        openDetails(`details[data-gkey="${CSS.escape(x.y+"|"+x.g+"|"+x.ty)}"]`);
        const area=openDetails(`details[data-akey="${CSS.escape(x.y+"|"+x.g+"|"+x.ty+"#"+x.a)}"]`);
        highlight(area||document.querySelector("#fileList .file-group"));
      },350);
      return;
    }
    await render("answers");
    const keyId=x.keyId||x.id;
    if(keyId&&document.querySelector(`[data-akedit="${CSS.escape(String(keyId))}"]`)){
      document.querySelector(`[data-akedit="${CSS.escape(String(keyId))}"]`).click();
      setTimeout(()=>highlight($("akForm")),150);
      return;
    }
    if(x.y&&$("akYear")){
      fillExam("ak",x);
      const variant=(x.miss&&x.miss[0])||x.v||"";
      if(variant&&$("akVariant")){$("akVariant").value=variant;$("akVariant").dispatchEvent(new Event("change",{bubbles:true}))}
      highlight($("akForm"));
      return;
    }
    const cards=[...document.querySelectorAll("#akList .ak-card, #akList .ak-group")];
    highlight(cards.find(c=>c.textContent.includes(x.ty||""))||$("akList"));
    return;
  }
  const op=e.target.closest("[data-todo-open]");if(op){const id=op.dataset.todoOpen;const x=items[Number(op.dataset.todoIdx)];await render("answers");const editBtn=id?document.querySelector(`[data-akedit="${CSS.escape(id)}"]`):null;if(editBtn)editBtn.click();else fillExam("ak",x)}}}
/* 고등학교 3학년을 선택하면 사회탐구, 과학탐구 영역은 영역 선택 목록에서 숨긴다. (이미 등록된 자료를 수정할 때에는 등록된 값을 유지한다.) */
const AREA_PAIRS=[["cSchoolGrade","cArea"],["cutSchoolGrade","cutArea"],["akSchoolGrade","akArea"],["fileGrade","fileArea"],["editGrade","editArea"]];
const INQ_LABELS=["사회탐구 영역","과학탐구 영역"];
function syncArea(gid,aid,reset){const g=$(gid),a=$(aid);if(!g||!a)return;if(!a._all)a._all=[...a.options].map(o=>[o.value,o.textContent]);const hide=g.value==="3",cur=a.value;const list=a._all.filter(([v,t])=>!(hide&&INQ_LABELS.includes(t)&&(reset||v!==cur)));const sig=list.map(x=>x[0]).join("|");if(a.dataset.sig===sig)return;a.innerHTML=list.map(([v,t])=>`<option value="${esc(v)}">${esc(t)}</option>`).join("");a.dataset.sig=sig;a.value=list.some(x=>x[0]===cur)?cur:""}
const syncAllAreas=reset=>AREA_PAIRS.forEach(([g,a])=>syncArea(g,a,reset));
document.addEventListener("change",e=>{const pr=AREA_PAIRS.find(x=>x[0]===e.target.id);if(pr)syncArea(pr[0],pr[1],true);const ym=/^(c|cut|ak)Year$/.exec(e.target.id||"");if(ym)updateExamOptions(ym[1])},true);
["focusin","pointerdown"].forEach(ev=>document.addEventListener(ev,e=>{const pr=AREA_PAIRS.find(x=>x[1]===e.target.id);if(pr)syncArea(pr[0],pr[1],false)},true));
(function(){let q=false;new MutationObserver(()=>{if(q)return;q=true;requestAnimationFrame(()=>{q=false;syncAllAreas(false)})}).observe(content,{childList:true,subtree:true})})();

/* ===== 자료 등록 상태 점검 및 파일명과 분류 대조 =====
   판정 범위: 시스템에 등록된 자료(파일, 정답 및 배점, 등급 기준, 성적)에서 확인되는 시험을 대상으로 한다.
   고등학교 1, 2학년은 국어, 수학, 영어, 사회탐구, 과학탐구 다섯 영역을 모두 판정하고,
   고등학교 3학년은 국어, 수학, 영어 영역을 기본으로 판정하며 탐구 영역은 이미 등록된 자료가 있는 영역만 판정한다.
   듣기평가 음원은 영어 영역만 등록 대상으로 보고, 영어 영역 등급 기준은 절대평가 고정 기준을 적용하므로 등록 대상으로 보지 않는다.
   고등학교 3학년 국어와 수학은 선택과목이 모두 갖추어져야 등록된 것으로 판정한다. */
const REG_AREAS=["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];
function regStatusOf(files,filesKnown){
  const exams=new Map();
  const ensure=(y,g,t)=>{y=String(y||"");g=String(g||"");t=String(t||"");if(!/^20\d{2}$/.test(y)||!["1","2","3"].includes(g)||!t)return null;const k=`${y}|${g}|${t}`;if(!exams.has(k))exams.set(k,{y,g,t,areas:new Set(),paper:new Set(),answer:new Set(),audio:new Set()});return exams.get(k)};
  let unclassifiedFiles=0;
  (files||[]).forEach(f=>{const e=ensure(f.academic_year,f.school_grade,f.exam_type);if(!e)return;const area=String(f.area_label||"");if(!REG_AREAS.includes(area)){unclassifiedFiles++;return}e.areas.add(area);if(f.category==="문제지")e.paper.add(area);else if(f.category==="정답 및 해설")e.answer.add(area);else if(f.category==="듣기평가 음원")e.audio.add(area);else unclassifiedFiles++});
  (answerKeys||[]).forEach(k=>{const e=ensure(k.academic_year,k.school_grade,k.exam_type);if(e&&REG_AREAS.includes(k.area))e.areas.add(k.area)});
  (cutoffs||[]).forEach(c=>{const p=resultParts(c);const e=ensure(p.year,p.schoolGrade,p.event);if(e&&REG_AREAS.includes(p.area))e.areas.add(p.area)});
  (scores||[]).forEach(s=>{const p=resultParts(s);const e=ensure(p.year,p.schoolGrade,p.event);if(e&&REG_AREAS.includes(p.area))e.areas.add(p.area)});
  const keyState=(e,area)=>{
    const ks=(answerKeys||[]).filter(k=>String(k.academic_year)===e.y&&String(k.school_grade)===e.g&&k.exam_type===e.t&&k.area===area);
    if(hasVariants(e.y,e.g,area)){
      const vs=VARIANT_INFO[area].list.map(v=>{const k=ks.find(x=>String(x.variant||"")===v);return {v,state:!k?"미등록":keyDone(k)?"등록됨":"일부 미등록"}});
      const done=vs.filter(x=>x.state==="등록됨").length;
      return {state:done===vs.length?"등록됨":done===0&&vs.every(x=>x.state==="미등록")?"미등록":"일부 미등록",detail:vs.filter(x=>x.state!=="등록됨").map(x=>x.v).join(", ")};
    }
    const k=ks[0];
    if(!k)return {state:"미등록",detail:""};
    return keyDone(k)?{state:"등록됨",detail:""}:{state:"일부 미등록",detail:"정답 또는 배점 미비"};
  };
  const cutState=(e,area)=>{
    if(area==="영어 영역")return {state:"등록 대상 외",detail:""};
    if(e.g==="2"&&["사회탐구 영역","과학탐구 영역"].includes(area)&&!(cutoffs||[]).some(c=>{const p=resultParts(c);return p.year===e.y&&p.schoolGrade===e.g&&p.event===e.t&&p.area===area}))return {state:"등록 대상 외",detail:"과목별 기준 상이"};
    if(e.g==="1"&&Number(e.y)<=2024&&["사회탐구 영역","과학탐구 영역"].includes(area)&&!(cutoffs||[]).some(c=>{const p=resultParts(c);return p.year===e.y&&p.schoolGrade===e.g&&p.event===e.t&&p.area===area}))return {state:"등록 대상 외",detail:""};
    const rows=(cutoffs||[]).map(c=>({c,p:resultParts(c)})).filter(x=>x.p.year===e.y&&x.p.schoolGrade===e.g&&x.p.event===e.t&&x.p.area===area);
    const gradesOf=variant=>new Set(rows.filter(x=>String(x.p.variant||"")===variant&&Number(x.c.grade)>=1&&Number(x.c.grade)<=8&&x.c.min_score!=null&&String(x.c.min_score)!=="").map(x=>Number(x.c.grade)));
    if(cutoffVariantRequired(e.y,e.g,area)){
      const vs=CUTOFF_VARIANTS[area].map(v=>{const n=gradesOf(v).size;return {v,state:n===8?"등록됨":n===0?"미등록":"일부 미등록"}});
      const done=vs.filter(x=>x.state==="등록됨").length;
      return {state:done===vs.length?"등록됨":done===0&&vs.every(x=>x.state==="미등록")?"미등록":"일부 미등록",detail:vs.filter(x=>x.state!=="등록됨").map(x=>x.v).join(", ")};
    }
    const n=gradesOf("").size;
    return {state:n===8?"등록됨":n===0?"미등록":"일부 미등록",detail:n&&n<8?`${n}개 등급만 등록`:""};
  };
  const fileState=(set,area)=>!filesKnown?{state:"확인 불가",detail:"파일 목록을 불러오지 못하였습니다"}:{state:set.has(area)?"등록됨":"미등록",detail:""};
  const monthOf=t=>Number((String(t).match(/^(\d+)월/)||[])[1]||99);
  const list=[...exams.values()].sort((a,b)=>Number(b.y)-Number(a.y)||Number(a.g)-Number(b.g)||monthOf(a.t)-monthOf(b.t)||a.t.localeCompare(b.t,"ko",{numeric:true})).map(e=>{
    const areas=REG_AREAS.filter(a=>["국어 영역","수학 영역","영어 영역"].includes(a)||e.areas.has(a));
    const rows=areas.map(area=>({area,paper:fileState(e.paper,area),answer:fileState(e.answer,area),audio:area==="영어 영역"?fileState(e.audio,area):{state:"등록 대상 외",detail:""},key:keyState(e,area),cut:cutState(e,area)}));
    const agg=col=>{const vs=rows.map(r=>r[col].state).filter(s=>s!=="등록 대상 외");if(!vs.length)return "등록 대상 외";if(vs.every(s=>s==="등록됨"))return "전부 등록됨";if(vs.every(s=>s==="미등록"))return "전부 미등록";if(vs.some(s=>s==="미등록"||s==="일부 미등록"))return "일부 미등록";return "확인 불가"};
    const cols={paper:agg("paper"),answer:agg("answer"),audio:agg("audio"),key:agg("key"),cut:agg("cut")};
    const overall=Object.values(cols).every(s=>s==="전부 등록됨"||s==="등록 대상 외")?"전부 등록됨":Object.values(cols).some(s=>s==="일부 미등록"||s==="전부 미등록")?"일부 미등록":"확인 불가";
    return {...e,title:`${e.y}학년도 고등학교 ${e.g}학년 ${e.t}`,rows,cols,overall};
  });
  return {list,unclassifiedFiles};
}
function fileNameIssuesOf(files){
  /* 파일명이 정해진 양식과 완전히 일치할 때에만 대조한다. 양식에서 벗어난 파일명은 판정하지 않으므로 오탐이 생기지 않는다. */
  const re=/^(\d{4})학년도 고등학교 ([123])학년 (\d{1,2}월 (?:전국연합학력평가|대학수학능력시험 모의평가|대학수학능력시험)) (문제지|정답 및 해설|듣기평가 음원)_ (국어 영역|수학 영역|영어 영역|사회탐구 영역|과학탐구 영역)\.(?:pdf|mp3|hwp|hwpx|zip)$/i;
  const out=[];
  (files||[]).forEach(f=>{
    const m=re.exec(String(f.name||"").trim());
    if(!m)return;
    const diffs=[];
    const cmp=(label,nameVal,classVal)=>{if(String(nameVal)!==String(classVal||""))diffs.push(`${label} — 파일명: ${nameVal}, 분류: ${classVal||"확인 불가"}`)};
    cmp("학년도",`${m[1]}학년도`,`${f.academic_year}학년도`);
    cmp("학년",`고등학교 ${m[2]}학년`,`고등학교 ${f.school_grade}학년`);
    cmp("시험 종류",m[3],f.exam_type);
    cmp("자료 종류",m[4],f.category);
    cmp("영역",m[5],f.area_label);
    if(diffs.length)out.push({name:f.name,path:f.path,diffs,title:`${f.academic_year}학년도 고등학교 ${f.school_grade}학년 ${f.exam_type} / ${f.area_label} / ${f.category}`});
  });
  return out.sort((a,b)=>a.title.localeCompare(b.title,"ko",{numeric:true})||a.name.localeCompare(b.name,"ko",{numeric:true}));
}
async function loadRegistrationStatus(){
  const box=$("registrationStatus");
  if(!box)return;
  let files=null,filesKnown=true;
  try{
    const cached=window.__examFilesCache;
    const d=cached&&Date.now()-cached.at<60000?cached.data:await call("list_exam_files");
    if(!cached||d!==cached.data)window.__examFilesCache={at:Date.now(),data:d};
    files=d.files||[];
  }catch(e){filesKnown=false}
  if(!$("registrationStatus"))return;
  const {list,unclassifiedFiles}=regStatusOf(files,filesKnown);
  const nameIssues=filesKnown?fileNameIssuesOf(files):[];
  window.__fileNameIssueCount=nameIssues.length;
  const dot=document.querySelector('[data-view="todo"] .nd');
  if(dot&&nameIssues.length)dot.classList.add("on");
  const stateHtml=s=>`<span class="reg-state ${s==="등록됨"||s==="전부 등록됨"?"is-ok":s==="미등록"||s==="전부 미등록"?"is-missing":s==="일부 미등록"?"is-missing":"is-muted"}">${esc(s)}</span>`;
  const cell=c=>`<span class="reg-cell">${stateHtml(c.state)}${c.detail?`<small class="reg-detail">; ${esc(c.detail)}</small>`:""}</span>`;
  const regList=list.filter(e=>!e.title.startsWith("2022학년도"));const doneCount=regList.filter(e=>e.overall==="전부 등록됨").length;
  const partCount=regList.filter(e=>e.overall==="일부 미등록").length;
  const renderList=onlyPart=>{
    const shown=onlyPart?regList.filter(e=>e.overall!=="전부 등록됨"):regList;
    return shown.length?shown.map(e=>`<details class="reg-exam"><summary><span class="reg-exam-title">${esc(e.title)}</span><span class="reg-summary">${stateHtml(e.overall)}<span>문제지 ${stateHtml(e.cols.paper)}</span><span>정답 및 해설 ${stateHtml(e.cols.answer)}</span><span>듣기평가 음원 ${stateHtml(e.cols.audio)}</span><span>정답 및 배점 ${stateHtml(e.cols.key)}</span><span>등급컷 ${stateHtml(e.cols.cut)}</span></span></summary><div class="tablewrap"><table class="table reg-table"><thead><tr><th>영역</th><th>문제지</th><th>정답 및 해설</th><th>듣기평가 음원</th><th>정답 및 배점</th><th>등급컷</th></tr></thead><tbody>${e.rows.map(r=>`<tr><td>${esc(r.area)}</td><td>${cell(r.paper)}</td><td>${cell(r.answer)}</td><td>${cell(r.audio)}</td><td>${cell(r.key)}</td><td>${cell(r.cut)}</td></tr>`).join("")}</tbody></table></div></details>`).join(""):'<div class="empty">표시할 시험이 없습니다.</div>';
  };
  box.innerHTML=`
  ${nameIssues.length?`<div class="reg-name-issues"><h3>파일명과 분류가 다른 파일</h3><p class="reg-note">파일명이 정해진 양식과 일치하는 파일만 대조하였으며, 아래 파일은 파일명에 적힌 내용과 실제 분류가 서로 다릅니다. 파일 관리에서 분류를 확인하여 주시기 바랍니다.</p><div class="ak-list todo-list">${nameIssues.map(x=>`<div class="ak-card"><div><strong><span class="ak-badge red">분류 대조</span>${esc(x.name)}</strong><span class="muted">${esc(x.diffs.join(" / "))}.</span></div><div class="row-actions"><button class="btn quiet small" data-reg-files>파일 관리 열기</button></div></div>`).join("")}</div></div>`:""}
  <div class="reg-head"><h3>자료 등록 상태</h3><label class="reg-filter"><input type="checkbox" id="regOnlyPart"> 전부 등록되지 않은 시험만 보기</label></div>
  <p class="reg-note">시스템에 등록된 자료에서 확인되는 시험 ${regList.length}개를 대상으로 하였으며, 전부 등록된 시험은 ${doneCount}개, 일부 미등록인 시험은 ${partCount}개입니다.<br>국어, 수학, 영어 영역을 기본으로 판정하며, 탐구 영역은 이미 등록된 자료가 있는 영역만 판정합니다.<br>고등학교 2학년 탐구 영역 등급컷은 과목마다 기준이 달라 단일 기준으로 판정하지 않으며, 2024학년도까지의 고등학교 1학년 탐구 영역은 절대평가 고정 기준을 적용합니다.<br>듣기평가 음원은 영어 영역만 등록 대상으로 보고, 영어 영역 등급 기준은 절대평가 고정 기준을 적용하므로 등록 대상으로 보지 않습니다.<br>고등학교 3학년 국어와 수학은 선택과목이 모두 갖추어져야 등록된 것으로 판정합니다.<br>2022학년도 시험은 예외로 판정 대상에서 제외합니다.${filesKnown?"":"<br>파일 목록을 불러오지 못하여 문제지, 정답 및 해설, 듣기평가 음원 항목은 확인 불가로 표시합니다."}</p>
  <div id="regList">${renderList(false)}</div>`;
  const chk=$("regOnlyPart");
  if(chk)chk.onchange=()=>{const el=$("regList");if(el)el.innerHTML=renderList(chk.checked)};
  box.querySelectorAll("[data-reg-files]").forEach(b=>b.onclick=()=>render("files"));
}
