import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { fixtureDatabase } from './helpers/database';
import { campaignFeed } from '../src/lib/campaign-feed';
import { pageRoutes } from '../src/routes/pages';

test('campaign feed counts normalized passenger filings once across tied pages', async () => {
  const {db,sqlite,recall,malibu} = fixtureDatabase();
  try {
    recall(malibu, ' 23v900000 ', 'LOW');
    sqlite.exec("UPDATE models SET vehicle_type='other' WHERE slug='camry'");
    const feed = campaignFeed();
    const total = sqlite.prepare(feed.totals).get()!;
    const first = sqlite.prepare(feed.page).all(25,0);
    const second = sqlite.prepare(feed.page).all(25,25);
    const all = [...first,...second];
    assert.equal(first.length,25);
    assert.equal(all.length,total.count);
    assert.equal(new Set(all.map(r=>r.nhtsa_campaign_number)).size,total.count);
    assert.equal(all.find(r=>r.nhtsa_campaign_number==='23V900000')?.model_years,3);
    const low = campaignFeed(true);
    assert.equal(sqlite.prepare(low.totals).get('LOW')?.count,1);
    assert.equal(sqlite.prepare(low.page).all('LOW',25,0).length,1);
    const app = new Hono().route('/',pageRoutes);
    const get = async (path:string) => {
      const res = await app.request(path,{}, {DB:db,SITE_URL:'https://example.test'});
      assert.equal(res.status,200);
      return res.text();
    };
    assert.ok((await get('/')).includes('UNIQUE CAMPAIGNS</div>\n        <div class="rr-stats__value">'+total.count+'</div>'));
    assert.ok((await get('/new')).includes(total.count+' campaigns'));
    assert.match(await get('/new?page=2'),/<title>New Recalls — Page 2/);
    assert.match(await get('/new?severity=LOW'),/3 model-year records/);
    assert.match(await get('/about'),/id="risk-grades"/);
    const year=await get('/ram/1500/2019');
    assert.match(year,/href="\/about#risk-grades"/);
    assert.doesNotMatch(year,/F \(avoid\)/);
  } finally { sqlite.close(); }
});
