import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { fixtureDatabase } from './helpers/database';
import { pageRoutes } from '../src/routes/pages';
import { apiRoutes } from '../src/routes/api';
import { looksLikeVin } from '../src/lib/vehicle-search';

test('search works without client scripts and keeps VIN queries out of results', async () => {
 const {db,sqlite}=fixtureDatabase();
 try {
  const app=new Hono().route('/api',apiRoutes).route('/',pageRoutes);
  const get=(path:string)=>app.request(path,{}, {DB:db});
  const page=await get('/search?q=2023%20Chevrolet%20Malibu');
  assert.equal(page.status,200);
  assert.match(page.headers.get('cache-control')||'',/no-store/);
  const html=await page.text();
  assert.match(html,/noindex, follow/);
  assert.match(html,/href="\/chevrolet\/malibu\/2023"/);
  assert.doesNotMatch(html,/checklist\.js|print\.css/);
  assert.match(await (await get('/vin-lookup')).text(),/checklist\.js/);
  assert.match(await (await get('/search?q=Chevrolet%20Malibu')).text(),/href="\/chevrolet\/malibu"/);
  assert.match(await (await get('/search?q=%25%25')).text(),/No matches/);
  assert.equal(looksLikeVin('2023 Toyota Corolla'),false);
  for(const vin of ['1FA6P8TH2F5410015','1FA6P8TH-2F5410015']){
   const result=await get('/search?q='+vin);
   assert.equal(result.headers.get('location'),'/vin-lookup');
   const api=await get('/api/search?q='+vin);
   assert.match(api.headers.get('cache-control')||'',/no-store/);
   assert.deepEqual(await api.json(),{results:[]});
  }
 } finally {sqlite.close();}
});
