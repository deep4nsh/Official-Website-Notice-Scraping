/**
 * Apps Script Bridge: Official Tracker -> Scraper to Velocity (Columns A:I only)
 * Runs on a time-driven trigger (e.g. every 15 minutes) directly inside Google Sheets.
 * Deduplicates on Task ID (Col B) and Source Link (Col I) so no row is ever pushed twice.
 */
const OFFICIAL_TRACKER_ID = '1Svi75eGhoj0FuvrMWcdvELET6EcfUDq2yjAxOHuQw6E';
const VELOCITY_SHEET_ID = '1MMcF2siWax5hJ-Mibjf-WJXo7lrxSpVKclVsKcKTFWo';
const SHEET_NAME = 'Sheet1';
const VELOCITY_PW_CATEGORIES = ["Board Exam + CUET","Defence","Defence Offline","Foundation","NEET-JEE","Pre-Foundation","State Board","Vernacular","ACCA","BDS","CA","CA Final","CA Offline","CFA","CLAT","Commerce","CS","CUET PG","Design Wallah","IELTS","IIT JAM + CSIR NET","IPMAT","MBA","NEET PG","NIMCET","Nursing","Pharma","SB Commerce","UGC Net","AE JE","Agriculture Wallah","GATE","Judiciary","UPSC Offline","State PSC - BPSC","State PSC - MPPSC","State PSC - MPSC","State PSC - OPSC","State PSC - UPPSC","State PSC - RAS","UPSC","SSC","State Exams","Banking","JAIIB & CAIIB","Teaching","State PSC - WBPSC","Govt Exam - Offline","Railways","Career Kaptain","Test Series","Power Batch","Skills","PW IOI","SOH","AcadFly","Medharthi","Devices","PW Academy","Govt Partnership","E-COM","Curious Junior - Fundo","VP","PS","TC","PW Talks","LexGlobal","CBSE Science","CBSE Arts","PIOTT","PiTAB","Learnx","Vernacular english","Earners","Paramedical","Gurukulam","Xylem - Online","KP","UC - Offline","UC - Online","Penpencil","Finz","Bothra","Preponline","PW Foundation","Subsi Others","Subsi misc.","Ineuron","Kay Lifestyle","BIG","Saarthi","Sheryians (Associate)","CAP","G2V","CLM","Moengage","PR","Influencer - Affiliates","OPS","PW Product Testing","GYAANE","Olympiad","Others","Superclass","Disha","BFSI","PUNJAB EXAMS","School of Startup(pwsos)","PW books","Chess","Semester prep","CAREER_PASS","Gmat","Particulars","Overall Marketing","PW(w/o subs)","Brand Marketing","Direct Marketing"];
const OLD_TO_PW_CATEGORY = {"SSC":"SSC","RRB":"Railways","NEET":"NEET-JEE","NEET Counselling (MCC)":"NEET-JEE","JEE Main":"NEET-JEE","JEE Advanced":"NEET-JEE","CA":"CA","CBSE":"Board Exam + CUET","CS":"CS","Olympiad (IOQM)":"Olympiad","Olympiad (IAPT)":"Olympiad","Olympiad (SOF)":"Olympiad","UGC NET":"UGC Net","CSIR NET":"IIT JAM + CSIR NET","GAT-B / BET":"IIT JAM + CSIR NET","CUET PG":"CUET PG","NIMCET":"NIMCET","IIT JAM":"IIT JAM + CSIR NET","GPAT":"Pharma","AIIMS":"Nursing","RRB Apply":"Railways","CTET":"Teaching","BPSC":"State PSC - BPSC","UPESSC":"Teaching","UPSC":"UPSC","NIFT":"Design Wallah","UCEED":"Design Wallah","NID":"Design Wallah","NATA":"Design Wallah","MBA (CAT)":"MBA","GMAT":"Gmat","MHT-CET / MAH CET":"NEET-JEE","MBA (SNAP)":"MBA","MBA (XAT)":"MBA","MBA (NMAT)":"MBA","GATE":"GATE","UPPSC":"State PSC - UPPSC","MPSC":"State PSC - MPSC","MPPSC":"State PSC - MPPSC","OPSC":"State PSC - OPSC","RPSC":"State PSC - RAS","RSSB Rajasthan":"State Exams","UPSSSC":"State Exams","Banking (IBPS)":"Banking","LAW (CLAT)":"CLAT","LAW (AILET / NLU Delhi)":"CLAT","LAW (SLAT)":"CLAT","NEET PG / NBE":"NEET PG","AIIMS Advertisement":"Nursing","CUET UG":"Board Exam + CUET","IELTS (IDP)":"IELTS","LAW (AIBE)":"Judiciary","AIIMS (www)":"Nursing","RUHS Rajasthan":"Nursing","ACCA":"ACCA","CFA":"CFA","IPMAT (JIPMAT)":"IPMAT","Banking (SBI)":"Banking","Banking (RBI)":"Banking","Banking (NABARD)":"Banking","Regulatory (SEBI)":"Banking","Banking (SIDBI)":"Banking","Regulatory (PFRDA)":"Banking","Insurance (IRDAI)":"Banking","Banking (Bank of Baroda)":"Banking","Banking (PNB)":"Banking","Banking (Canara Bank)":"Banking","Banking (Union Bank)":"Banking","Banking (Indian Bank)":"Banking","Banking (Bank of India)":"Banking","Banking (IOB)":"Banking","Banking (Central Bank)":"Banking","Insurance (LIC)":"Banking","Insurance (NICL)":"Banking","Insurance (NIACL)":"Banking","Insurance (UIIC)":"Banking","JAIIB / CAIIB (IIBF)":"JAIIB & CAIIB","JAIIB / CAIIB (IIBF Notice)":"JAIIB & CAIIB","Defence (AFCAT)":"Defence","Defence (Agnipath Vayu)":"Defence","Defence (Indian Army)":"Defence","Defence (Indian Navy)":"Defence","Defence (Coast Guard)":"Defence","Defence (Territorial Army)":"Defence","Defence (AFMC)":"Defence","Defence (DRDO)":"Defence","UP Police (UPPBPB)":"State Exams","Bihar Police (CSBC)":"State Exams","Bihar Police (BPSSC)":"State Exams","UP Vidhan Sabha":"State Exams","Bihar Vidhan Parishad":"State Exams","Bihar B.Ed CET":"Teaching","Bihar D.El.Ed":"Teaching","Karnataka Board (KSEEB)":"State Board","Karnataka PU Board (DPUE)":"State Board","West Bengal Board (WBBSE)":"State Board","West Bengal HS (WBCHSE)":"State Board","WBJEEB":"NEET-JEE","WBMCC":"NEET-JEE","Gujarat Board (GSEB)":"State Board","Gujarat Board (GSEB Service)":"State Board","CG Board (CGBSE)":"State Board","Odisha Board (BSE)":"State Board","Odisha HS (CHSE)":"State Board","OJEE":"NEET-JEE","Agriculture (OUAT)":"Agriculture Wallah","Assam Board (SEBA)":"State Board","Assam HS (AHSEC)":"State Board","Maharashtra Board":"State Board","UP State Board (UPMSP)":"State Board","Bihar Board Inter":"State Board","Bihar State Board":"State Board","RBSE Rajasthan":"State Board","Jharkhand Board (JAC)":"State Board","MP Board (MPBSE)":"State Board","JKBOSE":"State Board","Kerala DHSE":"State Board","Kerala Board":"State Board","Tamil Nadu Board":"State Board","AP Inter Board (BIEAP)":"State Board","AP SSC Board (BSEAP)":"State Board","Telangana SSC (BSE)":"State Board","Telangana Inter (TGBIE)":"State Board"};

