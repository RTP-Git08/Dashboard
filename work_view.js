// ---------------------------------------------------------------- Work Digest: NSW Parliament
// Same page as the Daily Digest, switched from the masthead. Sitting calendar and Hansard come from Parliament's
// public API (via the engine); questions, orders for papers and member contacts are synced from the Parliament site.
let MODE=(/^\/work\/?$/.test(location.pathname)||/[?&]mode=work\b/.test(location.search))?'work':'daily';
const WLAYOUT=[{id:'election'},{id:'parl',nav:'Parliament'},{id:'qon',nav:'Questions'},{id:'ofp',nav:'Orders for Papers'},{id:'sitcal',nav:'Sitting days'},{id:'members',nav:'Members'}];
const curLayout=()=>MODE==='work'?WLAYOUT:LAYOUT.sections;
const PARL='https://www.parliament.nsw.gov.au';
const WPF={AAT:'Aboriginal Affairs and Treaty',GR:'Gaming and Racing',VET:'Veterans',MR:'Medical Research',CC:'Central Coast'};
const WPFS={AAT:'Aboriginal Affairs',GR:'Gaming & Racing',VET:'Veterans',MR:'Medical Research',CC:'Central Coast'};
// subjects that touch the five portfolios (orders for papers have no portfolio field)
const OFPKW=/aborig|first nations|treaty|closing the gap|land council|native title|gaming|racing|greyhound|harness|thoroughbred|wager|betting|bookmak|casino|poker|pokie|liquor|hospitality|registered club|\bclubs?\b|\bpubs?\b|veteran|anzac|medical research|central coast|gosford|wyong|tuggerah|the entrance|terrigal/i;
const CCSEATS=/^(Gosford|Terrigal|The Entrance|Wyong|Swansea)$/;
const sydYmd=(ms=Date.now())=>new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(ms));
const dnum=s=>Date.UTC(+s.slice(0,4),+s.slice(5,7)-1,+s.slice(8,10))/864e5;
const ddiff=(a,b)=>Math.round(dnum(a)-dnum(b));
const dfmt=(s,o)=>s?new Date(s+'T12:00:00Z').toLocaleDateString('en-AU',{timeZone:'UTC',...(o||{weekday:'short',day:'numeric',month:'short'})}):'';
const dlong=s=>dfmt(s,{weekday:'short',day:'2-digit',month:'long',year:'numeric'}).replace(',','');
const plur=(n,w)=>`${n} ${w}${n===1?'':'s'}`;
const agoTxt=ms=>{const m=Math.round((Date.now()-ms)/60000);return m<2?'just now':m<60?m+' min ago':m<1440?plur(Math.round(m/60),'hour')+' ago':plur(Math.round(m/1440),'day')+' ago'};
function dueTag(dd,today){if(!dd)return '';const n=ddiff(dd,today);
 return n<0?`<span class="wtag over">${plur(-n,'day')} overdue</span>`:n===0?'<span class="wtag over">Due today</span>':n<=7?`<span class="wtag soon">Due in ${plur(n,'day')}</span>`:`<span class="wtag">Due ${dfmt(dd,{day:'numeric',month:'short'})}</span>`}
const qonRows=q=>(q&&q.rows||[]).map(r=>({n:r[0],id:r[1],t:r[2],p:r[3],h:r[4],a:r[5],ad:r[6],st:r[7],dd:r[8]}));
const ofpRows=o=>(o&&o.rows||[]).map(r=>({id:r[0],s:r[1],a:r[2],od:r[3],dd:r[4],rc:r[5],mine:OFPKW.test(r[1])}));
const qlink=id=>`${PARL}/parliamentary-business/questions-answers-tracking-details?id=${+id}`;
const olink=id=>`${PARL}/parliamentary-business/tabled-papers-details?id=${+id}`;
const mlink=id=>`${PARL}/members-and-electorates/members-and-ministers/members-details?memberId=${+id}`;
const wSynced=(x,what)=>x&&x.at?`<p class="wfoot">${what} from the Parliament site · synced ${agoTxt(x.at)} · <a href="#more-parl">Sync</a></p>`:'';
const wNeed=what=>`<p class="wempty">No ${what} yet. Open the Parliament site and tap your <b>Sync Work Digest</b> bookmark. <a href="#more-parl">Set it up</a></p>`;
const wtabs=(name,tabs)=>`<div class="btabs wtabs" role="group" aria-label="${esc(name)}">${tabs.map((t,i)=>`<button type="button" data-wtab="${t[0]}" aria-pressed="${i===0}">${esc(t[1])}<span class="n">${t[2]}</span></button>`).join('')}</div>`;
const wpane=(k,first,html)=>`<div class="wpane" data-wpane="${k}"${first?'':' hidden'}>${html}</div>`;

