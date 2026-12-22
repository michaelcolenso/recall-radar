import { escapeHtml } from "../lib/utils";

export function vinLookupPageTemplate(siteUrl: string, affiliateCtaHtml?: string): string {
  return `
    <section class="rr-section-header">
      <h1 class="rr-section-header__title">Free VIN Recall Check</h1>
      <p class="rr-section-header__subtitle">Enter your VIN to find recall records. Results may cover your entire model year and cannot always identify outstanding repairs on your car.</p>
      <p><a href="https://www.nhtsa.gov/recalls">Check open recalls for your specific VIN at NHTSA →</a></p>
    </section>

    <section style="max-width: 640px; margin: 0 auto var(--space-20);">
      <form class="rr-vin-form" id="vin-form" action="/api/vin-lookup" method="POST">
        <label for="vin-input" class="sr-only">Vehicle Identification Number (VIN)</label>
        <div class="rr-vin-input-wrap">
          <input
            type="text"
            id="vin-input"
            name="vin"
            class="rr-vin-input"
            placeholder="Enter 17-character VIN"
            maxlength="17"
            minlength="17"
            pattern="[A-HJ-NPR-Za-hj-npr-z0-9]{17}"
            required
            autocomplete="off"
            style="text-transform: uppercase;"
          />
          <button type="submit" class="rr-btn rr-btn--primary">Check Recalls</button>
        </div>
        <p class="rr-vin-helper">VINs are 17 characters and do not include the letters I, O, or Q.</p>
      </form>

      <div id="vin-status" role="status" class="sr-only"></div>
      <div id="vin-results" class="rr-vin-results" role="region" aria-label="Recall lookup results" tabindex="-1" hidden></div>
      ${affiliateCtaHtml ? `<div id="vin-aff-cta" hidden>${affiliateCtaHtml}</div>` : ""}
    </section>

    <section style="margin-bottom: var(--space-16);">
      <h2 class="rr-label" style="margin-bottom: var(--space-6);">What is a VIN?</h2>
      <div class="rr-prose">
        <p>Your Vehicle Identification Number (VIN) is a unique 17-character code assigned to every vehicle manufactured. It's stamped on the driver's side dashboard (visible through the windshield) and on the driver's side door jamb.</p>
        <p>A model-year filing may apply only to certain vehicles. Your dealer can check repair history and eligibility.</p>
      </div>
    </section>

    <section style="margin-bottom: var(--space-16);">
      <h2 class="rr-label" style="margin-bottom: var(--space-6);">Sample VINs</h2>
      <div class="rr-grid rr-grid--models">
        <button type="button" class="rr-card rr-card--year rr-card--vin rr-card--clickable" data-vin="5TDZK3EH1CS044883" onclick="document.getElementById('vin-input').value=this.dataset.vin;document.getElementById('vin-input').dispatchEvent(new Event('input'))">
          <div class="rr-card__title">5TDZK3EH1CS044883</div>
          <div class="rr-card__meta">2012 Toyota Highlander</div>
        </button>
        <button type="button" class="rr-card rr-card--year rr-card--vin rr-card--clickable" data-vin="1FA6P8TH2F5410015" onclick="document.getElementById('vin-input').value=this.dataset.vin;document.getElementById('vin-input').dispatchEvent(new Event('input'))">
          <div class="rr-card__title">1FA6P8TH2F5410015</div>
          <div class="rr-card__meta">2015 Ford Mustang</div>
        </button>
        <button type="button" class="rr-card rr-card--year rr-card--vin rr-card--clickable" data-vin="3VW2K7AJ4FM200000" onclick="document.getElementById('vin-input').value=this.dataset.vin;document.getElementById('vin-input').dispatchEvent(new Event('input'))">
          <div class="rr-card__title">3VW2K7AJ4FM200000</div>
          <div class="rr-card__meta">2015 Volkswagen Jetta</div>
        </button>
      </div>
    </section>

    <section style="margin-bottom: var(--space-16);">
      <h2 class="rr-label" style="margin-bottom: var(--space-6);">Privacy Notice</h2>
      <div class="rr-prose">
        <p>We send your VIN to NHTSA for lookup or decoding. This form keeps it out of the page URL and partner links.</p>
      </div>
    </section>

    <script>
      (function(){
        var form=document.getElementById('vin-form');
        var results=document.getElementById('vin-results');
        if(!form||!results)return;
        var status=document.getElementById('vin-status');
        var aff=document.getElementById('vin-aff-cta');
        var sequence=0;
        function resetLookup(){
          sequence++;
          if(aff)aff.hidden=true;
          results.hidden=true;
          results.innerHTML='';
          status.textContent='';
        }
        form.vin.addEventListener('input',function(){
          resetLookup();
          var start=this.selectionStart,end=this.selectionEnd;
          var upper=this.value.toUpperCase();
          if(this.value!==upper){
            this.value=upper;
            if(start!==null&&end!==null)this.setSelectionRange(start,end);
          }
        });
        form.addEventListener('submit',function(e){
          e.preventDefault();
          var vin=form.vin.value.toUpperCase().trim();
          form.vin.value=vin;
          if(vin.length!==17)return;
          if(window.rrTrack)window.rrTrack('vin_lookup_started');
          resetLookup();
          var requestId=sequence;
          results.hidden=false;
          results.focus();
          results.innerHTML='<p class="rr-body">Checking NHTSA database…</p>';
          fetch('/api/vin-lookup',{method:'POST',body:new URLSearchParams({vin:vin}),cache:'no-store'})
            .then(function(r){return r.json()})
            .then(function(data){
              if(requestId!==sequence)return;
              if(!data.error&&!Array.isArray(data.recalls))throw new Error('Missing recall records');
              var official='<p><a class="rr-btn rr-btn--primary" href="https://www.nhtsa.gov/recalls" target="_blank" rel="noopener noreferrer">Check VIN-specific Open Recalls at NHTSA (Free) →</a></p>';
              var modelYear=data.scope!=='vin';
              var notice=modelYear?'<p class="rr-body"><strong>Model-year records.</strong> These records do not show which recalls are still open for your VIN. Confirm your VIN with NHTSA or the manufacturer.</p>':'';
              if(data.error){
                status.textContent=data.error;
                if(window.rrTrack)window.rrTrack('vin_lookup_failed');
                results.innerHTML='<p class="rr-body rr-body--error">'+escHtml(data.error)+'</p>'+official;
                return;
              }
              if(window.rrTrack)window.rrTrack(modelYear?'vin_lookup_model_year':'vin_lookup_vin');
              status.textContent=data.recalls.length+(modelYear?' model-year filings. Check open recalls with NHTSA.':' open recalls.');
              if(aff)aff.hidden=false;
              if(!data.recalls||data.recalls.length===0){
                results.innerHTML=notice+official+'<div class="rr-empty"><h2 class="rr-empty__title">'+(modelYear?'No Model-Year Filings Found':'No Open Recalls')+'</h2><p class="rr-empty__text">'+(modelYear?'No model-year recall records were returned. This does not confirm your VIN has no open recalls.':'NHTSA returned no open recalls for this VIN.')+'</p></div>'+(data.checklistHtml||'');
                return;
              }
              var html='<div class="rr-readout-list"><h2 class="rr-label" style="margin-bottom:var(--space-6)">'+data.recalls.length+(modelYear?' Model-Year Recall':' Open Recall')+((data.recalls.length!==1)?'s':'')+'</h2>';
              data.recalls.forEach(function(r){
                html+='<article class="rr-readout"><div class="rr-readout__header"><div class="rr-readout__meta"><span class="rr-readout__title-link">'+escHtml(r.component)+'</span><span class="rr-readout__date">Campaign '+escHtml(r.campaign)+'</span></div></div><div class="rr-readout__body"><p>'+escHtml(r.summary)+'</p></div></article>';
              });
              html+='</div>';
              results.innerHTML=notice+(data.warningsHtml||'')+official+(data.checklistHtml||'')+html;
            })
            .catch(function(){
              if(requestId!==sequence)return;
              status.textContent='VIN lookup unavailable. Check with NHTSA.';
              if(window.rrTrack)window.rrTrack('vin_lookup_failed');
              results.innerHTML='<p class="rr-body rr-body--error">Unable to check VIN. Please try again later.</p>'+
                '<p><a href="https://www.nhtsa.gov/recalls">Check open recalls directly with NHTSA →</a></p>';
            });
        });
        function escHtml(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}
      })();
    </script>
  `;
}