function mapCategory_(rawCat) {
  const c = String(rawCat || '').trim();
  return OLD_TO_PW_CATEGORY[c] || c;
}

function applyVelocityCategoryDropdown_(sheet) {
  const maxRows = Math.max(sheet.getMaxRows(), 2);
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(VELOCITY_PW_CATEGORIES, true)
    .setAllowInvalid(true)
    .build();
  sheet.getRange(2, 3, maxRows - 1, 1).setDataValidation(rule);
}

function classifyContentType_(headline) {
  const h = String(headline || '');
  if (/\b(result|merit\s*list|score\s*card|scorecard|marks|shortlist|cutoff|cut-off|frta|allocation)\b/i.test(h)) return 'Result';
  if (/\b(admit\s*card|hall\s*ticket|call\s*letter|city\s*intimation|e-admit)\b/i.test(h)) return 'Admit Card';
  if (/\b(answer\s*key|response\s*sheet|question\s*paper|objection)\b/i.test(h)) return 'Answer Key';
  if (/\b(schedule|date\s*sheet|datesheet|time\s*table|timetable|calendar|exam\s*date|postponed|rescheduled)\b/i.test(h)) return 'Exam Schedule';
  if (/\b(vacancy|vacancies|recruitment|advertisement|advt|online\s*form|application\s*form|re-?open|registration)\b/i.test(h)) return 'Vacancy';
  return 'Notification';
}