// sitting calendar
const KLAB={BH:'Both Houses sitting',LA:'Assembly only',LC:'Council only',BE:'Budget Estimates',SBE:'Supplementary Budget Estimates',PH:'Public holiday',SH:'School holidays'};
function dayKind(v){if(!v)return '';const t=v.t||[],la=t.includes('LA'),lc=t.includes('LC');
 return t.includes('BH')||(la&&lc)?'BH':la?'LA':lc?'LC':t.includes('BE')?'BE':t.includes('SBE')?'SBE':t.includes('PH')?'PH':t.includes('SH')?'SH':''}
const sits=k=>k==='BH'||k==='LA'||k==='LC';
const nextSit=(cal,from)=>Object.keys(cal.days||{}).filter(k=>k>from&&sits(dayKind(cal.days[k]))).sort()[0]||null;
function monthGrid(cal,y,m,today){
 const first=Date.UTC(y,m,1),n=new Date(Date.UTC(y,m+1,0)).getUTCDate(),lead=(new Date(first).getUTCDay()+6)%7;
 let h=['M','T','W','T','F','S','S'].map(x=>`<span class="dh">${x}</span>`).join('')+'<span></span>'.repeat(lead);
 for(let d=1;d<=n;d++){const k=`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`,v=(cal.days||{})[k],c=dayKind(v);
  const tt=[dfmt(k,{weekday:'long',day:'numeric',month:'long'}),c?KLAB[c]+(v.hol?': '+v.hol:''):'',v&&v.reserve?'reserve day':'',v&&v.times||''].filter(Boolean).join(' · ');
  h+=`<span class="c${c?' k-'+c:''}${k<today?' past':''}${k===today?' today':''}${v&&v.reserve?' res':''}" title="${esc(tt)}">${d}</span>`}
 return `<div class="smon"><h4>${new Date(first).toLocaleDateString('en-AU',{timeZone:'UTC',month:'long',year:'numeric'})}</h4><div class="sgrid">${h}</div></div>`;
}
const slegend=()=>`<div class="slegend">${['BH','LA','LC','BE','SBE','PH','SH'].map(k=>`<span><i class="sk k-${k}"></i>${KLAB[k]}</span>`).join('')}</div>`;
function sitSummary(cal,y){const ks=Object.keys(cal.days||{}).filter(k=>k.startsWith(y+'-')),c=f=>ks.filter(k=>f(cal.days[k].t||[])).length;
 return `${c(t=>t.includes('LA')||t.includes('BH'))} Assembly · ${c(t=>t.includes('LC')||t.includes('BH'))} Council sitting days · ${c(t=>t.includes('BE')||t.includes('SBE'))} Budget Estimates days`}
function nextLine(cal,today){
 const tk=dayKind((cal.days||{})[today]),nx=nextSit(cal,today);
 if(sits(tk))return `<b>Sitting today</b> · ${KLAB[tk]}`;
 if(tk==='BE'||tk==='SBE')return `<b>${KLAB[tk]} today</b>`+(nx?` · next sitting ${dfmt(nx)}`:'');
 if(nx){const n=ddiff(nx,today);return `<b>Next sitting ${dfmt(nx,{weekday:'short',day:'numeric',month:'short',year:+nx.slice(0,4)!==+today.slice(0,4)?'numeric':undefined})}</b> · ${KLAB[dayKind(cal.days[nx])]} · ${n===1?'tomorrow':'in '+plur(n,'day')}`}
 const y=+today.slice(0,4);return `<b>No more sitting days scheduled in ${y}</b> · the ${y+1} calendar hasn't been published yet`;
}
function sitcal(cal){
 let h=head('sitcal','calendar','Sitting calendar');const today=sydYmd();
 if(!cal||!cal.days)return h+'<p class="wempty">The sitting calendar could not be loaded right now.</p></section>';
 const y0=+today.slice(0,4),m0=+today.slice(5,7)-1,yrs=(cal.years||[]).filter(y=>y>=y0);if(!yrs.includes(y0))yrs.unshift(y0);
 const next=m0===11?[y0+1,0]:[y0,m0+1];
 h+=`<div class="snext">${nextLine(cal,today)}</div>`;
 h+=`<div class="smonths dashonly">${monthGrid(cal,y0,m0,today)}${monthGrid(cal,next[0],next[1],today)}</div>`;
 h+=`<div class="xtra">${yrs.length>1?wtabs('Year',yrs.map(y=>[String(y),String(y),''])):''}${yrs.map((y,i)=>wpane(String(y),i===0,`<p class="small muted" style="margin:0 0 10px">${y}: ${sitSummary(cal,y)}</p><div class="smonths">${[...Array(12)].map((_,m)=>monthGrid(cal,y,m,today)).join('')}</div>`)).join('')}${yrs.includes(y0+1)?'':`<p class="wfoot">The ${y0+1} sitting calendar will appear here once Parliament publishes it.</p>`}</div>`;
 return h+slegend()+`<p class="wfoot">From the Parliament of NSW sitting calendar · <a href="${PARL}/parliamentary-business/sitting-day-calendar" ${ext}>Official calendar ↗</a></p></section>`;
}

