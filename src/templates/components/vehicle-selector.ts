import { escapeHtml } from '../../lib/utils';
import { ASSET_VERSION } from '../../lib/constants';
export function vehicleSelector(makes: {name:string;slug:string}[]): string {
 return `<div class="rr-vehicle-selector">
 <div role="tablist" aria-label="Recall lookup method"><button type="button" role="tab" id="vehicle-tab" aria-controls="vehicle-panel" aria-selected="true">By Vehicle</button><button type="button" role="tab" id="keyword-tab" aria-controls="keyword-panel" aria-selected="false" tabindex="-1">By Keyword</button></div>
 <form id="vehicle-panel" role="tabpanel" aria-labelledby="vehicle-tab" action="/search" method="get">
 <label>Make <select id="vehicle-make" required><option value="">Select make</option>${makes.map(m=>`<option value="${escapeHtml(m.slug)}">${escapeHtml(m.name)}</option>`).join('')}</select></label>
 <label>Model <select id="vehicle-model" required disabled><option value="">Select model</option></select></label>
 <label>Year <select id="vehicle-year" required disabled><option value="">Select year</option></select></label>
 <button type="submit" class="rr-btn rr-btn--primary" disabled>Check Recalls →</button><p id="vehicle-status" role="status"></p></form>
 <form id="keyword-panel" role="tabpanel" aria-labelledby="keyword-tab" action="/search" method="get" hidden>
 <label for="rr-global-search">Make, model and year</label><div class="rr-hero__search-wrap"><input id="rr-global-search" role="combobox" aria-autocomplete="list" aria-controls="rr-global-search-results" aria-expanded="false" name="q" maxlength="100" class="rr-hero__search" placeholder="2023 Honda Accord" autocomplete="off" required><div id="rr-global-search-results" role="listbox" aria-label="Vehicle suggestions" class="rr-hero__search-results" hidden></div></div><button class="rr-btn rr-btn--primary">Search →</button><span id="rr-search-status" role="status"></span></form>
 <p><a href="/vin-lookup">Look up recalls by VIN →</a></p><noscript><style>.rr-vehicle-selector [role="tablist"],#vehicle-panel{display:none!important}</style><form class="rr-lookup" action="/search"><label>Make, model or year <input name="q" minlength="2" maxlength="100" required></label><button class="rr-btn rr-btn--primary">Search</button></form></noscript></div><script src="/vehicle-selector.js?v=${ASSET_VERSION}" defer></script>`;
}
