/* ===== 관리자 일괄 입력: 표 붙여넣기(탭·쉼표 구분) 미리보기 후 등록 =====
   학생: 한 줄에 한 명. "생년월일"만 적으면 개인식별코드를 자동 생성하고,
         "개인식별코드, 생년월일" 순서로 적으면 그 코드를 사용한다.
   성적: 성적 관리 화면에서 고른 시험·영역 기준으로 한 줄에 한 명.
         "개인식별코드, 원점수" 또는 "개인식별코드, 미응시" 순서로 적는다. */
function bulkSplitLine(line){return String(line||"").split(/\t|,/).map(v=>v.trim())}
function bulkLines(text){return String(text||"").replace(/\r/g,"").split("\n").map((raw,i)=>({line:i+1,raw})).filter(x=>x.raw.trim()!=="")}
function bulkValidBirth(v){if(!/^\d{8}$/.test(v))return false;const y=+v.slice(0,4),m=+v.slice(4,6),d=+v.slice(6,8);const dt=new Date(Date.UTC(y,m-1,d));return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d}
function parseBulkStudents(text,existing,genCode){
  const rows=[];const seenCode=new Map(),seenBirth=new Map();
  const existCode=new Set((existing||[]).map(s=>String(s.student_code||"").toUpperCase()));
  const existBirth=new Set((existing||[]).map(s=>String(s.birthdate||"")));
  const usedForGen=(existing||[]).slice();
  for(const {line,raw} of bulkLines(text)){
    const cells=bulkSplitLine(raw).filter(v=>v!=="");
    let code="",birthdate="",errors=[],warnings=[];
    if(cells.length===1){birthdate=cells[0].replace(/\D/g,"")}
    else if(cells.length===2){code=cells[0].toUpperCase();birthdate=cells[1].replace(/\D/g,"")}
    else errors.push("열이 너무 많습니다. 생년월일만 적거나 개인식별코드와 생년월일을 적어 주시기 바랍니다.");
    if(!errors.length){
      if(code&&!/^M[A-Z0-9]{5}$/.test(code))errors.push("개인식별코드는 M으로 시작하는 영문과 숫자 6자리여야 합니다.");
      if(!bulkValidBirth(birthdate))errors.push("생년월일은 실제 날짜를 숫자 8자리(YYYYMMDD)로 적어 주시기 바랍니다.");
    }
    if(!errors.length&&!code){
      code=genCode?genCode(usedForGen):"";
      if(code)usedForGen.push({student_code:code});else errors.push("사용할 수 있는 개인식별코드를 만들지 못했습니다.");
    }
    if(code){
      if(existCode.has(code))errors.push("이미 등록된 개인식별코드입니다.");
      if(seenCode.has(code))errors.push(`${seenCode.get(code)}행과 개인식별코드가 같습니다.`);
      else seenCode.set(code,line);
    }
    if(birthdate){
      if(existBirth.has(birthdate))warnings.push("같은 생년월일의 학생이 이미 등록되어 있습니다.");
      if(seenBirth.has(birthdate))warnings.push(`${seenBirth.get(birthdate)}행과 생년월일이 같습니다.`);
      else seenBirth.set(birthdate,line);
    }
    rows.push({line,raw,code,birthdate,errors,warnings,include:!errors.length});
  }
  return rows;
}
function parseBulkScores(text,ctx){
  const rows=[];const seen=new Map();
  const byCode=new Map((ctx.students||[]).map(s=>[String(s.student_code||"").toUpperCase(),s]));
  for(const {line,raw} of bulkLines(text)){
    const cells=bulkSplitLine(raw);
    let code=(cells[0]||"").toUpperCase(),value=(cells[1]||"").trim(),errors=[],warnings=[];
    const student=byCode.get(code)||null;
    if(cells.length!==2)errors.push("개인식별코드와 원점수(또는 미응시)를 두 열로 적어 주시기 바랍니다.");
    if(!student)errors.push("등록되지 않은 개인식별코드입니다.");
    let score=null,absent=false;
    if(value==="미응시")absent=true;
    else{
      score=Number(value);
      if(value===""||!Number.isFinite(score)||score<0||score>ctx.maxScore||Math.abs(score*10-Math.round(score*10))>1e-6)
        errors.push(`원점수는 0점부터 ${ctx.maxScore}점 사이, 소수 첫째 자리까지 적어 주시기 바랍니다.`);
      else score=Math.round(score*10)/10;
    }
    if(code){
      if(seen.has(code))errors.push(`${seen.get(code)}행과 개인식별코드가 같습니다.`);
      else seen.set(code,line);
    }
    if(student&&ctx.meta&&(ctx.scores||[]).some(sc=>String(sc.student_id)===String(student.id)&&ctx.sameSitting(sc,ctx.meta)))
      errors.push("동일한 학생, 시험, 영역의 성적이 이미 등록되어 있습니다.");
    rows.push({line,raw,code,value,studentId:student?student.id:null,score,absent,errors,warnings,include:!errors.length});
  }
  return rows;
}
function bulkDownloadFailed(kind,failed){
  if(!failed.length)return;
  const cell=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
  const lines=[["행","입력 내용","실패 사유"].map(cell).join(",")].concat(failed.map(f=>[f.line,f.raw,f.reason].map(cell).join(",")));
  const blob=new Blob(["\ufeff"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);
  a.download=kind==="students"?"학생-일괄-등록-실패-행.csv":"성적-일괄-등록-실패-행.csv";
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function bulkFailedButtonHtml(id,count){return count?`<button type="button" class="btn quiet" id="${id}">실패한 ${count}행 표 파일로 내려받기</button>`:""}
function bulkStatusHtml(r){
  if(r.errors.length)return `<span class="bulk-err">${r.errors.map(esc).join("<br>")}</span>`;
  if(r.warnings.length)return `<span class="bulk-warn">${r.warnings.map(esc).join("<br>")}</span>`;
  return `<span class="bulk-ok">등록 가능</span>`;
}
function mountBulkStudents(){
  const form=$("sf");if(!form||$("bulkStudents"))return;
  form.insertAdjacentHTML("afterend",`<details class="bulk-box" id="bulkStudents"><summary>학생 일괄 등록</summary>
    <p class="field-note">한 줄에 한 명씩 붙여넣어 주시기 바랍니다. 생년월일만 적으면 개인식별코드를 자동으로 만들고, 개인식별코드와 생년월일을 탭 또는 쉼표로 나누어 적으면 그 코드를 사용합니다.</p>
    <textarea id="bulkStudentText" rows="6" placeholder="20090303&#10;M1A2B3, 20090512" aria-label="학생 일괄 입력"></textarea>
    <div class="actions"><button type="button" class="btn quiet" id="bulkStudentPreview">미리보기</button></div>
    <div id="bulkStudentResult"></div></details>`);
  let rows=[];
  const draw=()=>{
    const box=$("bulkStudentResult");if(!rows.length){box.innerHTML="";return}
    const ok=rows.filter(r=>r.include&&!r.errors.length).length;
    box.innerHTML=`<div class="bulk-sum">전체 ${rows.length}행, 등록 대상 ${ok}행, 오류 ${rows.filter(r=>r.errors.length).length}행</div>
    <div class="tablewrap"><table class="table bulk-table"><thead><tr><th>포함</th><th>행</th><th>개인식별코드</th><th>생년월일</th><th>상태</th></tr></thead>
    <tbody>${rows.map((r,i)=>`<tr class="${r.errors.length?"bulk-bad":""}"><td><input type="checkbox" data-bulk-inc="${i}" ${r.include?"checked":""} ${r.errors.length?"disabled":""} aria-label="${r.line}행 포함"></td><td>${r.line}</td>
    <td><input data-bulk-code="${i}" value="${esc(r.code)}" maxlength="6" autocomplete="off" aria-label="${r.line}행 개인식별코드"></td>
    <td><input data-bulk-birth="${i}" value="${esc(r.birthdate)}" maxlength="8" inputmode="numeric" autocomplete="off" aria-label="${r.line}행 생년월일"></td>
    <td>${bulkStatusHtml(r)}</td></tr>`).join("")}</tbody></table></div>
    <div class="actions"><button type="button" class="btn primary" id="bulkStudentSave" ${ok?"":"disabled"}>선택한 ${ok}명 등록</button>${bulkFailedButtonHtml("bulkStudentFailed",rows.filter(r=>r.errors.length).length)}</div>
    <p class="field-note">미리보기에서 개인식별코드와 생년월일을 고칠 수 있습니다. 고친 뒤에는 미리보기를 다시 눌러 상태를 확인하여 주시기 바랍니다.</p>`;
    box.querySelectorAll("[data-bulk-inc]").forEach(cb=>cb.onchange=()=>{rows[Number(cb.dataset.bulkInc)].include=cb.checked;draw()});
    const reparse=()=>{
      const text=rows.map(r=>{
        const i=rows.indexOf(r);
        const code=box.querySelector(`[data-bulk-code="${i}"]`).value.trim();
        const birth=box.querySelector(`[data-bulk-birth="${i}"]`).value.trim();
        return code?`${code}, ${birth}`:birth;
      }).join("\n");
      $("bulkStudentText").value=text;
      rows=parseBulkStudents(text,students,genStudentCode);draw();
    };
    $("bulkStudentPreview").onclick=reparse;
    const failedBtn=$("bulkStudentFailed");if(failedBtn)failedBtn.onclick=()=>bulkDownloadFailed("students",rows.filter(r=>r.errors.length).map(r=>({line:r.line,raw:r.raw,reason:r.errors.join(" ")})));
    const saveBtn=$("bulkStudentSave");
    if(saveBtn)saveBtn.onclick=async()=>{
      const targets=rows.filter(r=>r.include&&!r.errors.length);
      if(!targets.length)return;
      if(!confirm(`학생 ${targets.length}명을 일괄 등록하시겠습니까?`))return;
      saveBtn.disabled=true;let done=0;const failed=[];
      for(const r of targets){
        try{await call("save_student",{student:{id:null,student_code:r.code,birthdate:r.birthdate}});done++}
        catch(e){failed.push({line:r.line,raw:r.raw,code:r.code,reason:e.message})}
      }
      try{await call("bulk_result_log",{summary:`학생 일괄 등록: 대상 ${targets.length}명, 등록 ${done}명, 실패 ${failed.length}명${failed.length?" ("+failed.map(f=>f.line+"행 "+f.code+": "+f.reason).join(" / ").slice(0,300)+")":""}`})}catch(e){}
      say(failed.length?`학생 ${done}명을 등록하였고 ${failed.length}명은 등록하지 못했습니다.`:`학생 ${done}명을 일괄 등록했습니다.`,failed.length?"error":"success");
      if(failed.length){const box=$("bulkStudentResult");box.insertAdjacentHTML("beforeend",`<div class="actions">${bulkFailedButtonHtml("bulkStudentSaveFailed",failed.length)}<button type="button" class="btn quiet" id="bulkStudentRefresh">목록 새로고침</button></div>`);$("bulkStudentSaveFailed").onclick=()=>bulkDownloadFailed("students",failed);$("bulkStudentRefresh").onclick=()=>render("students");saveBtn.disabled=false}
      else await render("students");
    };
  };
  $("bulkStudentPreview").onclick=()=>{rows=parseBulkStudents($("bulkStudentText").value,students,genStudentCode);draw()};
}
function mountBulkScores(){
  const form=$("cf");if(!form||$("bulkScores"))return;
  form.insertAdjacentHTML("afterend",`<details class="bulk-box" id="bulkScores" open><summary>성적 일괄 등록</summary>
    <div class="grid2">${examFields("b")}</div>
    <p class="field-note">위에서 학년도, 학년, 시험 종류, 응시 일자, 영역을 먼저 골라 주시기 바랍니다. 한 줄에 한 명씩 개인식별코드와 원점수(또는 미응시)를 탭 또는 쉼표로 나누어 붙여넣어 주시기 바랍니다. 답안 채점이 필요한 성적은 단건 입력으로 등록하여 주시기 바랍니다.</p>
    <textarea id="bulkScoreText" rows="6" placeholder="M1A2B3, 88&#10;M4C5D6, 미응시" aria-label="성적 일괄 입력"></textarea>
    <div class="actions"><button type="button" class="btn quiet" id="bulkScorePreview">미리보기</button></div>
    <div id="bulkScoreResult"></div></details>`);
  $("bSchoolGrade").addEventListener("change",()=>updateExamOptions("b"));updateExamOptions("b");
  let rows=[],meta=null,label="";
  const ctxOf=()=>{
    const area=$("bArea").value;
    meta=examMetaFields($("bYear").value,$("bSchoolGrade").value,$("bType").value,$("bDate").value,area);
    label=displayLabelOf(meta);
    return {students,scores,meta,maxScore:["사회탐구 영역","과학탐구 영역"].includes(area)?50:100,sameSitting:sameSittingRows};
  };
  const draw=()=>{
    const box=$("bulkScoreResult");if(!rows.length){box.innerHTML="";return}
    const ok=rows.filter(r=>r.include&&!r.errors.length).length;
    box.innerHTML=`<div class="bulk-sum">${esc(label)} / 전체 ${rows.length}행, 등록 대상 ${ok}행, 오류 ${rows.filter(r=>r.errors.length).length}행</div>
    <div class="tablewrap"><table class="table bulk-table"><thead><tr><th>포함</th><th>행</th><th>개인식별코드</th><th>원점수</th><th>상태</th></tr></thead>
    <tbody>${rows.map((r,i)=>`<tr class="${r.errors.length?"bulk-bad":""}"><td><input type="checkbox" data-bulk-inc="${i}" ${r.include?"checked":""} ${r.errors.length?"disabled":""} aria-label="${r.line}행 포함"></td><td>${r.line}</td>
    <td><input data-bulk-code="${i}" value="${esc(r.code)}" maxlength="6" autocomplete="off" aria-label="${r.line}행 개인식별코드"></td>
    <td><input data-bulk-value="${i}" value="${esc(r.value)}" autocomplete="off" aria-label="${r.line}행 원점수"></td>
    <td>${bulkStatusHtml(r)}</td></tr>`).join("")}</tbody></table></div>
    <div class="actions"><button type="button" class="btn primary" id="bulkScoreSave" ${ok?"":"disabled"}>선택한 ${ok}건 등록</button>${bulkFailedButtonHtml("bulkScoreFailed",rows.filter(r=>r.errors.length).length)}</div>
    <p class="field-note">미리보기에서 개인식별코드와 원점수를 고칠 수 있습니다. 고친 뒤에는 미리보기를 다시 눌러 상태를 확인하여 주시기 바랍니다.</p>`;
    box.querySelectorAll("[data-bulk-inc]").forEach(cb=>cb.onchange=()=>{rows[Number(cb.dataset.bulkInc)].include=cb.checked;draw()});
    $("bulkScorePreview").onclick=()=>{
      try{
        const text=rows.map((r,i)=>`${box.querySelector(`[data-bulk-code="${i}"]`).value.trim()}, ${box.querySelector(`[data-bulk-value="${i}"]`).value.trim()}`).join("\n");
        $("bulkScoreText").value=text;rows=parseBulkScores(text,ctxOf());draw();
      }catch(e){say(e.message,"error")}
    };
    const failedBtn=$("bulkScoreFailed");if(failedBtn)failedBtn.onclick=()=>bulkDownloadFailed("scores",rows.filter(r=>r.errors.length).map(r=>({line:r.line,raw:r.raw,reason:r.errors.join(" ")})));
    const saveBtn=$("bulkScoreSave");
    if(saveBtn)saveBtn.onclick=async()=>{
      const targets=rows.filter(r=>r.include&&!r.errors.length);
      if(!targets.length)return;
      if(!confirm(`${label} 성적 ${targets.length}건을 일괄 등록하시겠습니까? 등록된 성적은 비공개 상태로 저장됩니다.`))return;
      saveBtn.disabled=true;let done=0;const failed=[];
      for(const r of targets){
        try{await call("save_score",{score:{id:null,student_id:r.studentId,...meta,score:r.absent?null:r.score,...(r.absent?{absent:true}:{})}});done++}
        catch(e){failed.push({line:r.line,raw:r.raw,code:r.code,reason:e.message})}
      }
      try{await call("bulk_result_log",{summary:`성적 일괄 등록: ${label} / 대상 ${targets.length}건, 등록 ${done}건, 실패 ${failed.length}건${failed.length?" ("+failed.map(f=>f.line+"행 "+f.code+": "+f.reason).join(" / ").slice(0,300)+")":""}`})}catch(e){}
      say(failed.length?`성적 ${done}건을 등록하였고 ${failed.length}건은 등록하지 못했습니다.`:`성적 ${done}건을 일괄 등록했습니다.`,failed.length?"error":"success");
      if(failed.length){const box=$("bulkScoreResult");box.insertAdjacentHTML("beforeend",`<div class="actions">${bulkFailedButtonHtml("bulkScoreSaveFailed",failed.length)}<button type="button" class="btn quiet" id="bulkScoreRefresh">목록 새로고침</button></div>`);$("bulkScoreSaveFailed").onclick=()=>bulkDownloadFailed("scores",failed);$("bulkScoreRefresh").onclick=()=>render("scores");saveBtn.disabled=false}
      else await render("scores");
    };
  };
  $("bulkScorePreview").onclick=()=>{
    try{rows=parseBulkScores($("bulkScoreText").value,ctxOf());draw()}
    catch(e){say("시험 정보를 먼저 골라 주시기 바랍니다. "+e.message,"error")}
  };
}
if(typeof document!=="undefined"){
  const bulkObserver=new MutationObserver(()=>{mountBulkStudents();mountBulkScores()});
  const startBulk=()=>{const c=document.getElementById("adminContent");if(c)bulkObserver.observe(c,{childList:true,subtree:true})};
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",startBulk);else startBulk();
}