// Questions on Notice
function qon(q){
 let h=head('qon','qon','Questions on Notice');const R=qonRows(q),today=sydYmd();
 if(!R.length)return h+wNeed('questions on notice')+'</section>';
 const open=R.filter(r=>r.st==='D').sort((a,b)=>(a.dd||'9').localeCompare(b.dd||'9')||b.n-a.n);
 const ans=R.filter(r=>r.st==='R').sort((a,b)=>(b.dd||b.ad).localeCompare(a.dd||a.ad)||b.n-a.n);
 const row=(r,x)=>`<a class="qrow h-${r.h==='LC'?'lc':'la'}${x?' xtra':''}" data-pf="${esc(r.p)}" data-id="${+r.id}" href="${qlink(r.id)}" ${ext}><span class="qno">${+r.n}</span><span><span class="qt">${esc(r.t)}</span><span class="qm">${esc(WPFS[r.p]||r.p)} · ${esc(r.a)} · ${r.h==='LC'?'Council':'Assembly'} · asked ${dfmt(r.ad,{day:'numeric',month:'short',year:'numeric'})}</span></span><span class="qdue">${r.st==='D'?dueTag(r.dd,today)+`<span class="qdd">${dfmt(r.dd)}</span>`:`<span class="wtag ok">Answered</span><span class="qdd">${dfmt(r.dd,{day:'numeric',month:'short',year:'numeric'})}</span>`}</span></a>`;
 const chips=arr=>`<div class="btabs wchips" role="group" aria-label="Portfolio"><button type="button" data-wpf="" aria-pressed="true">All<span class="n">${arr.length}</span></button>${Object.keys(WPF).filter(p=>arr.some(r=>r.p===p)).map(p=>`<button type="button" data-wpf="${p}" aria-pressed="false">${esc(WPFS[p])}<span class="n">${arr.filter(r=>r.p===p).length}</span></button>`).join('')}</div>`;
 const over=open.filter(r=>r.dd&&r.dd<today).length,wk=open.filter(r=>r.dd&&r.dd>=today&&ddiff(r.dd,today)<=7).length;
 h+=`<p class="small" style="margin:-4px 0 10px">${open.length?`<b>${plur(open.length,'unanswered question')}</b>${wk?` · ${wk} due within a week`:''}${over?` · <span style="color:var(--loss);font-weight:700">${over} overdue</span>`:''}`:'<b>No unanswered questions</b> in the five portfolios'}</p>`;
 h+=wtabs('Questions',[['open','Unanswered',open.length],['ans','Answered',ans.length]]);
 h+=wpane('open',true,open.length?chips(open)+open.map((r,i)=>row(r,i>=8)).join('')+`<div class="pills"><button type="button" class="pill wcopy">Copy table for email</button></div>`:'<p class="wempty">Every question in the five portfolios has been answered.</p>');
 h+=wpane('ans',false,chips(ans)+ans.map((r,i)=>row(r,i>=5)).join(''));
 return h+wSynced(q,`${q.session?'Session '+esc(q.session)+' · ':''}Legislative Assembly and Council questions`)+'</section>';
}
// copy the unanswered questions as the QON alert table (paste into Outlook)
async function copyQon(panel){
 const pane=panel.querySelector('[data-wpane=open]');if(!pane)return;
 const ids=[...pane.querySelectorAll('.qrow')].filter(a=>!a.classList.contains('woff')).map(a=>+a.dataset.id);
 const R=qonRows(W&&W.qon).filter(r=>ids.includes(r.id));if(!R.length)return;
 const th='style="border:1px solid #999;padding:6px;background:#f2f2f2;text-align:left"',td='style="border:1px solid #999;padding:6px;vertical-align:top"';
 const grp=h=>{const rs=R.filter(r=>r.h===h);return rs.length?`<p><strong>${h==='LA'?'Legislative Assembly':'Legislative Council'}</strong></p><table style="border-collapse:collapse;font-size:13px"><tr><th ${th}>No.</th><th ${th}>Title</th><th ${th}>Portfolio</th><th ${th}>Asking Member</th><th ${th}>Date asked</th><th ${th}>Due Date</th><th ${th}>Link</th></tr>${rs.map(r=>`<tr><td ${td}>${r.n}</td><td ${td}>${esc(r.t)}</td><td ${td}>${esc(WPF[r.p])}</td><td ${td}>${esc(r.a)}</td><td ${td}>${dlong(r.ad)}</td><td ${td}>${dlong(r.dd)}</td><td ${td}><a href="${qlink(r.id)}">Link</a></td></tr>`).join('')}</table>`:''};
 const html=grp('LA')+grp('LC');
 const txt=['LA','LC'].map(h=>R.filter(r=>r.h===h).map(r=>[r.n,r.t,WPF[r.p],r.a,dlong(r.ad),dlong(r.dd),qlink(r.id)].join('\t')).join('\n')).filter(Boolean).join('\n\n');
 try{await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([txt],{type:'text/plain'})})]);wtoast(`Copied ${plur(R.length,'question')} — paste into your email`)}
 catch(e){try{await navigator.clipboard.writeText(txt);wtoast('Copied as plain text')}catch(e2){wtoast('Copy didn\'t work in this browser')}}
}
function wtoast(t,ms){const d=document.createElement('div');d.className='wtoast';d.textContent=t;document.body.appendChild(d);setTimeout(()=>d.remove(),ms||2600)}
// the minister who holds the five portfolios, from the Member contacts list (so it follows a reshuffle)
const PFMIN=/Gaming and Racing|Aboriginal Affairs|Veterans|Medical Research|Central Coast/i;
const pfMinisters=m=>(m&&m.rows||[]).filter(x=>(x.min||[]).some(o=>/^Minister/i.test(o)&&PFMIN.test(o))).map(x=>({ln:x.ln||String(x.n||'').split(' ').pop(),name:String(x.n||'').replace(/\b(The Hon\.?|Hon\.?|Dr|Mr|Mrs|Ms|MP|MLC|SC|AM|OAM)\b\.?/g,'').replace(/\s+/g,' ').trim()})).filter(x=>x.ln);


