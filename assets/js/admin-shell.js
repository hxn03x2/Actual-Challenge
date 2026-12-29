function fmt(v){const n=Number(v);return Number.isFinite(n)?n.toLocaleString("ko-KR",{maximumFractionDigits:1}):"—"}
function endAdminSession(){adminToken="";clearAdminSessionStorage();students=[];scores=[];cutoffs=[];answerKeys=[];try{issueRows=[]}catch(e){}content.innerHTML="";adminMsg.textContent="";adminMsg.classList.remove("show");admin.classList.add("hidden");$("studentApp").classList.remove("hidden");showLogin()}
function logoutWithNotice(done){const overlay=$("logoutOverlay");overlay.classList.remove("hidden");setTimeout(()=>{overlay.classList.add("hidden");done()},650)}
document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{if(toastTimer){clearTimeout(toastTimer);adminMsg.classList.remove("show");adminMsg.textContent=""}render(b.dataset.view)});function sendLogoutLog(auto){const tk=adminToken;if(!tk)return Promise.resolve();try{return fetch(ADMIN_URL,{method:"POST",keepalive:true,headers:{"Content-Type":"application/json","Authorization":"Bearer "+tk},body:JSON.stringify({action:"admin_logout",auto:!!auto})}).catch(()=>{})}catch(e){return Promise.resolve()}}
$("adminLogout").onclick=()=>{const p=sendLogoutLog(false);logoutWithNotice(()=>{Promise.race([p,new Promise(r=>setTimeout(r,900))]).then(endAdminSession)})};
/* 조작이 20분 동안 없으면 자동으로 로그아웃하고 작업 기록에 남긴다. (자료 점검 중에는 유지) */
const IDLE_LIMIT=20*60*1000,IDLE_WARN=18*60*1000;let lastActive=Date.now(),idleWarned=false,idleTok="";
["pointerdown","keydown","touchstart","scroll","wheel"].forEach(ev=>window.addEventListener(ev,()=>{lastActive=Date.now();idleWarned=false},{passive:true,capture:true}));
setInterval(()=>{if(adminToken)saveAdminSession(lastActive);if(!adminToken){idleTok="";hideIdleBanner();return}if(adminToken!==idleTok){idleTok=adminToken;lastActive=Date.now();idleWarned=false}if(reviewRunning)lastActive=Date.now();const idle=Date.now()-lastActive;if(idle>=IDLE_LIMIT){sendLogoutLog(true);endAdminSession();const lm=$("message");if(lm){lm.textContent="장시간 조작이 없어 자동으로 로그아웃되었습니다. 다시 로그인하여 주시기 바랍니다.";lm.className="message"}}else if(idle>=IDLE_WARN){showIdleBanner(Math.ceil((IDLE_LIMIT-idle)/1000))}else hideIdleBanner()},10000);
function printReport(mode){const target=mode==="pp-admin"?document.querySelector(".preview-frame"):$("studentResultsView");if(!target)return;document.getElementById("printSheet")?.remove();const sheet=document.createElement("div");sheet.id="printSheet";sheet.className="print-report";sheet.innerHTML=target.outerHTML;document.body.appendChild(sheet);document.body.classList.add("printing");/* 인쇄 미리보기에서 방향을 바꾸면 화면이 다시 그려지므로 인쇄용 화면을 지우지 않습니다. 화면에서는 보이지 않습니다. */setTimeout(()=>window.print(),50)}
window.addEventListener("beforeprint",()=>document.querySelectorAll("details").forEach(d=>d.open=true));
$("studentPrint").onclick=()=>printReport("pp-student");

function showIdleBanner(sec){let b=$("idleBanner");if(!b){b=document.createElement("div");b.id="idleBanner";b.className="idle-banner";b.innerHTML=`<span></span><button type="button" class="btn small primary">로그인 연장</button>`;document.body.appendChild(b);b.querySelector("button").onclick=()=>{lastActive=Date.now();idleWarned=false;hideIdleBanner();say("로그인이 연장되었습니다. 입력 중인 내용은 그대로 유지됩니다.","success")}}b.querySelector("span").textContent=`조작이 없어 ${Math.floor(sec/60)}분 ${String(sec%60).padStart(2,"0")}초 뒤 자동으로 로그아웃됩니다. 입력 중인 내용이 사라지지 않도록 연장하여 주시기 바랍니다.`;b.classList.remove("hidden")}
function hideIdleBanner(){const b=$("idleBanner");if(b)b.classList.add("hidden")}

