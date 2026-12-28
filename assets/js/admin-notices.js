/* 공지 관리: 등록한 공지는 학생 화면 상단에 표시됩니다. */
function noticesView(){
  const rows=window.__notices||[];
  content.innerHTML=`<div class="admin-title"><h2>공지 관리</h2><p class="muted">게시 중인 공지는 학생이 성적을 조회할 때 화면 상단에 표시됩니다.</p></div>
  <form id="noticeForm" class="formbox"><input type="hidden" id="noticeId">
  <div class="field"><label for="noticeTitle">공지 제목</label><input id="noticeTitle" maxlength="80" required placeholder="공지 제목을 입력하여 주시기 바랍니다"></div>
  <div class="field"><label for="noticeBody">공지 내용</label><textarea id="noticeBody" rows="4" maxlength="1000" required placeholder="공지 내용을 입력하여 주시기 바랍니다"></textarea></div>
  <label class="audit-important-toggle"><input type="checkbox" id="noticeActive" checked> 학생 화면에 게시</label>
  <div class="actions"><button class="btn primary" id="noticeSave">공지 등록</button><button type="button" class="btn quiet hidden" id="noticeCancel">수정 취소</button></div></form>
  <div id="noticeList">${rows.length?`<div class="tablewrap"><table class="table"><thead><tr><th>제목</th><th>내용</th><th>상태</th><th>수정 일시</th><th>관리</th></tr></thead><tbody>
  ${rows.map(n=>`<tr><td><strong>${esc(n.title)}</strong></td><td>${esc(n.body)}</td><td>${n.active?"게시 중":"내림"}</td><td>${esc(new Date(n.updated_at).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}))}</td>
  <td><div class="row-actions"><button class="btn quiet small" data-notice-edit="${esc(n.id)}">수정</button><button class="btn quiet small" data-notice-toggle="${esc(n.id)}">${n.active?"내리기":"다시 게시"}</button><button class="btn danger small" data-notice-delete="${esc(n.id)}">삭제</button></div></td></tr>`).join("")}
  </tbody></table></div>`:'<div class="empty">등록된 공지가 없습니다.</div>'}</div>`;
  const reset=()=>{$("noticeForm").reset();$("noticeId").value="";$("noticeActive").checked=true;$("noticeSave").textContent="공지 등록";$("noticeCancel").classList.add("hidden")};
  $("noticeCancel").onclick=reset;
  $("noticeForm").onsubmit=async e=>{e.preventDefault();try{await call("save_notice",{id:$("noticeId").value||null,title:$("noticeTitle").value,body:$("noticeBody").value,active:$("noticeActive").checked});say("공지를 저장했습니다.","success");await render("notices")}catch(err){say(err.message,"error")}};
  $("noticeList").onclick=async e=>{
    const ed=e.target.closest("[data-notice-edit]"),tg=e.target.closest("[data-notice-toggle]"),del=e.target.closest("[data-notice-delete]");
    const find=id=>rows.find(n=>String(n.id)===String(id));
    if(ed){const n=find(ed.dataset.noticeEdit);if(!n)return;$("noticeId").value=n.id;$("noticeTitle").value=n.title;$("noticeBody").value=n.body;$("noticeActive").checked=!!n.active;$("noticeSave").textContent="수정 내용 저장";$("noticeCancel").classList.remove("hidden");$("noticeTitle").focus();return}
    if(tg){const n=find(tg.dataset.noticeToggle);if(!n)return;try{await call("save_notice",{id:n.id,title:n.title,body:n.body,active:!n.active});say(n.active?"공지를 내렸습니다.":"공지를 다시 게시했습니다.","success");await render("notices")}catch(err){say(err.message,"error")}return}
    if(del){const n=find(del.dataset.noticeDelete);if(!confirm(`"${n?n.title:""}" 공지를 삭제하시겠습니까?`))return;try{await call("delete_notice",{id:del.dataset.noticeDelete});say("공지를 삭제했습니다.","success");await render("notices")}catch(err){say(err.message,"error")}}
  };
}
