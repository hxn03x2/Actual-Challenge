/* 학년도 선택지는 현재 날짜(한국 표준시)를 기준으로 다음 학년도까지 자동으로 준비한다.
   학년도는 3월에 시작하므로 3월부터 12월까지는 이듬해 학년도까지, 1월과 2월에는 그해 학년도까지 표시한다.
   예: 2026년 12월에는 2027학년도까지, 2027년 3월부터는 2028학년도까지 표시된다. */
function academicYears(){
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Seoul",year:"numeric",month:"numeric"}).formatToParts(new Date()).map(x=>[x.type,Number(x.value)]));
  const last=parts.month>=3?parts.year+1:parts.year;
  const years=[];
  for(let y=2022;y<=Math.max(2027,last);y++)years.push(y);
  return years;
}
const CUTOFF_VARIANTS={"국어 영역":["화법과 작문","언어와 매체"],"수학 영역":["확률과 통계","미적분","기하"]};
function parseCutoffArea(area){const raw=String(area||"").trim();const m=raw.match(/^(국어 영역|수학 영역)\((.+)\)$/);if(m&&CUTOFF_VARIANTS[m[1]].includes(m[2]))return{area:m[1],variant:m[2]};return{area:raw,variant:""}}
function cutoffVariantRequired(year,grade,area){return !!CUTOFF_VARIANTS[area]&&String(grade)==="3"&&Number(year)>=2022&&Number(year)<=2027}
function cutoffAreaLabel(row){const p=resultParts(row);return p.variant?`${p.area} / ${p.variant}`:p.area}
/* 구조화 컬럼(academic_year, school_grade, exam_type, exam_date, area)만 읽는다.
   학년도, 시험 종류, 영역 중 하나라도 비어 있으면 "기타 시험"으로 표시하고, 점검 항목에 수동 확인 필요로 남는다. */