async function adminsView(){
  content.innerHTML=`<div class="admin-title"><h2>관리자 관리</h2></div><div id="adminList">${loadingHtml("관리자 목록을 불러오는 중입니다")}</div>`;
  try{
    const d=await call("list_admins");
    const admins=d.admins||[];
    const actorTier=d.actor_tier||(d.can_manage===false?"none":"manage");
    const tierOptions=(sel,actor)=>[["super","관리자 계정 관리 총괄 권한 보유"],["manage","관리자 계정 관리 권한 보유"],["none","관리자 계정 관리 권한 미보유"]].filter(([v])=>actor==="super"||v==="none"||v===sel).map(([v,label])=>`<option value="${v}"${v===sel?" selected":""}>${label}</option>`).join("");
    const rowHtml=(a,editing)=>`<tr class="${a.tier==="super"?"admin-super-row":a.tier==="manage"?"admin-manage-row":"admin-none-row"}">${editing?`<td><input class="admin-edit-name" data-ref="${esc(a.ref)}" value="${esc(a.name||"")}" maxlength="30" aria-label="관리자 이름"></td><td><select class="admin-edit-tier" data-ref="${esc(a.ref)}" aria-label="관리자 권한">${tierOptions(a.tier,actorTier)}</select></td>`:`<td><strong>${esc(a.name||"이름 미등록")}</strong>${a.is_self?' <span class="muted">(본인)</span>':""}</td><td title="${esc(a.tier_label||"")}">${esc(a.tier_label||"")}</td>`}<td title="${esc(a.scope||"")}">${esc(a.scope||"")}</td><td>${a.editable?(editing?`<div class="row-actions edit-actions"><button class="btn quiet small" data-adminsave="${esc(a.ref)}">저장</button><button class="btn quiet small" data-admincancel="1">취소</button><button class="btn danger small" data-admindel="${esc(a.ref)}" data-name="${esc(a.name||"")}">삭제</button></div>`:`<div class="row-actions view-actions"><button class="btn quiet small" data-adminedit="${esc(a.ref)}">수정</button><button class="btn danger small" data-admindel="${esc(a.ref)}" data-name="${esc(a.name||"")}">삭제</button></div>`):'<span class="muted">수정 및 삭제 불가</span>'}</td></tr>`;
    const rows=admins.map(a=>rowHtml(a,false)).join("");
    const addForm=actorTier!=="none"?`<form id="adminAddForm" class="formbox admin-add-form"><div class="admin-add-head"><h3>관리자 추가</h3></div><div class="grid2"><div class="field"><label for="newAdminName">이름</label><input id="newAdminName" maxlength="30" autocomplete="off" required></div><div class="field"><label for="newAdminCode">개인식별코드</label><input id="newAdminCode" maxlength="6" autocomplete="off" class="identity-input" required></div><div class="field"><label for="newAdminBirth">생년월일</label><input id="newAdminBirth" maxlength="8" inputmode="numeric" placeholder="YYYYMMDD" autocomplete="off" class="identity-input" required></div><div class="field"><label for="newAdminTier">권한</label><select id="newAdminTier">${tierOptions("none",actorTier)}</select></div></div><div class="admin-add-btn-row"><button class="btn primary" id="adminAddBtn">관리자 추가</button></div></form>`:`<p class="operation-note">관리자 계정 관리 권한 미보유 계정으로는 관리자 계정을 관리할 수 없습니다.</p>`;
    $("adminList").innerHTML=`<div class="tablewrap"><table class="table admin-table"><thead><tr><th>이름</th><th>권한</th><th>관리자 계정 관리 범위</th><th>관리</th></tr></thead><tbody>${rows||'<tr><td colspan="4">등록된 관리자가 없습니다.</td></tr>'}</tbody></table></div>`+addForm;
    const form=$("adminAddForm");
    if(form)form.onsubmit=async e=>{e.preventDefault();const name=$("newAdminName").value.trim(),code=$("newAdminCode").value.trim().toUpperCase(),birthdate=$("newAdminBirth").value.trim(),tier=$("newAdminTier").value;
      if(!name){say("관리자 이름을 입력하여 주시기 바랍니다.","error");return}
      if(!/^[A-Z0-9]{6}$/.test(code)||code.startsWith("M")){say("개인식별코드는 M으로 시작하지 않는 영문 및 숫자 6자리로 입력하여 주시기 바랍니다.","error");return}
      if(!/^\d{8}$/.test(birthdate)){say("생년월일은 숫자 8자리로 입력하여 주시기 바랍니다.","error");return}
      const done=busyButton($("adminAddBtn"),"관리자 추가 중입니다");
      try{await call("add_admin",{name,code,birthdate,tier,can_manage:tier!=="none"});say("관리자를 추가했습니다.","success");adminsView()}catch(err){say(err.message,"error")}finally{done()}};
    $("adminList").onclick=async e=>{
      const edit=e.target.closest("[data-adminedit]"),cancel=e.target.closest("[data-admincancel]"),save=e.target.closest("[data-adminsave]"),del=e.target.closest("[data-admindel]");
      if(edit){const a=admins.find(x=>String(x.ref)===edit.dataset.adminedit);const tr=edit.closest("tr");if(a&&tr){tr.outerHTML=rowHtml(a,true);document.querySelector(`.admin-edit-name[data-ref="${CSS.escape(edit.dataset.adminedit)}"]`)?.focus()}return}
      if(cancel){adminsView();return}
      if(save){const ref=save.dataset.adminsave;const name=document.querySelector(`.admin-edit-name[data-ref="${CSS.escape(ref)}"]`)?.value.trim();const tier=document.querySelector(`.admin-edit-tier[data-ref="${CSS.escape(ref)}"]`)?.value;
        if(!name){say("관리자 이름을 입력하여 주시기 바랍니다.","error");return}
        const done=busyButton(save,"수정 중입니다");
        try{await call("update_admin",{ref,name,tier});say("관리자 계정을 수정했습니다.","success");adminsView()}catch(err){say(err.message,"error")}finally{done()}}
      if(del){if(!await confirmDialog(`${del.dataset.name} 관리자 계정을 삭제하시겠습니까?`))return;
        const done=busyButton(del,"삭제 중입니다");
        try{await call("delete_admin",{ref:del.dataset.admindel});say("관리자 계정을 삭제했습니다.","success");adminsView()}catch(err){say(err.message,"error")}finally{done()}}
    };
  }catch(e){$("adminList").innerHTML=`<div class="notice">관리자 목록을 불러오지 못했습니다.<br>${esc(e.message)}</div>`}
}
