(()=>{
 const $=id=>document.getElementById(id),make=$('vehicle-make'),model=$('vehicle-model'),year=$('vehicle-year');
 if(!make)return;
 const form=$('vehicle-panel'),submit=form.querySelector('button'),status=$('vehicle-status');
 const tabs=[$('vehicle-tab'),$('keyword-tab')],panels=[form,$('keyword-panel')];
 function activate(i){tabs.forEach((t,j)=>{t.setAttribute('aria-selected',String(i===j));t.tabIndex=i===j?0:-1;panels[j].hidden=i!==j;});}
 tabs.forEach((t,i)=>{t.onclick=()=>activate(i);t.onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const j=e.key==='Home'?0:e.key==='End'?1:1-i;activate(j);tabs[j].focus();}};});
 function reset(el,label){el.replaceChildren(new Option(label,''));el.disabled=true;submit.disabled=true;}
 let request=0;
 async function load(el,url,label){const token=++request;status.textContent='Loading…';try{const r=await fetch(url);if(!r.ok)throw Error();const d=await r.json();if(token!==request)return;d.options.forEach(o=>el.add(new Option(o.name,o.slug)));el.disabled=!d.options.length;status.textContent=d.options.length?'':`No ${label} with recall records found.`;}catch{if(token===request)status.textContent='Could not load vehicles. Try again or browse makes below.';}}
 make.onchange=()=>{++request;reset(model,'Select model');reset(year,'Select year');if(make.value)load(model,'/api/vehicles?make='+encodeURIComponent(make.value),'models');};
 model.onchange=()=>{++request;reset(year,'Select year');if(model.value)load(year,'/api/vehicles?make='+encodeURIComponent(make.value)+'&model='+encodeURIComponent(model.value),'years');};
 year.onchange=()=>{submit.disabled=!year.value;};
 form.onsubmit=e=>{e.preventDefault();if(make.value&&model.value&&year.value)location.href='/'+make.value+'/'+model.value+'/'+year.value;};
 const input=$('rr-global-search'),results=$('rr-global-search-results'),message=$('rr-search-status');
 const isVin=q=>/^[a-z0-9]{17}$/i.test(q)||(/\d/.test(q)&&/^[a-hj-npr-z0-9]{8}[0-9x][a-hj-npr-z0-9]{8}$/i.test(q.replace(/[\s-]/g,'')));
 panels[1].onsubmit=e=>{if(isVin(input.value.trim())){e.preventDefault();location.href='/vin-lookup'}};
 let timer,active=-1,version=0;
 function closeList(){
   clearTimeout(timer);
   version++;
   active=-1;
   results.hidden=true;
   input.ariaExpanded="false";
   input.removeAttribute("aria-activedescendant");
   message.textContent="";
 }
 input.addEventListener("input",()=>{
   closeList();
   var q=input.value.trim(),id=version;
   if(q.length<2)return;
   if(isVin(q)){message.textContent="Use the VIN lookup link below.";return}
   timer=setTimeout(()=>{
     fetch("/api/search?q="+encodeURIComponent(q))
       .then(r=>{if(!r.ok)throw Error();return r.json()})
       .then(d=>{
         if(id!==version)return;
         if(!d.results.length){message.textContent="No matches. Try a make or model.";return}
         results.innerHTML=d.results.map((r,i)=>{
           return '<a role="option" tabindex="-1" aria-selected="false" id="rr-option-'+i+'" href="'+escHtml(r.href)+'"><strong>'+escHtml(r.label)+'</strong> <span class="rr-search-result__sublabel">'+escHtml(r.sublabel)+'</span></a>'
         }).join("");
         results.hidden=false;
         input.ariaExpanded="true";
         message.textContent=d.results.length+" suggestions available.";
       })
       .catch(()=>{if(id===version)message.textContent="Search unavailable. Try again or browse by make."})
   },200)
 });
 document.addEventListener("click",e=>{if(e.target!==input&&!results.contains(e.target))closeList()});
 input.addEventListener("keydown",e=>{
   if(e.key==="Escape"||e.key==="Tab"){closeList();return}
   var items=results.children,n=items.length;
   if(!n||results.hidden)return;
   if(e.key==="Enter"&&active>=0){e.preventDefault();location.href=items[active].href;return}
   if(e.key!=="ArrowDown"&&e.key!=="ArrowUp")return;
   e.preventDefault();
   active=e.key==="ArrowDown"?(active+1)%n:active<=0?n-1:active-1;
   input.setAttribute("aria-activedescendant",items[active].id);
   items[active].scrollIntoView({block:"nearest"});
   Array.from(items).forEach((item,i)=>{
     item.classList.toggle("rr-search-result--active",i===active);
     item.ariaSelected=String(i===active)
   })
 });
 function escHtml(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}
 const query=new URLSearchParams(location.search).get('q');
 if(query){activate(1);input.value=query;input.dispatchEvent(new Event('input'))}
})();