// Orders for Papers (Legislative Council, SO 52)
function ofp(o){
 let h=head('ofp','paper','Orders for Papers');const R=ofpRows(o),today=sydYmd();
 if(!R.length)return h+wNeed('orders for papers')+'</section>';
 const due=R.filter(r=>!r.rc&&r.dd&&r.dd>=today).sort((a,b)=>a.dd.localeCompare(b.dd));
 const late=R.filter(r=>!r.rc&&(!r.dd||r.dd<today)).sort((a,b)=>(b.dd||'').localeCompare(a.dd||''));
 const got=R.filter(r=>r.rc).sort((a,b)=>b.od.localeCompare(a.od));
 const row=(r,x)=>`<a class="qrow h-lc${x?' xtra':''}" data-mine="${r.mine?1:0}" href="${olink(r.id)}" ${ext}><span class="qno">${dfmt(r.od,{day:'numeric',month:'short'})}</span><span><span class="qt">${esc(r.s)}${r.mine?'<span class="mine">Portfolio</span>':''}</span><span class="qm">Ordered by ${esc(r.a)} · ${dfmt(r.od,{weekday:'short',day:'numeric',month:'short',year:'numeric'})}</span></span><span class="qdue">${r.rc?'<span class="wtag ok">Received</span>':r.dd&&r.dd>=today?dueTag(r.dd,today):'<span class="wtag over">Past due</span>'}<span class="qdd">${r.dd?'Return '+dfmt(r.dd):''}</span></span></a>`;
 const mineChip=arr=>arr.some(r=>r.mine)?`<div class="btabs wchips" role="group" aria-label="Filter"><button type="button" data-wmine="" aria-pressed="true">All<span class="n">${arr.length}</span></button><button type="button" data-wmine="1" aria-pressed="false">Your portfolios<span class="n">${arr.filter(r=>r.mine).length}</span></button></div>`:'';
 const pend=due.concat(late);
 const soon=due.filter(r=>ddiff(r.dd,today)<=14).length,mine=pend.filter(r=>r.mine).length;
 h+=`<p class="small" style="margin:-4px 0 10px"><b>${plur(due.length,'return')} due</b>${soon?` · ${soon} in the next fortnight`:''}${late.length?` · ${late.length} past due and not yet received`:''}${mine?` · <b>${mine} may touch your portfolios</b>`:''}</p>`;
 h+=wtabs('Orders',[['due','Due',pend.length],['got','Received',got.length]]);
 h+=wpane('due',true,pend.length?mineChip(pend)+pend.map((r,i)=>row(r,i>=6&&!(r.mine&&i<12))).join(''):'<p class="wempty">No returns outstanding.</p>');
 h+=wpane('got',false,mineChip(got)+got.map((r,i)=>row(r,i>=4)).join(''));
 return h+wSynced(o,'Legislative Council orders under Standing Order 52')+'</section>';
}

