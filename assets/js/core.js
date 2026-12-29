const $=id=>document.getElementById(id);let adminToken="";let adminView="operations";
const ADMIN_SESSION_KEY="actualChallengeAdminSession";
function paintAdminNav(){const b=document.querySelector('[data-view="admins"]');if(b)b.classList.toggle("hidden",window.__adminCanManage===false);if(window.__adminCanManage===false&&adminView==="admins")adminView="operations"}
function paintAdminName(){paintAdminNav();const nameTag=$("adminNameTag");nameTag.textContent="";if(window.__adminName){const strong=document.createElement("strong");strong.textContent=window.__adminName;const honorific=document.createElement("span");honorific.textContent="님";nameTag.append(strong,honorific)}}
function saveAdminSession(activeAt){try{if(!adminToken){localStorage.removeItem(ADMIN_SESSION_KEY);return}localStorage.setItem(ADMIN_SESSION_KEY,JSON.stringify({token:adminToken,name:window.__adminName||"",perm:window.__adminPerm||"full",canManage:window.__adminCanManage!==false,view:adminView,lastActive:Number(activeAt)||Date.now()}))}catch(e){}}
function clearAdminSessionStorage(){try{localStorage.removeItem(ADMIN_SESSION_KEY)}catch(e){}}
function restoreAdminSession(){try{const raw=localStorage.getItem(ADMIN_SESSION_KEY);if(!raw)return false;const s=JSON.parse(raw);if(!s||!s.token||Date.now()-(Number(s.lastActive)||0)>20*60*1000){clearAdminSessionStorage();return false}adminToken=String(s.token);window.__adminName=String(s.name||"").trim();window.__adminPerm=s.perm||"full";window.__adminCanManage=s.canManage!==false;paintAdminNav();adminView=["operations","students","preview","publish","scores","stats","cutoffs","answers","files","audit","access","todo","admins"].includes(s.view)?s.view:"operations";paintAdminNav();paintAdminName();$("studentApp").classList.add("hidden");admin.classList.remove("hidden");return true}catch(e){clearAdminSessionStorage();return false}}
const admin=$("adminApp"),content=$("adminContent"),adminMsg=$("adminMessage");let students=[],scores=[],cutoffs=[],cutoffExtras={},answerKeys=[],nationalStats=[];
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
let toastTimer;function say(message,type=""){clearTimeout(toastTimer);adminMsg.textContent=message||"";adminMsg.className="admin-msg toast"+(type?" "+type:"");if(message){requestAnimationFrame(()=>adminMsg.classList.add("show"));toastTimer=setTimeout(()=>{adminMsg.classList.remove("show");setTimeout(()=>{if(!adminMsg.classList.contains("show"))adminMsg.textContent=""},220)},3600)}}
function animateLoginEntry(el){if(!el)return;el.classList.remove("login-enter");void el.offsetWidth;el.classList.add("login-enter");setTimeout(()=>el.classList.remove("login-enter"),500)}
function showLogin(){document.body.classList.remove("stu-on");activeResultData=null;["resultMeta","resultSummary","scoreList","cutoffList","resultFiles"].forEach(id=>{const el=$(id);if(el)el.innerHTML=""});$("loginView").classList.remove("hidden");$("studentResultsView").classList.add("hidden");$("studentCode").value="";$("birthdate").value="";$("message").textContent="";$("message").className="message";$("studentCode").focus()}
$("studentLogout").onclick=()=>logoutWithNotice(showLogin);
$("lookupForm").addEventListener("submit",async e=>{
 e.preventDefault();const code=$("studentCode").value.trim().toUpperCase(),birth=$("birthdate").value.trim(),msg=$("message");msg.className="message";msg.textContent="";
 if(!/^[A-Z0-9]{6}$/.test(code)){msg.textContent="코드는 영문 및 숫자 6자리로 입력하여 주시기 바랍니다.";msg.classList.add("error");return}
 if(!/^\d{8}$/.test(birth)){msg.textContent="생년월일은 숫자 8자리로 입력하여 주시기 바랍니다.";msg.classList.add("error");return}
 $("lookupButton").disabled=true;msg.innerHTML='확인 중입니다<span class="loading-dots" aria-label="진행 중입니다"><i>.</i><i>.</i><i>.</i></span>';
 try{
   if(code.startsWith("M")){
     const r=await fetch(ADMIN_URL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"lookup_student",student_code:code,birthdate:birth})});
     const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"개인식별코드 또는 생년월일을 확인하여 주시기 바랍니다.");renderStudentResults(d);return;
   }
   const r=await fetch(ADMIN_URL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"admin_login",admin_code:code,birthdate:birth})});
   const d=await r.json().catch(()=>({}));if(r.status===429)throw Error(d.error||"인증 시도가 많습니다. 잠시 후 다시 시도하여 주시기 바랍니다.");if(!r.ok||!d.token)throw Error(d.error||"개인식별코드 또는 생년월일이 올바르지 않습니다.");
   adminToken=d.token;call("record_changes",{releases:CHANGELOG}).catch(()=>{});window.__adminName=String(d.admin_name||"").trim();paintAdminName();window.__adminLastLogin=d.last_login_at||"";window.__adminPerm=d.permission||"full";window.__adminCanManage=d.can_manage!==false;paintAdminNav();adminView="operations";saveAdminSession();$("studentApp").classList.add("hidden");admin.classList.remove("hidden");animateLoginEntry(admin);await render("operations");runAnswerReview();
 }catch(err){msg.textContent=err.message||"확인에 실패했습니다. 잠시 후 다시 시도하여 주시기 바랍니다.";msg.classList.add("error");}
 finally{$("lookupButton").disabled=false;}
});
const validScore=(v,max)=>Number.isFinite(v)&&v>=0&&v<=max&&Math.abs(v*10-Math.round(v*10))<1e-6;
function busyButton(btn,text){if(!btn)return()=>{};const old=btn.innerHTML;btn.disabled=true;btn.classList.add("is-busy");btn.innerHTML=`<span class="busy">${esc(text)}<i></i><i></i><i></i></span>`;return()=>{btn.disabled=false;btn.classList.remove("is-busy");btn.innerHTML=old}}
const loadingHtml=text=>`<div class="skel-wrap" role="status" aria-live="polite" aria-label="${esc(text)}"><div class="skel skel-lg"></div><div class="skel skel-md"></div><div class="skel skel-sm"></div></div>`;
const dotsHtml='<span class="loading-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>';

function confirmDialog(message){return new Promise(resolve=>{const overlay=document.createElement("div");overlay.className="confirm-overlay";overlay.innerHTML=`<div class="confirm-box" role="alertdialog" aria-modal="true"><p class="confirm-text"></p><div class="confirm-actions"><button type="button" class="btn quiet" data-confirm-no>취소</button><button type="button" class="btn primary" data-confirm-yes>확인</button></div></div>`;overlay.querySelector(".confirm-text").textContent=message;document.body.appendChild(overlay);const done=v=>{overlay.remove();document.removeEventListener("keydown",onKey);resolve(v)};const onKey=e=>{if(e.key==="Escape")done(false);if(e.key==="Enter")done(true)};document.addEventListener("keydown",onKey);overlay.querySelector("[data-confirm-yes]").onclick=()=>done(true);overlay.querySelector("[data-confirm-no]").onclick=()=>done(false);overlay.addEventListener("click",e=>{if(e.target===overlay)done(false)});overlay.querySelector("[data-confirm-yes]").focus()})}