function resultParts(row){
  if(row&&row.academic_year!=null&&String(row.academic_year)!==""&&row.exam_type&&row.area){
    const year=String(row.academic_year),schoolGrade=row.school_grade==null?"":String(row.school_grade),event=String(row.exam_type);
    const dates=String(row.exam_date||"").match(/\d{4}-\d{2}-\d{2}/g)||[];
    const date=dates[0]||"",dateEnd=dates.length>1&&dates[1]!==dates[0]?dates[1]:"",parsedArea=parseCutoffArea(row.area),area=parsedArea.area,variant=String(row.variant||parsedArea.variant||"");
    const title=schoolGrade?`${year}학년도 고등학교 ${schoolGrade}학년 ${event}`:`${year}학년도 ${event}`;
    return {exam:title+(date?` (응시일 ${date}${dateEnd?` ~ ${dateEnd}`:""})`:""),year,schoolGrade,event,date,dateEnd,area,variant};
  }
  return {exam:"기타 시험",year:row&&row.academic_year!=null?String(row.academic_year):"",schoolGrade:row&&row.school_grade!=null?String(row.school_grade):"",event:"기타 시험",date:row&&row.exam_date?String(row.exam_date).slice(0,10):"",dateEnd:"",area:row&&row.area?parseCutoffArea(row.area).area:"",variant:row?String(row.variant||parseCutoffArea(row.area).variant||""):""};
}
/* 표시 문자열은 구조화 필드에서 생성한다. 기존 표시 형식과 동일하다. */
function displayLabelOf(row){const p=resultParts(row);const area=p.variant?`${p.area} / ${p.variant}`:p.area;return p.event==="기타 시험"?(p.area?`기타 시험 / ${area}`:"기타 시험"):`${p.exam} / ${area}`}
function metaMissing(row,requireDate){if(!row||row.academic_year==null||String(row.academic_year)===""||row.school_grade==null||String(row.school_grade)===""||!row.exam_type||!row.area)return true;if(requireDate&&!row.exam_date)return true;return false}
let activeResultData=null;
/* 시험 단위 키: 응시 일자와 무관하게 학년도, 학년, 시험 종류, 영역으로 식별한다. (등급 기준 및 시험 자료) */
function examKeyOf(row){const p=resultParts(row);return `${p.year}|${p.schoolGrade||""}|${p.event}|${p.area}${p.variant?`|${p.variant}`:""}`}
/* 응시 회차 판정: 같은 시험의 응시 일자를 최초 일자로부터 7일 이내로 묶는다. (서버와 동일한 규칙) */
const SITTING_SPAN_DAYS=7;
const dayNumOf=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||"")?Date.parse(d+"T00:00:00Z")/864e5:NaN;
/* 같은 시험 및 영역이고 응시 일자가 7일 이내이면 같은 응시 회차로 본다. (성적 중복 판정) */
function sameSittingRows(a,b){const x=resultParts(a),y=resultParts(b);if(x.event==="기타 시험"||y.event==="기타 시험")return false;if(x.year!==y.year||(x.schoolGrade||"")!==(y.schoolGrade||"")||x.event!==y.event||x.area!==y.area)return false;const dx=dayNumOf(x.date),dy=dayNumOf(y.date);if(!Number.isFinite(dx)||!Number.isFinite(dy))return x.date===y.date;return Math.abs(dx-dy)<=SITTING_SPAN_DAYS}
/* 주어진 성적 행 목록으로 회차 정보를 계산하는 함수를 만든다. 반환 함수: 행 → {key,title,start,end,label,area} */
function sittingInfo(rows){const by=new Map();rows.forEach(row=>{const p=resultParts(row);const n=dayNumOf(p.date);if(!Number.isFinite(n))return;const k=`${p.year}|${p.schoolGrade||""}|${p.event}`;if(!by.has(k))by.set(k,new Set());by.get(k).add(n)});const starts=new Map();by.forEach((set,k)=>{const m=new Map();let st=-Infinity;[...set].sort((a,b)=>a-b).forEach(n=>{if(n-st>SITTING_SPAN_DAYS)st=n;m.set(n,st)});starts.set(k,m)});const keyOf=row=>{const p=resultParts(row);const n=dayNumOf(p.date);const st=Number.isFinite(n)?starts.get(`${p.year}|${p.schoolGrade||""}|${p.event}`)?.get(n):undefined;return `${p.year}|${p.schoolGrade||""}|${p.event}|${st===undefined?"":st}`};const range=new Map();rows.forEach(row=>{const p=resultParts(row);if(!p.date)return;const k=keyOf(row);const r=range.get(k)||{min:p.date,max:p.date};if(p.date<r.min)r.min=p.date;if(p.date>r.max)r.max=p.date;range.set(k,r)});const cache=new Map();return row=>{let hit=cache.get(row);if(hit)return hit;const p=resultParts(row);const key=keyOf(row);const r=range.get(key);const title=p.event==="기타 시험"?"기타 시험":(p.schoolGrade?`${p.year}학년도 고등학교 ${p.schoolGrade}학년 ${p.event}`:`${p.year}학년도 ${p.event}`);const start=r?r.min:"",end=r?r.max:"";hit={key,title,start,end,label:title+(start?` (응시일 ${start}${end&&end!==start?` ~ ${end}`:""})`:""),area:p.area};cache.set(row,hit);return hit}}
/* 같은 시험(학년도, 학년, 시험 종류)이면서 같은 영역인 응시 기록은, 응시 일자가 달라도 첫 응시일로부터 7일 이내이면 한 회차로 합친다. */
function areaSittingInfo(rows){const P=new Map();const part=row=>{let p=P.get(row);if(!p){p=resultParts(row);P.set(row,p)}return p};const base=row=>{const p=part(row);return `${p.year}|${p.schoolGrade||""}|${p.event}|${p.area}`};const by=new Map();rows.forEach(row=>{const n=dayNumOf(part(row).date);if(!Number.isFinite(n))return;const k=base(row);if(!by.has(k))by.set(k,new Set());by.get(k).add(n)});const starts=new Map();by.forEach((set,k)=>{const m=new Map();let st=-Infinity;[...set].sort((a,b)=>a-b).forEach(n=>{if(n-st>SITTING_SPAN_DAYS)st=n;m.set(n,st)});starts.set(k,m)});const keyOf=row=>{const n=dayNumOf(part(row).date);const st=Number.isFinite(n)?starts.get(base(row))?.get(n):undefined;return `${base(row)}|${st===undefined?"":st}`};const range=new Map();rows.forEach(row=>{const p=part(row);if(!p.date)return;const k=keyOf(row);const r=range.get(k)||{min:p.date,max:p.date};if(p.date<r.min)r.min=p.date;if(p.date>r.max)r.max=p.date;range.set(k,r)});const cache=new Map();return row=>{let hit=cache.get(row);if(hit)return hit;const p=part(row);const key=keyOf(row);const r=range.get(key);const title=p.event==="기타 시험"?"기타 시험":(p.schoolGrade?`${p.year}학년도 고등학교 ${p.schoolGrade}학년 ${p.event}`:`${p.year}학년도 ${p.event}`);const start=r?r.min:"",end=r?r.max:"";const span=start?`${start}${end&&end!==start?` ~ ${end}`:""}`:"";hit={key,exam:`${p.year}|${p.schoolGrade||""}|${p.event}`,title,start,end,span,area:p.area,label:`${title}${span?` (응시일 ${span})`:""}`};cache.set(row,hit);return hit}}
/* 같은 시험(학년도, 학년, 시험 종류)의 응시 기록을 첫 응시일로부터 7일 이내로 묶어 한 덩어리로 보여 준다. 영역별 합산은 영역 단위 회차(areaSittingInfo)로 한다. */
function examWeekGroups(all){const info=areaSittingInfo(all);const as=new Map();all.forEach(sc=>{const i=info(sc);if(!as.has(i.key))as.set(i.key,{info:i,items:[]});as.get(i.key).items.push(sc)});const byExam=new Map();[...as.values()].forEach(a=>{if(!byExam.has(a.info.exam))byExam.set(a.info.exam,[]);byExam.get(a.info.exam).push(a)});const out=[];byExam.forEach((arr,exam)=>{arr.sort((a,b)=>String(a.info.start).localeCompare(String(b.info.start))||areaRank(a.info.area)-areaRank(b.info.area));let cur=null;arr.forEach(a=>{const sn=dayNumOf(a.info.start);if(!cur||!Number.isFinite(sn)||!Number.isFinite(cur.n0)||sn-cur.n0>SITTING_SPAN_DAYS){cur={key:exam+"|"+(a.info.start||""),exam,title:a.info.title,start:a.info.start,end:a.info.end,n0:sn,areas:[]};out.push(cur)}if(a.info.start&&(!cur.start||a.info.start<cur.start))cur.start=a.info.start;if(a.info.end&&(!cur.end||a.info.end>cur.end))cur.end=a.info.end;cur.areas.push(a)})});out.forEach(g=>{g.span=g.start?`${g.start}${g.end&&g.end!==g.start?` ~ ${g.end}`:""}`:"";g.label=g.title+(g.span?` (응시일 ${g.span})`:"");g.areas.sort((a,b)=>areaRank(a.info.area)-areaRank(b.info.area)||String(a.info.start).localeCompare(String(b.info.start)))});return out.sort(sittingCmp)}
function shortDate(d){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(d||"");if(!m)return "";const w="일월화수목금토"[new Date(d+"T00:00:00Z").getUTCDay()];return `${Number(m[2])}/${Number(m[3])}(${w})`}
const sittingCmp=(a,b)=>{const f=t=>{const s=String(t.title);return [Number((s.match(/(\d{4})학년도/)||[])[1]||0),Number((s.match(/고등학교 (\d)학년/)||[])[1]||0),Number((s.match(/(\d+)월/)||[])[1]||99)]};const x=f(a),y=f(b);return x[0]-y[0]||x[1]-y[1]||x[2]-y[2]||String(a.start).localeCompare(String(b.start))||String(a.title).localeCompare(String(b.title),"ko",{numeric:true})};
function examGroupOf(row){return resultParts(row).exam}
const AREA_ORDER=["국어 영역","수학 영역","영어 영역","사회탐구 영역","과학탐구 영역"];
const CATEGORY_ORDER=["문제지","듣기평가 음원","정답 및 해설"];
const areaRank=a=>{const i=AREA_ORDER.indexOf(String(a||"").trim());return i<0?99:i};
const catRank=c=>{const i=CATEGORY_ORDER.indexOf(String(c||"").trim());return i<0?99:i};
/* 학년도, 시험 종류에 맞는 응시 일자의 연도와 월을 계산한다. (학평은 학년도와 같은 해, 모의평가와 수능은 전년도) */
function examYearMonth(year,type){const y=Number(year),m=Number((String(type||"").match(/^(\d+)월/)||[])[1]);if(!y||!m)return null;return {y:/모의평가|수학능력시험/.test(type)?y-1:y,m}}
/* 학년도, 시험 종류를 선택하면 응시 일자의 연도와 월만 자동으로 이동한다. 일(日)은 비어 있으면 1일로 채우고 확인을 요청한다. */
function bindExamDate(yearEl,typeEl,dateEl){const sync=()=>{const t=examYearMonth(yearEl.value,typeEl.value);if(!t)return;const cur=/^(\d{4})-(\d{2})-(\d{2})$/.exec(dateEl.value||"");const last=new Date(t.y,t.m,0).getDate();const day=cur?Math.min(Number(cur[3]),last):1;const next=`${t.y}-${String(t.m).padStart(2,"0")}-${String(day).padStart(2,"0")}`;if(dateEl.value===next)return;const wasAuto=!cur||dateEl.dataset.auto==="1";dateEl.value=next;if(wasAuto){dateEl.dataset.auto="1";dateEl.dataset.autoValue=next}};yearEl.addEventListener("change",sync);typeEl.addEventListener("change",sync);dateEl.addEventListener("input",()=>{delete dateEl.dataset.auto;delete dateEl.dataset.autoValue});return sync}
async function confirmAutoDate(dateEl){if(dateEl&&dateEl.dataset.auto==="1"&&dateEl.value&&dateEl.value===dateEl.dataset.autoValue){if(!await confirmDialog(`응시 일자가 ${dateEl.value}(으)로 자동 입력되어 있습니다. 이 날짜가 맞습니까?\n다른 날짜라면 취소를 선택한 뒤 일자를 수정하여 주시기 바랍니다.`))return false;delete dateEl.dataset.auto;delete dateEl.dataset.autoValue}return true}
let cutIdx=null,cutIdxSrc=null;
function cutIndex(){if(cutIdxSrc===cutoffs&&cutIdx)return cutIdx;const m=new Map();(cutoffs||[]).forEach(c=>{if(Number(c.grade)>8)return;const k=examKeyOf(c);if(!m.has(k))m.set(k,[]);m.get(k).push(c)});m.forEach(v=>v.sort((a,b)=>Number(a.grade)-Number(b.grade)));cutIdx=m;cutIdxSrc=cutoffs;return m}
/* 등급 기준 관리에 등록된 기준 원점수로 예상 등급을 계산한다. 기준이 없으면 "—"를 반환한다. */
const isAbsRow=sc=>!!sc&&(sc.absent===true||sc.score===null||sc.score===undefined||sc.score==="");
function expectedGrade(sc){const n=Number(sc.score);if(isAbsRow(sc)||!Number.isFinite(n))return "—";const p=resultParts(sc);if(p.area==="영어 영역"){const cuts=[90,80,70,60,50,40,30,20];const i=cuts.findIndex(c=>n>=c);return (i<0?9:i+1)+"등급"}const variant=String(sc.variant||sc.answers?.variant||"");if(cutoffVariantRequired(p.year,p.schoolGrade,p.area)&&!CUTOFF_VARIANTS[p.area].includes(variant))return "—";const cs=cutIndex().get(examKeyOf({...sc,variant}));if(!cs||!cs.length)return "—";const hit=cs.find(c=>n>=Number(c.min_score));return (hit?Number(hit.grade):9)+"등급"}
