// Geography helpers: Cloudflare colo code -> country -> flag emoji.
//
// Cloudflare runs 340+ data centers ("colos"); the worker executes in the colo
// nearest to the visitor and every request carries `request.cf.colo` (e.g.
// "FRA"). Mapping that code to a country gives a truthful "where is this
// connection served from" label, which the panel shows next to users and
// optionally prefixes config names with that country's flag.
//
// COLO_DATA is generated from Cloudflare's public status feed
// (https://www.cloudflarestatus.com/api/v2/components.json) and lists every
// colo code with the ISO 3166-1 alpha-2 country of the data center.
//
// NOTE: choosing an exit country is not possible on Cloudflare Workers: the
// edge is selected by Cloudflare from the visitor's network, and Cloudflare's
// anycast IPs belong to Cloudflare (they geolocate mostly to the US in public
// GeoIP databases). So flags here describe the serving colo, not a chosen exit.

const COLO_DATA =
  "AAE:DZ ABJ:CI ABQ:US ACC:GH ACX:CN ADB:TR ADD:ET ADL:AU AGR:IN AIP:IN AKL:NZ AKX:KZ ALA:KZ ALG:DZ AMD:IN AMM:JO AMS:NL ANC:US ARI:CL ARN:SE ARU:BR ASK:CI ASU:PY ATH:GR ATL:US AUS:US AVA:CN BAH:BH BAQ:CO BBI:IN BCN:ES BDQ:IN BEG:RS BEL:BR BEY:LB BGI:BB BGR:US BGW:IQ BKK:TH BLR:IN BNA:US BNE:AU BOD:FR BOG:CO BOM:IN BOS:US BRU:BE BSB:BR BSR:IQ BTS:SK BUD:HU BWN:BN CAI:EG CAN:CN CAW:BR CBR:AU CCU:IN CDG:FR CEB:PH CFC:BR CGB:BR CGD:CN CGK:ID CGO:CN CGP:BD CGY:PH CHC:NZ CJB:IN CKG:CN CLE:US CLO:CO CLT:US CMB:LK CMH:US CNF:BR CNN:IN CNX:TH COK:IN COR:AR CPH:DK CPT:ZA CRK:PH CSX:CN CTU:CN CVG:US CWB:BR CZL:DZ CZX:CN DAC:BD DAD:VN DAR:TZ DEL:IN DEN:US DFW:US DKR:SN DLA:CM DLC:CN DME:RU DMM:SA DOH:QA DPS:ID DTW:US DUB:IE DUR:ZA DUS:DE DXB:AE DYU:TJ EBB:UG EBL:IQ EVN:AM EWR:US EZE:AR FCO:IT FIH:CD FLN:BR FOC:CN FOR:BR FRA:DE FRU:KG FSD:US FUK:JP FUO:CN GBE:BW GDL:MX GEO:GY GIG:BR GND:GD GOT:SE GRU:BR GUA:GT GUM:GU GVA:CH GYD:AZ GYE:EC GYN:BR HAK:CN HAM:DE HAN:VN HBA:AU HEL:FI HFA:IL HGH:CN HKG:HK HNL:US HRE:ZW HYD:IN HYN:CN IAD:US IAH:US ICN:KR IND:US ISB:PK IST:TR ISU:IQ IXC:IN JAI:IN JAX:US JDO:BR JED:SA JHB:MY JIB:DJ JNB:ZA JOG:ID JOI:BR JRG:IN JXG:CN KBP:UA KCH:MY KEF:IS KGL:RW KHH:TW KHI:PK KHN:CN KIN:JM KIV:MD KIX:JP KMG:CN KNU:IN KTM:NP KUL:MY KWE:CN KWI:KW LAD:AO LAS:US LAX:US LCA:CY LED:RU LHE:PK LHR:GB LHW:CN LIM:PE LIS:PT LJU:SI LLK:AZ LLW:MW LOS:NG LPB:BO LUH:IN LUN:ZM LUX:LU LYA:CN LYS:FR MAA:IN MAD:ES MAN:GB MAO:BR MBA:KE MCI:US MCT:OM MDE:CO MEL:AU MEM:US MEX:MX MFM:MO MIA:US MLA:MT MLE:MV MLG:ID MNL:PH MPM:MZ MRS:FR MRU:MU MSP:US MSQ:BY MTY:MX MUC:DE MXP:IT NAG:IN NBO:KE NJF:IQ NOU:NC NQN:AR NQZ:KZ NRT:JP NVT:BR OKA:JP OKC:US OMA:US ORD:US ORF:US ORN:DZ OSL:NO OTP:RO OUA:BF PAT:IN PBH:BT PBM:SR PDX:US PER:AU PHL:US PHX:US PIT:US PKX:CN PMO:IT PMW:BR PNH:KH PNQ:IN POA:BR POS:TT PPT:PF PRG:CZ PRN:XK PTY:PA QRO:MX QWJ:BR RAO:BR RDU:US REC:BR RIC:US RIX:LV RUH:SA RUN:RE SAN:US SAP:HN SAT:US SCL:CL SDQ:DO SEA:US SFO:US SGN:VN SHA:CN SIN:SG SJC:US SJK:BR SJO:CR SJP:BR SJU:PR SJW:CN SKG:GR SKP:MK SLC:US SMF:US SOD:BR SOF:BG SSA:BR STI:DO STL:US STR:DE SUV:FJ SYD:AU SZX:CN TAO:CN TBS:GE TEN:CN TEZ:IN TGU:HN TIA:AL TLH:US TLL:EE TLV:IL TNA:CN TNR:MG TPA:US TPE:TW TUN:TN TXL:DE TYN:CN UDI:BR UDR:IN UIO:EC ULN:MN URT:TH VCP:BR VIE:AT VIX:BR VNO:LT VTE:LA WAW:PL WDH:NA WLG:NZ WRO:PL WUH:CN XAP:BR XFN:CN XIY:CN XNH:IQ YHZ:CA YUL:CA YVR:CA YWG:CA YXE:CA YYC:CA YYZ:CA ZAG:HR ZDM:PS ZRH:CH";