function toIsoYmd_(noticeDate, scrapeDate) {
  if (noticeDate instanceof Date && !isNaN(noticeDate.getTime())) {
    return Utilities.formatDate(noticeDate, 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  const n = String(noticeDate || '').trim();
  const dmy = n.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  if (scrapeDate instanceof Date && !isNaN(scrapeDate.getTime())) {
    return Utilities.formatDate(scrapeDate, 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  const s = String(scrapeDate || '').trim();
  const ymd = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (ymd) return ymd[1];
  return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
}

function syncOfficialTrackerToVelocity() {
  const srcSheet = SpreadsheetApp.openById(OFFICIAL_TRACKER_ID).getSheetByName(SHEET_NAME);
  const dstSheet = SpreadsheetApp.openById(VELOCITY_SHEET_ID).getSheetByName(SHEET_NAME);

  const srcLast = srcSheet.getLastRow();
  if (srcLast < 2) return;
  const srcValues = srcSheet.getRange(2, 1, srcLast - 1, 9).getValues();

  const dstLast = dstSheet.getLastRow();
  const seenIds = new Set();
  const seenLinks = new Set();
  if (dstLast >= 2) {
    const props = PropertiesService.getScriptProperties();
    if (!props.getProperty('CONTENT_TYPE_CLEARED_V1')) {
      dstSheet.getRange(2, 6, dstLast - 1, 1).clearContent();
      props.setProperty('CONTENT_TYPE_CLEARED_V1', '1');
    }
    const existing = dstSheet.getRange(2, 2, dstLast - 1, 8).getValues(); // B:I
    let lastBackfillTs = 0;
    let backfillCount = 0;
    let catBackfillCount = 0;
    const updatedColB = [];
    const updatedColC = [];

    for (const r of existing) {
      let id = String(r[0] || '').trim();
      if (id && !id.startsWith('NSR')) {
        let ts = Date.now();
        if (ts <= lastBackfillTs) ts = lastBackfillTs + 1;
        lastBackfillTs = ts;
        id = 'NSR' + ts.toString(36).toUpperCase();
        while (seenIds.has(id.toLowerCase())) {
          lastBackfillTs += 1;
          id = 'NSR' + lastBackfillTs.toString(36).toUpperCase();
        }
        backfillCount++;
      }
      const rawCat = String(r[1] || '').trim();
      const mappedCat = mapCategory_(rawCat);
      if (mappedCat !== rawCat) catBackfillCount++;

      updatedColB.push([id]);
      updatedColC.push([mappedCat]);
      if (id) seenIds.add(id.toLowerCase());
      if (r[7]) seenLinks.add(String(r[7]).trim().toLowerCase());
    }

    if (backfillCount > 0) {
      dstSheet.getRange(2, 2, updatedColB.length, 1).setValues(updatedColB);
    }
    if (catBackfillCount > 0) {
      dstSheet.getRange(2, 3, updatedColC.length, 1).setValues(updatedColC);
    }
  }

  const toAppend = [];
  let lastTs = 0;
  for (const r of srcValues) {
    const [category, scrapeDate, noticeDate, headline, pdfPath] = r;
    if (!headline || !pdfPath) continue;
    const cleanUrl = String(pdfPath).trim().replace(/ /g, '%20');

    if (seenLinks.has(cleanUrl.toLowerCase())) continue;

    let ts = Date.now();
    if (ts <= lastTs) ts = lastTs + 1;
    lastTs = ts;
    let taskId = 'NSR' + ts.toString(36).toUpperCase();
    while (seenIds.has(taskId.toLowerCase())) {
      lastTs += 1;
      taskId = 'NSR' + lastTs.toString(36).toUpperCase();
    }

    seenIds.add(taskId.toLowerCase());
    seenLinks.add(cleanUrl.toLowerCase());

    toAppend.push([
      toIsoYmd_(noticeDate, scrapeDate), // A: Date
      taskId,                            // B: Task ID
      mapCategory_(category),            // C: Category
      'Main',                            // D: Sub Category
      '',                                // E: SEO SPOC
      '',                                // F: Content Type
      String(headline).trim(),           // G: Topic / Primary Keyword
      '',                                // H: Secondary & LongTail KWs
      cleanUrl,                          // I: Source Link
    ]);
  }

  if (toAppend.length > 0) {
    const startRow = Math.max(dstLast + 1, 2);
    const range = dstSheet.getRange(startRow, 1, toAppend.length, 9);
    range.setValues(toAppend);
    range.setBackground('#FFFFFF').setFontColor('#000000').setFontWeight('normal');
  }

  const finalLast = dstSheet.getLastRow();
  if (finalLast >= 2) {
    dstSheet.getRange(2, 1, finalLast - 1, 1).setNumberFormat('yyyy-mm-dd');
    dstSheet.getRange(2, 1, finalLast - 1, 9).sort([{ column: 1, ascending: true }]);
  }
  applyVelocityCategoryDropdown_(dstSheet);
}
