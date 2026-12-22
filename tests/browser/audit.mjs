import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const server=spawn(process.execPath,['--import','tsx','tests/helpers/preview.ts'],{stdio:['ignore','pipe','pipe']});
let browser;
try {
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Fixture server did not start')),15000);
  server.once('exit',code=>{clearTimeout(timer);reject(Error(`Fixture server exited ${code}`));});
  server.stdout.on('data',data=>{if(String(data).includes('Audit fixture preview:')){clearTimeout(timer);resolve();}});
  server.stderr.on('data',data=>{if(!String(data).includes('ExperimentalWarning')&&!String(data).includes('--trace-warnings'))process.stderr.write(data);});
 });
 mkdirSync('artifacts/audit',{recursive:true});
 browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const events=[];page.on('request',r=>{if(r.url().endsWith('/api/events')&&r.postData())events.push(r.postDataJSON());});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:8799/');
 await page.selectOption('#vehicle-make','ram');await page.waitForFunction(()=>!document.querySelector('#vehicle-model').disabled);
 await page.selectOption('#vehicle-model','1500');await page.waitForFunction(()=>!document.querySelector('#vehicle-year').disabled);
 await page.selectOption('#vehicle-year','2019');
 await page.screenshot({path:'artifacts/audit/home-mobile.png'});
 const cta=await page.locator('#vehicle-panel button').boundingBox();assert.ok(cta.y+cta.height<=844,'Hero lookup CTA should fit above the mobile fold');
 await page.locator('#vehicle-panel button').click();await page.waitForURL('**/ram/1500/2019');
 assert.match(await page.textContent('body'),/Risk Grade: F/);
 await page.screenshot({path:'artifacts/audit/year-mobile.png'});
 await page.pdf({path:'artifacts/audit/recall-checklist.pdf',preferCSSPageSize:true,printBackground:true});
 await page.goto('http://127.0.0.1:8799/');await page.getByRole('tab',{name:'By Keyword'}).click();
 await page.locator('a[href="/vin-lookup"]').last().click();await page.fill('#vin-input','1FA6P8TH4F5410015');
 await page.route('**/api/vin-lookup',r=>r.fulfill({json:{vin:'1FA6P8TH4F5410015',recalls:[{campaign:'24V653000',component:'BRAKES',summary:'Brake software.'}],checklistHtml:'<section class="rr-print-checklist" hidden>VIN checklist</section>'}}));
 const lookup=page.waitForRequest('**/api/vin-lookup');
 await page.locator('#vin-form button').click();
 const request=await lookup;
 assert.equal(request.method(),'POST');
 assert.equal(request.postData(),'vin=1FA6P8TH4F5410015');
 await page.waitForURL('**/vin-lookup');await page.waitForSelector('#vin-results article');
 assert.match(await page.textContent('#vin-results'),/Model-year records/);
 await page.fill('#vin-input','1');
 assert.ok(await page.locator('#vin-results').isHidden());
 await page.goto('http://127.0.0.1:8799/symptoms?q=backup%20camera%20blank');assert.ok(await page.locator('.rr-readout').count()>0);
 await page.goto('http://127.0.0.1:8799/?q=2023%20Chevrolet%20Malibu');await page.waitForSelector('#rr-global-search-results a');assert.ok(await page.locator('#keyword-panel').isVisible());
 const combo=page.getByRole('combobox',{name:'Make, model and year'});
 await combo.press('ArrowDown');
 assert.equal(await combo.getAttribute('aria-activedescendant'),'rr-option-0');
 assert.equal(await page.getByRole('option',{selected:true}).count(),1);
 await combo.press('Escape');
 assert.equal(await combo.getAttribute('aria-expanded'),'false');
 assert.ok(await combo.evaluate(el=>document.activeElement===el));
 await combo.fill('zxqvnonexistent');
 await page.getByText('No matches. Try a make or model.').waitFor();
 await page.goto('http://127.0.0.1:8799/chevrolet/malibu/2023');assert.doesNotMatch(await page.textContent('body'),/Most severe issue:|Under Review/);
 const counts=await (await page.request.get('http://127.0.0.1:8799/__fixture/conversions')).json();
 for(const event of ['page_view','vehicle_search','vin_lookup_started','vin_lookup_model_year','checklist_print'])assert.ok(counts.some(r=>r.event===event&&r.count>0),event);
 assert.ok(events.length>0);assert.ok(events.every(e=>Object.keys(e).sort().join(',')==='event,page_type'));assert.ok(!JSON.stringify(events).includes('1FA6P8TH4F5410015'));
 for (const width of [320,390,768]) {
  await page.setViewportSize({width,height:800});
  for(const path of ['/','/new','/vin-lookup','/symptoms','/ram/1500','/ram/1500/2019','/recall/24V653000']){
   await page.goto('http://127.0.0.1:8799'+path);
   await page.evaluate(()=>document.fonts.ready);
   const overflow=await page.evaluate(()=>[...document.querySelectorAll('.rr-readout__field,.rr-readout__field-label,.rr-readout__field-value,main input')]
    .some(el=>el.getBoundingClientRect().right>innerWidth+1||el.getBoundingClientRect().left< -1));
   assert.equal(overflow,false,path+' exceeds '+width+'px');
   if(path==='/vin-lookup'||path==='/symptoms')assert.ok(await page.locator('main input').first().evaluate(el=>el.offsetHeight>=44));
  }
 }
 const plain=await browser.newPage({javaScriptEnabled:false,viewport:{width:320,height:720}});
 await plain.goto('http://127.0.0.1:8799/');
 assert.equal(await plain.locator('#vehicle-panel').isVisible(),false);
 await plain.locator('input[name=q]:visible').fill('2023 Chevrolet Malibu');
 await plain.locator('button:visible').filter({hasText:'Search'}).first().click();
 await plain.locator('a[href="/chevrolet/malibu/2023"]').first().click();
 assert.ok(plain.url().endsWith('/chevrolet/malibu/2023'));
 await plain.close();
 assert.deepEqual(errors,[]);
 console.log('Browser checks passed. Screenshots and PDF: artifacts/audit/');
} finally {await browser?.close();server.kill('SIGTERM');}
