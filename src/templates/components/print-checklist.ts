import { escapeHtml } from '../../lib/utils';
import { recallServiceDetails } from '../../lib/dealers';
export interface ChecklistRecall {campaign:string;component:string;remedy:string}
export function printChecklist(vehicle:string,recalls:ChecklistRecall[]): string {
 return `<button type="button" class="rr-btn rr-btn--primary rr-print-button" onclick="window.print()">Download / Print Recall Checklist</button><section class="rr-print-checklist" hidden><h1>Recall &amp; Buyer Checklist</h1>${safetyWarnings(recalls)}<p><strong>${escapeHtml(vehicle)}</strong> · ${recalls.length} recorded campaigns · Prepared ${new Date().toISOString().slice(0,10)}</p><p>Model-year records do not confirm VIN eligibility or completed repairs. Ask your dealer to check your VIN and the original filing's safety instructions.</p><table><thead><tr><th>Done</th><th>NHTSA Campaign</th><th>OEM Recall</th><th>Component</th></tr></thead><tbody>${recalls.map(r=>`<tr><td>☐</td><td>${escapeHtml(r.campaign)}</td><td>${escapeHtml(recallServiceDetails(r.remedy).code || 'Ask dealer')}</td><td>${escapeHtml(r.component.slice(0,65))}</td></tr>`).join('')}</tbody></table><p>☐ Confirm open recalls by VIN &nbsp; ☐ Confirm coverage and schedule repairs &nbsp; ☐ Keep completed repair orders</p><p>Buying used? ☐ Check title / accident / odometer history &nbsp; ☐ Arrange an independent inspection</p><p>VIN: __________________________ Dealer / appointment: __________________________</p><p>Source: NHTSA via RecalledRides.com. Use your browser's Save as PDF option for a digital copy.</p></section>`;
}

// Surface the original directive, including any conditions on the affected vehicles.
export function safetyWarnings(recalls: Pick<ChecklistRecall, "campaign" | "remedy">[]): string {
  const warnings = recalls.flatMap(({campaign, remedy}) => {
    const instructions = (remedy || "").split(/(?<=[.!?])\s+/).filter(sentence =>
      /\b(?:do not drive|not to drive|should not (?:be driven|drive)|stop driving|park(?:ed|ing)? (?:the (?:vehicle|car)s? )?(?:outside|outdoors|away from))\b/i.test(sentence)
    );
    if (!instructions.length) return [];
    return [`<p><strong>#${escapeHtml(campaign)}</strong> ${escapeHtml(instructions.join(" "))}</p>`];
  });
  if (!warnings.length) return "";
  return `<aside class="rr-card" aria-label="Urgent safety instructions"><h2>Check before driving or parking</h2>
    <p>These instructions apply to affected vehicles. Confirm your VIN with the manufacturer before driving. Ask about safe transport if needed.</p>
    ${warnings.join("")}</aside>`;
}