// Member contacts
const PARTY=[[/labor/i,'ALP','Labor'],[/liberal/i,'LIB','Liberal'],[/national/i,'NAT','Nationals'],[/green/i,'GRN','Greens'],[/one nation/i,'ONP','One Nation'],[/legalise cannabis/i,'LCA','Legalise Cannabis'],[/animal justice/i,'AJP','Animal Justice'],[/shooters/i,'SFF','Shooters, Fishers and Farmers'],[/libertarian/i,'LBT','Libertarian'],[/independent/i,'IND','Independent']];
const party=p=>{const x=PARTY.find(q=>q[0].test(p||''));return x?{code:x[1],name:x[2]}:{code:'',name:p||''}};
const isMin=x=>(x.min||[]).some(o=>/^(Premier|Deputy Premier|Treasurer|Attorney General|Special Minister|Minister for|Leader of the Government)/.test(o));
const mKey=x=>(x.min||[]).some(o=>/(Aboriginal Affairs|Gaming and Racing|Veterans|Medical Research|Central Coast)/.test(o))||(x.h==='LA'&&CCSEATS.test(x.e||''));
function members(m){
 let h=head('members','people','Member contacts');const R=(m&&m.rows||[]).slice().sort((a,b)=>(a.ln||a.n).localeCompare(b.ln||b.n)||a.n.localeCompare(b.n));
 if(!R.length)return h+wNeed('member contacts')+'</section>';
 const row=(x,cls)=>{const p=party(x.p),c=(x.c||[]).filter(c=>c.ph||c.em||c.a);
  const q=[x.n,x.e,p.name,x.p,...(x.min||[])].join(' ').toLowerCase();
  return `<div class="mrow ${cls}" data-h="${x.h}" data-min="${isMin(x)?1:0}" data-sm="${x.sm?1:0}" data-q="${esc(q)}"><div class="mn"><a href="${mlink(x.id)}" ${ext}>${esc(x.n)}</a></div>
   <div class="mr"><span class="pdot" style="background:${pc('',p.code)}"></span>${esc(p.name)} · ${x.h==='LA'?'Member for '+esc(x.e):'Legislative Council'}${(x.min||[]).length?' · '+esc(x.min.slice(0,2).join('; ')):''}</div>
   ${c.map(c=>`<div class="mc"><span><span class="ml">${esc(c.t||'Office')}</span></span>${c.ph?`<a href="tel:${esc(c.ph.replace(/[^\d+]/g,''))}">${esc(c.ph)}</a>`:''}${c.em?`<a href="mailto:${esc(c.em)}">${esc(c.em)}</a>`:''}${c.a?`<span class="madr">${esc(c.a)}</span>`:''}</div>`).join('')}</div>`};
 const key=R.filter(mKey);
 h+=`<input class="msearch" type="search" placeholder="Search ${R.length} members by name, seat, party or role" aria-label="Search members" autocomplete="off">`;
 h+=`<div class="btabs wchips xtra" role="group" aria-label="House"><button type="button" data-wmh="" aria-pressed="true">All<span class="n">${R.length}</span></button><button type="button" data-wmh="LA" aria-pressed="false">Assembly<span class="n">${R.filter(x=>x.h==='LA').length}</span></button><button type="button" data-wmh="LC" aria-pressed="false">Council<span class="n">${R.filter(x=>x.h==='LC').length}</span></button><button type="button" data-wmh="min" aria-pressed="false">Ministers<span class="n">${R.filter(isMin).length}</span></button><button type="button" data-wmh="sm" aria-pressed="false">Shadow ministers<span class="n">${R.filter(x=>x.sm).length}</span></button></div>`;
 if(key.length)h+=`<h4 class="bh mkeyh" style="margin:4px 0 0">Key contacts · the five portfolios and the Central Coast</h4>`+key.map(x=>row(x,'mkey')).join('');
 h+=`<p class="wempty mnone" hidden>No member matches that.</p>`+R.map(x=>row(x,'msr')).join('');
 return h+wSynced(m,'Contact details')+'</section>';
}
function memberFilter(panel){
 const q=(panel.querySelector('.msearch')||{}).value||'',t=q.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const hb=panel.querySelector('[data-wmh][aria-pressed=true]'),hk=hb?hb.dataset.wmh:'',inApp=!!panel.closest('#app');
 panel.classList.toggle('msearching',inApp&&t.length>0);
 let n=0;panel.querySelectorAll('.mrow.msr').forEach(r=>{const ok=t.every(w=>r.dataset.q.includes(w))&&(!hk||(hk==='min'?r.dataset.min==='1':hk==='sm'?r.dataset.sm==='1':r.dataset.h===hk));
  const show=ok&&(!inApp||(t.length&&n<12));r.classList.toggle('mhit',show);r.classList.toggle('woff',!ok);if(show)n++});
 const none=panel.querySelector('.mnone');if(none)none.hidden=!(t.length&&!panel.querySelector('.mrow.msr:not(.woff)'));
}

