const $=id=>document.getElementById(id);let adminToken="";
const admin=$("adminApp"),content=$("adminContent"),adminMsg=$("adminMessage");let students=[],scores=[],cutoffs=[],cutoffExtras={},answerKeys=[],nationalStats=[];
function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
let toastTimer;function say(message,type=""){clearTimeout(toastTimer);adminMsg.textContent=message||"";adminMsg.className="admin-msg toast"+(type?" "+type:"");if(message){requestAnimationFrame(()=>adminMsg.classList.add("show"));toastTimer=setTimeout(()=>{adminMsg.classList.remove("show");setTimeout(()=>{if(!adminMsg.classList.contains("show"))adminMsg.textContent=""},220)},3600)}}
function showLogin(){document.body.classList.remove("stu-on");activeResultData=null;["resultMeta","resultSummary","scoreList","cutoffList","resultFiles"].forEach(id=>{const el=$(id);if(el)el.innerHTML=""});$("loginView").classList.remove("hidden");$("studentResultsView").classList.add("hidden");$("studentCode").value="";$("birthdate").value="";$("message").textContent="";$("message").className="message";$("studentCode").focus()}
$("studentLogout").onclick=()=>logoutWithNotice(showLogin);
$("lookupForm").addEventListener("submit",async e=>{
 e.preventDefault();const code=$("studentCode").value.trim().toUpperCase(),birth=$("birthdate").value.trim(),msg=$("message");msg.className="message";msg.textContent="";
 if(!/^[A-Z0-9]{6}$/.test(code)){msg.textContent="코드는 영문 및 숫자 6자리로 입력하여 주시기 바랍니다.";msg.classList.add("error");return}
 if(!/^\d{8}$/.test(birth)){msg.textContent="생년월일은 숫자 8자리로 입력하여 주시기 바랍니다.";msg.classList.add("error");return}
 $("lookupButton").disabled=true;msg.innerHTML='확인 중<span class="loading-dots" aria-label="진행 중"><i>.</i><i>.</i><i>.</i></span>';
 try{
   if(code.startsWith("M")){
     const r=await fetch(ADMIN_URL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"lookup_student",student_code:code,birthdate:birth})});
     const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"개인식별코드 또는 생년월일을 확인하여 주시기 바랍니다.");renderStudentResults(d);return;
   }
   const r=await fetch(ADMIN_URL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"admin_login",admin_code:code,birthdate:birth})});
   const d=await r.json().catch(()=>({}));if(r.status===429)throw Error(d.error||"인증 시도가 많습니다. 잠시 후 다시 시도하여 주시기 바랍니다.");if(!r.ok||!d.token)throw Error(d.error||"개인식별코드 또는 생년월일이 올바르지 않습니다.");
   adminToken=d.token;call("record_changes",{releases:CHANGELOG}).catch(()=>{});showAdminWelcome(d,code);$("studentApp").classList.add("hidden");admin.classList.remove("hidden");await render("students");runAnswerReview();
 }catch(err){msg.textContent=err.message||"확인에 실패했습니다. 잠시 후 다시 시도하여 주시기 바랍니다.";msg.classList.add("error");}
 finally{$("lookupButton").disabled=false;}
});
let welcomeTimer;function showAdminWelcome(data,code){clearTimeout(welcomeTimer);const name=String(data.admin_name||data.adminName||data.display_name||data.name||data.admin?.display_name||data.admin?.name||data.profile?.name||data.user?.name||"").trim();if(!name)return;const title=$("adminWelcomeTitle");title.textContent=`${name}님, 로그인이 완료되었습니다.`;const overlay=$("adminWelcome");overlay.classList.remove("hidden");welcomeTimer=setTimeout(()=>overlay.classList.add("hidden"),4800)}
const validScore=(v,max)=>Number.isFinite(v)&&v>=0&&v<=max&&Math.abs(v*10-Math.round(v*10))<1e-6;
function busyButton(btn,text){if(!btn)return()=>{};const old=btn.innerHTML;btn.disabled=true;btn.classList.add("is-busy");btn.innerHTML=`<span class="busy">${esc(text)}<i></i><i></i><i></i></span>`;return()=>{btn.disabled=false;btn.classList.remove("is-busy");btn.innerHTML=old}}
const loadingHtml=text=>`<div class="skel-wrap" role="status" aria-live="polite" aria-label="${esc(text)}"><div class="skel skel-lg"></div><div class="skel skel-md"></div><div class="skel skel-sm"></div></div>`;
const dotsHtml='<span class="loading-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>';
