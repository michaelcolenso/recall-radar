const MOPAR='https://www.mopar.com/en-us/my-vehicle/recalls/search.html';
const GM='https://www.gm.com/recall-updates';
// Official OEM recall/service entry points; reviewed December 2026.
const OEM: Record<string,string> = {
 acura:'https://owners.acura.com/service-maintenance/recalls',
 audi:'https://web.audiusa.com/recall/',
 bmw:'https://www.bmwusa.com/safety-and-emission-recalls.html',
 buick:GM,
 cadillac:GM,
 chevrolet:GM,
 chrysler:MOPAR,
 dodge:MOPAR,
 ford:'https://www.ford.com/support/recalls/',
 gmc:GM,
 honda:'https://owners.honda.com/service-maintenance/recalls',
 hyundai:'https://autoservice.hyundaiusa.com/campaignhome',
 infiniti:'https://www.infinitiusa.com/recalls-vin.html',
 jeep:MOPAR,
 kia:'https://owners.kia.com/us/en/recalls.html',
 'land-rover':'https://www.landroverusa.com/ownership/recall-lookup.html',
 lexus:'https://www.toyota.com/recall/',
 lincoln:'https://www.lincoln.com/support/recalls/',
 mazda:'https://www.mazdarecallinfo.com/',
 'mercedes-benz':'https://www.mbusa.com/en/recall',
 mini:'https://www.miniusa.com/owners/tools-support/recall.html',
 mitsubishi:'https://www.mitsubishicars.com/recalls',
 nissan:'https://www.nissanusa.com/recalls-vin.html',
 porsche:'https://recall.porsche.com/',
 ram:MOPAR,
 subaru:'https://www.subaru.com/recalls.html',
 tesla:'https://service.tesla.com/vin-recall-search',
 toyota:'https://www.toyota.com/recall/',
 volkswagen:'https://www.vw.com/en/owners-and-services/about-my-vehicle/recalls.html',
 volvo:'https://www.volvocars.com/us/l/recall/',
};
export function officialRecallUrl(makeSlug: string): string | undefined {return OEM[makeSlug];}
export function recallServiceDetails(remedy: string): {phone?:string;code?:string} {
 const numberWording=remedy.match(/\bnumber(?:s)?\s+for\s+this\s+recall\s+(?:is|are)\s+([A-Z0-9-]{2,15})\b/i)?.[1];
 const code=numberWording ?? remedy.match(/(?:recall\s+(?:number|numbers|code)|(?:manufacturer|FCA)(?:'s)?\s+recall(?:\s+(?:number|code))?)\s*(?:is|are|:|#)?\s*([A-Z0-9][A-Z0-9-]{1,14})\b/i)?.[1];
 return {
  phone:remedy.match(/\b1[- .]?\d{3}[- .]?\d{3}[- .]?\d{4}\b/)?.[0] ?? remedy.match(/\b\d{3}[- .]\d{3}[- .]\d{4}\b/)?.[0],
  code:code && /\d/.test(code) ? code : undefined,
 };
}