// Parliament dashboard
function parl(Wd){
 let h=head('parl','vote','Parliament of NSW').replace('</h2></div>','</h2><button class="psyncb" type="button" title="Sync everything from the Parliament website">⟳ Sync Parliament</button></div>');const today=sydYmd(),cal=Wd.cal||{days:{}},tk=dayKind((cal.days||{})[today]);
 const Q=qonRows(Wd.qon),O=ofpRows(Wd.ofp),open=Q.filter(r=>r.st==='D');
 const over=open.filter(r=>r.dd&&r.dd<today).length,wk=open.filter(r=>r.dd&&r.dd>=today&&ddiff(r.dd,today)<=7).length;
 const odue=O.filter(r=>!r.rc&&r.dd&&r.dd>=today&&ddiff(r.dd,today)<=14).length,omine=O.filter(r=>!r.rc&&r.dd&&r.dd>=today&&r.mine).length;
 h+=`<div class="pstatus"><span class="pdot${sits(tk)?' on':tk==='BE'||tk==='SBE'?' be':''}"></span><div>${nextLine(cal,today)}</div></div>`;
 const st=(k,v,s,al)=>`<div class="stat wstat${al?' alert':''}"><div class="k">${k}</div><div class="v">${v}</div>${s?`<div class="s">${s}</div>`:''}</div>`;
 h+=`<div class="stats wstats">${st('Unanswered QONs',Wd.qon?open.length:'–','five portfolios')}${st('Due this week',Wd.qon?wk:'–','next 7 days')}${st('Overdue',Wd.qon?over:'–','past the due date',over>0)}${st('Returns due',Wd.ofp?odue:'–',omine?`${omine} may touch your portfolios`:'orders for papers, 14 days')}</div>`;
 const hz=(cal.hansard||[])[0];
 if(hz)h+=`<div class="hans"><b>Latest Hansard · ${dfmt(hz.d)}</b>${hz.ev.map(e=>`<a href="https://api.parliament.nsw.gov.au/api/hansard/search/daily/pdf/${encodeURIComponent(e.pdf)}" ${ext}>${e.h==='LA'?'Assembly':'Council'}${e.u?' (proof)':''} PDF ↗</a>`).join('')}</div>`;
 const L=[['Questions & answers','/parliamentary-business/questions-and-answers-tracking'],['Orders for papers','/parliamentary-business/legislative-council/orders-for-papers'],['LA running record','/parliamentary-business/legislative-assembly/running-record'],['LC running record','/parliamentary-business/legislative-council/running-record'],['LA business paper','/parliamentary-business/legislative-assembly/business-paper'],['LC notice paper','/parliamentary-business/legislative-council/notice-paper'],['Hansard','/parliamentary-business/hansard'],['Watch live','/webcasts']];
 h+=`<div class="plinks">${L.map(l=>`<a class="pill" href="${PARL}${l[1]}" ${ext}>${l[0]} ↗</a>`).join('')}</div>`;
 const ds=[['Questions on Notice',Wd.qon],['Orders for Papers',Wd.ofp],['Member contacts',Wd.members]];
 const stale=ds.some(x=>!x[1])||(sits(tk)&&Wd.qon&&Date.now()-Wd.qon.at>6*3600e3);
 h+=`<p class="wfoot">${ds.map(x=>`${x[0]}: ${x[1]&&x[1].at?'synced '+agoTxt(x[1].at):'<b>not synced yet</b>'}`).join(' · ')}${stale?' · <a href="#more-parl"><b>Sync now</b></a>':''}</p>`;
 h+=`<div class="xtra"><h4 class="bh" style="margin-top:16px">Sync from the Parliament site</h4>
  <p class="small">The Parliament site only opens in a real browser, so the Work Digest reads it through you: a bookmark that you tap while you're on any <b>parliament.nsw.gov.au</b> page. It reads the public Questions on Notice for the five portfolios, the Orders for Papers and member contact pages, then hands them to this page. Nothing is sent anywhere else.</p>
  <ol class="small" style="padding-left:20px;margin:8px 0"><li><b>Mac or PC:</b> drag this button to your bookmarks bar: <a class="pill" id="wsyncbm" href="#" draggable="true" title="Drag me to your bookmarks bar">Sync Work Digest</a></li>
  <li><b>iPhone:</b> bookmark any page, then edit that bookmark: name it <i>Sync Work Digest</i> and paste the code from <button type="button" class="pill wcopybm">Copy bookmark code</button> into its address.</li>
  <li>Open <a href="${PARL}/parliamentary-business/questions-and-answers-tracking" ${ext}>Questions and answers tracking ↗</a> and tap the bookmark. A Work Digest tab opens and saves the update; a banner on the Parliament page says when it's done.</li></ol>
  <p class="wfoot">Sitting days and Hansard update on their own from Parliament's public API. Questions are only lodged on sitting days, so a sync each sitting afternoon keeps the tracker current.</p></div>`;
 return h+'</section>';
}
const WORKSYNC=__WORKSYNC__;
function wireBookmark(root){root.querySelectorAll('#wsyncbm,a.wsyncbm').forEach(a=>{a.href=WORKSYNC;a.classList.add('wsyncbm');a.removeAttribute('id');a.addEventListener('click',e=>{e.preventDefault();wtoast('Drag this to your bookmarks bar, then tap it on the Parliament site')})})}

