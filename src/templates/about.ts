import { escapeHtml } from "../lib/utils";

export function aboutTemplate(_siteUrl: string, contactEmail?: string): string {
  const email = contactEmail?.trim();
  return `
    <section class="rr-hero">
      <span class="rr-hero__marker" aria-hidden="true">ABOUT RECALLED RIDES</span>
      <h1 class="rr-hero__title">How Recalled Rides Works</h1>
      <p class="rr-hero__subtitle">We translate complex government safety data into clear, actionable recall information every driver can understand.</p>
    </section>

    <section class="rr-body rr-body--large" style="max-width: 680px; margin-top: var(--space-12);">
      <p>Recalled Rides is a high-precision diagnostic tool for vehicle safety. We aggregate complex regulatory data and manufacturer notices into a simplified, actionable interface. Every driver deserves immediate clarity on their vehicle's safety status.</p>

      <h2 class="rr-heading rr-heading--2" style="margin-top: var(--space-16);">Where Our Data Comes From</h2>
      <p>All safety records are sourced directly from the <a href="https://www.nhtsa.gov/" target="_blank" rel="noopener noreferrer">National Highway Traffic Safety Administration (NHTSA)</a>, the U.S. government agency responsible for vehicle safety. We refresh our database daily to ensure you have the latest recall information.</p>

      <h2 class="rr-heading rr-heading--2" style="margin-top: var(--space-16);">How We Simplify Recalls</h2>
      <p>We use AI to translate technical manufacturer language into plain-English summaries that anyone can understand. Every simplified record still links back to the original NHTSA text so you can verify the information yourself.</p>

      <h2 class="rr-heading rr-heading--2" style="margin-top: var(--space-16);">Our Methodology</h2>
      <ul style="margin-top: var(--space-6); margin-bottom: var(--space-8); padding-left: 0; list-style-type: none;">
        <li style="margin-bottom: var(--space-4); border-left: 3px solid var(--accent); padding-left: var(--space-4);">
          <div class="rr-label">Verified Data</div>
          <strong>Official Sources Only:</strong> Every recall links directly to NHTSA public safety records.
        </li>
        <li style="margin-bottom: var(--space-4); border-left: 3px solid var(--accent); padding-left: var(--space-4);">
          <div class="rr-label">Full Transparency</div>
          <strong>Clear Labels:</strong> Simplified text is always marked. Original NHTSA language is never deleted.
        </li>
        <li style="margin-bottom: var(--space-4); border-left: 3px solid var(--accent); padding-left: var(--space-4);">
          <div class="rr-label">Daily Updates</div>
          <strong>Always Current:</strong> Our database checks for new recalls and corrections daily.
        </li>
      </ul>

      <h2 id="risk-grades">How we grade model-year recall history</h2>
      <p>Recalled Rides assigns grades independently. NHTSA supplies the filings. Our score describes the history of a model year, not the chance of a crash or the condition of a particular car.</p>
      <p>Recent and severe filings carry more weight. We give extra weight to filings from the last 24 months and add points for repeated or severe issues. Older filings have less influence, but we keep a minimum score based on the number and severity of campaigns.</p>
      <p>Scores run from 0 to 100. The bands are A+ (0), A (1–3), B (4–12), C (13–34), D (35–69) and F (70–100).</p>
      <p>One high-priority filing or two filings of any kind limit the grade to B or worse. Three filings limit it to C or worse. One critical filing or six total limit it to D or worse. Two critical filings or ten total result in F.</p>
      <p>For example, seven campaigns including two critical ones give a minimum score of 70 and a grade of F. Separate campaigns can cover overlapping groups of vehicles. A car may have had every applicable repair completed and still share that model-year grade. <a href="https://www.nhtsa.gov/recalls">Check outstanding repairs by VIN at NHTSA</a>.</p>

      <h2 id="contact" class="rr-heading rr-heading--2" style="margin-top: var(--space-16);">Contact &amp; Data Requests</h2>
      <p>For privacy requests, never post your email or VIN publicly. Use the unsubscribe link in your alert email to stop alerts.</p>
      <p>${email ? `For private requests, email us at <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>.</p><p>` : ""}For public corrections, open a request on our public <a href="https://github.com/michaelcolenso/recall-radar/issues" target="_blank" rel="noopener noreferrer">GitHub Issues</a> tracker.</p>
      <p>For urgent vehicle safety questions or to confirm open recalls on a specific VIN, contact your authorized dealer or NHTSA's Vehicle Safety Hotline at <a href="tel:18883274236">1-888-327-4236</a>.</p>

      <h2 class="rr-heading rr-heading--2" style="margin-top: var(--space-16);">Legal Notice</h2>
      <p>Recalled Rides is an independent site and is not affiliated with NHTSA or any vehicle manufacturer. Most recall repairs are free. Ask an authorized dealer to confirm coverage for your VIN.</p>
    </section>
  `;
}