const COLO_COUNTRY = new Map();
for (const pair of COLO_DATA.split(" ")) {
  const i = pair.indexOf(":");
  if (i > 0) COLO_COUNTRY.set(pair.slice(0, i), pair.slice(i + 1));
}

// Full ISO 3166-1 alpha-2 list (used to validate the optional manual flag).
const ISO_CODES = new Set(
  ("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW").split(" ")
);

// How we refer to these regions in Persian, aligned with official PRC naming.
const NAME_OVERRIDES = {
  TW: "تایوان، چین",
  HK: "هنگ‌کنگ، چین",
  MO: "ماکائو، چین",
};

/** Converts an ISO 3166-1 alpha-2 country code to its flag emoji ("" if invalid). */
export function flagOf(cc) {
  const s = String(cc || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(s)) return "";
  return String.fromCodePoint(0x1f1e6 + s.charCodeAt(0) - 65, 0x1f1e6 + s.charCodeAt(1) - 65);
}

/** Returns the ISO country code served by a Cloudflare colo ("" if unknown). */
export function countryOfColo(colo) {
  const c = String(colo || "").trim().toUpperCase();
  if (!c) return "";
  return COLO_COUNTRY.get(c) || "";
}

/** Returns a flag emoji for a Cloudflare colo code ("🌐" when unknown). */
export function coloFlag(colo) {
  const cc = countryOfColo(colo);
  return cc ? flagOf(cc) : "🌐";
}

/** True when `cc` is a known ISO 3166-1 alpha-2 code. */
export function isCountryCode(cc) {
  return ISO_CODES.has(String(cc || "").toUpperCase());
}

/**
 * Normalises the `flag_mode` setting:
 *   "auto"  -> flag of the Cloudflare colo serving the request (default)
 *   "off"   -> no flag
 *   "XX"    -> fixed ISO country flag chosen by the admin
 * Returns null for invalid input.
 */
export function normalizeFlagMode(raw) {
  const v = String(raw == null ? "" : raw).trim();
  if (!v || v.toLowerCase() === "auto") return "auto";
  if (v.toLowerCase() === "off" || v.toLowerCase() === "none") return "off";
  const up = v.toUpperCase();
  if (up.length === 2 && ISO_CODES.has(up)) return up;
  return null;
}

/** Geo summary for a request: serving colo, visitor country and their flags. */
export function requestGeo(request) {
  try {
    const cf = (request && request.cf) || {};
    const colo = String(cf.colo || "").trim().toUpperCase();
    const country = String(cf.country || "").trim().toUpperCase();
    const edgeCountry = countryOfColo(colo);
    return {
      colo,
      country: isCountryCode(country) ? country : "",
      edge_country: edgeCountry,
      edge_flag: edgeCountry ? flagOf(edgeCountry) : "",
    };
  } catch {
    return { colo: "", country: "", edge_country: "", edge_flag: "" };
  }
}

/** Flag for the colo serving this request ("" when request.cf is unavailable). */
export function requestColoFlag(request) {
  return requestGeo(request).edge_flag;
}

/** Flag prefix to put in config names for this request according to settings. */
export function flagPrefixFor(request, settings) {
  const mode = normalizeFlagMode(settings && settings.flag_mode) || "auto";
  if (mode === "off") return "";
  if (mode !== "auto") return flagOf(mode);
  return requestGeo(request).edge_flag;
}

/** Persian display name of a country (falls back to the code). */
export function countryNameFa(cc) {
  const s = String(cc || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(s)) return "";
  if (NAME_OVERRIDES[s]) return NAME_OVERRIDES[s];
  try {
    const dn = new Intl.DisplayNames(["fa"], { type: "region" });
    return dn.of(s) || s;
  } catch {
    return s;
  }
}