// tabs, chips, search and copy inside work tiles (on the page and in See more)
document.addEventListener('click',e=>{
 const t=e.target.closest('[data-wtab]');
 if(t){const p=t.closest('.panel');const g=t.closest('.wtabs');g.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===t)));
  const box=g.parentElement;box.querySelectorAll(':scope > .wpane, :scope > .xtra > .wpane').forEach(x=>x.hidden=x.dataset.wpane!==t.dataset.wtab);return}
 const c=e.target.closest('[data-wpf],[data-wmine],[data-wmh]');
 if(c){const g=c.closest('.wchips');g.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===c)));
  if(c.dataset.wmh!==undefined){memberFilter(c.closest('.panel'));return}
  const pane=c.closest('.wpane');if(!pane)return;
  pane.querySelectorAll('.qrow').forEach(r=>{const ok=c.dataset.wpf!==undefined?(!c.dataset.wpf||r.dataset.pf===c.dataset.wpf):(!c.dataset.wmine||r.dataset.mine==='1');r.classList.toggle('woff',!ok)});
  // on the page, keep the compact list short: show the first few matches
  if(pane.closest('#app')){let n=0;const lim=pane.dataset.wpane==='ans'||pane.dataset.wpane==='got'?5:8;pane.querySelectorAll('.qrow:not(.woff)').forEach(r=>{r.classList.toggle('xtra',n++>=lim)})}
  return}
 if(e.target.closest('.wcopy')){copyQon(e.target.closest('.panel'));return}
 if(e.target.closest('.wcopybm')){navigator.clipboard.writeText(WORKSYNC).then(()=>wtoast('Bookmark code copied')).catch(()=>wtoast('Copy didn\'t work here'));return}
});
document.addEventListener('input',e=>{if(e.target.classList&&e.target.classList.contains('msearch'))memberFilter(e.target.closest('.panel'))});

// switching between the Daily and Work Digest without reloading
let W=null;
function setModeLinks(){document.querySelectorAll('.modes a').forEach(a=>{const on=a.dataset.mode===MODE;a.classList.toggle('off',!on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
 document.title=MODE==='work'?'Work Digest':'Daily Digest'}
async function loadWork(){try{const r=await fetch('/work.json',{cache:'no-store'});if(r.ok)W=await r.json()}catch(e){}return W}
function renderWork(){
 const Wd=W||{};
 const R={election:()=>D&&D.election?election(D.election):'',parl:()=>parl(Wd),qon:()=>qon(Wd.qon),ofp:()=>ofp(Wd.ofp),sitcal:()=>sitcal(Wd.cal),members:()=>members(Wd.members)};
 document.getElementById('app').innerHTML=WLAYOUT.map(x=>{try{return R[x.id]()}catch(e){return ''}}).join('');
 document.getElementById('navwrap').innerHTML=WLAYOUT.filter(x=>x.nav&&document.getElementById(x.id)).map(x=>`<a href="#${x.id}">${esc(x.nav)}</a>`).join('');
 addMore();appLinks(document);wireBookmark(document);arrange();
 if(/^#more-[\w-]+$/.test(location.hash))openSheet(location.hash.slice(6));
}
async function switchMode(m,push){
 if(m===MODE&&!push)return;MODE=m;setModeLinks();closeSheet();
 if(push)history.pushState(null,'',m==='work'?'/work':'/');
 if(m==='work'){if(!W)document.getElementById('app').innerHTML='<p class="err">Loading…</p>';await loadWork();renderWork()}
 else if(D)render(D);
 scrollTo(0,0);
}
document.addEventListener('click',e=>{const a=e.target.closest('.modes a');if(!a||e.metaKey||e.ctrlKey||e.shiftKey)return;e.preventDefault();switchMode(a.dataset.mode,a.dataset.mode!==MODE)});
addEventListener('popstate',()=>{const m=/^\/work\/?$/.test(location.pathname)?'work':'daily';if(m!==MODE)switchMode(m,false)});

// the "Sync Work Digest" bookmark / helper posts what it read on the Parliament site
const PORIGIN='https://www.parliament.nsw.gov.au';
// inject styles for the Sync Parliament button (restored from previous version)
if(!document.getElementById('psync-styles')){const s=document.createElement('style');s.id='psync-styles';s.textContent='#parl .seemore,#parl .wfoot,#parl .psynchelp{display:none}.psyncb{margin-left:auto;font:600 12.5px Inter,sans-serif;padding:5px 10px;border-radius:8px;border:1px solid var(--line);background:var(--card,transparent);color:var(--ink);cursor:pointer;white-space:nowrap}.psyncb:disabled{opacity:.6}.psyncb{display:flex;flex-direction:column;align-items:flex-end;line-height:1.2}.psyncb small{font-weight:500;font-size:10.5px;color:var(--muted)}.psyncb small.stale{color:#b7791f}#parl .shead .tstamp{margin-left:8px}';document.head.appendChild(s)}
document.addEventListener('click',e=>{const b=e.target.closest('.psyncb');if(!b)return;
 const t0=Math.max(...['qon','ofp','members','papers'].map(k=>(W&&W[k]&&W[k].at)||0));b.disabled=true;b.textContent='⟳ Syncing…';
 // from an iPhone/iPad Home Screen web app, hand off to real Safari (web apps can't run the Userscripts extension); elsewhere a new tab
 const PU='https://www.parliament.nsw.gov.au/#ddsync',standalone=navigator.standalone||matchMedia('(display-mode: standalone)').matches,ios=/iP(hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 if(standalone&&ios)location.href='x-safari-'+PU;else{const pw=window.open(PU,'_blank');if(pw)ddReceive(pw,true)}
 let n=0;const iv=setInterval(async()=>{n++;const w=await loadWork();const t1=Math.max(...['qon','ofp','members','papers'].map(k=>(w&&w[k]&&w[k].at)||0));
  if(t1>t0){clearInterval(iv);renderWork();wtoast('Parliament synced')}
  else if(n===5){wtoast('Nothing back yet. If the Parliament tab didn\'t start syncing, install the sync helper once: open '+location.origin+'/dashsync.user.js with Violentmonkey installed.',12000)}
  else if(n>=18){clearInterval(iv);const bb=document.querySelector('.psyncb');if(bb){bb.disabled=false;bb.textContent='⟳ Sync Parliament'}}},8000);
});
// the receiving half of a Parliament sync: talks to the Parliament tab (peer) that reads the site, saves what it sends
function ddReceive(peer,SYNCALL){
 const bar=document.createElement('div');bar.className='wtoast';bar.textContent='Waiting for the Parliament site…';document.body.appendChild(bar);
 let got=false;
 (async()=>{const w0=await loadWork();const need=['qon','ofp'];if(!w0||!w0.members||Date.now()-(w0.members.at||0)>7*864e5)need.push('members');if(!w0||!w0.bills||Date.now()-(w0.bills.at||0)>12*3600e3)need.push('bills');
  need.push('papers');if(SYNCALL)for(const k of ['members','bills'])if(!need.includes(k))need.push(k);const est=(w0&&w0.papers&&w0.papers.est&&w0.papers.est.url)||'';
  const ping=()=>{if(!got)try{peer.postMessage({t:'dd-ready',need,est,noms:['BH','LC'].includes(dayKind(((w0&&w0.cal&&w0.cal.days)||{})[sydYmd()])),mins:pfMinisters(w0&&w0.members).map(x=>x.name)},PORIGIN)}catch(e){}};ping();const iv=setInterval(()=>{if(got)clearInterval(iv);else ping()},1500);setTimeout(()=>clearInterval(iv),120000)})();
 // notices of motion PDFs from the watching Parliament tab: saved for the engine, which emails them
 addEventListener('message',async e=>{if(e.origin!==PORIGIN||!e.data||e.data.t!=='dd-noms')return;try{const r=await fetch('/api/noms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({docs:e.data.docs})});const j=await r.json();bar.hidden=false;bar.textContent=j.ok?(j.added?'Notices of motion received: emailing them now':'Notices of motion: already sent'):'Couldn’t save the notices of motion';}catch(err){}});
 addEventListener('message',async e=>{
  if(e.origin!==PORIGIN||!e.data||e.data.t!=='dd-data'||got||(e.source&&e.source!==peer))return;got=true;bar.textContent='Saving…';
  const body={};for(const k of ['qon','ofp','members','bills','papers','est','paperDiag'])if(e.data[k])body[k]=e.data[k];
  let saved={};try{const r=await fetch('/api/worksync',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json();saved=j.saved||{}}catch(err){saved={error:String(err)}}
  try{e.source.postMessage({t:'dd-done',saved},PORIGIN)}catch(err){}
  const s=Object.entries(saved).map(([k,v])=>k==='newQuestions'?(v?`${v} new`:''):`${{qon:'questions',ofp:'orders',members:'members',bills:'bills',papers:'papers',est:'estimates'}[k]||k}: ${v}`).filter(Boolean).join(' · ');
  if(SYNCALL)try{await fetch('/api/refreshall',{method:'POST'})}catch(err){}
  bar.textContent='Synced · '+s+(SYNCALL?' · refreshing the rest of the dashboard':'');setTimeout(()=>bar.remove(),5000);
  await loadWork();if(MODE!=='daily')renderWork();
 });
}
{const SA=location.hash==='#syncall';if((location.hash==='#sync'||SA)&&window.opener){history.replaceState(null,'','/work');ddReceive(window.opener,SA)}}
