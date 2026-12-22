/**
 * Apps Script Bridge: Official Tracker -> Scraper to Velocity (Columns A:I only)
 * Runs on a time-driven trigger (e.g. every 15 minutes) directly inside Google Sheets.
 * Deduplicates on Task ID (Col B) and Source Link (Col I) so no row is ever pushed twice.
 */
const OFFICIAL_TRACKER_ID = 'YOUR_OFFICIAL_TRACKER_SHEET_ID';
const VELOCITY_SHEET_ID = 'YOUR_VELOCITY_SHEET_ID';
const SHEET_NAME = 'Sheet1';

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
  const n = String(noticeDate || '').trim();
  const dmy = n.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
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
    const existing = dstSheet.getRange(2, 2, dstLast - 1, 8).getValues(); // B:I
    let lastBackfillTs = 0;
    let backfillCount = 0;
    const updatedColB = [];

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
      updatedColB.push([id]);
      if (id) seenIds.add(id.toLowerCase());
      if (r[7]) seenLinks.add(String(r[7]).trim().toLowerCase());
    }

    if (backfillCount > 0) {
      dstSheet.getRange(2, 2, updatedColB.length, 1).setValues(updatedColB);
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
      String(category).trim(),           // C: Category
      'Main',                            // D: Sub Category
      '',                                // E: SEO SPOC
      classifyContentType_(headline),    // F: Content Type
      String(headline).trim(),           // G: Topic / Primary Keyword
      '',                                // H: Secondary & LongTail KWs
      cleanUrl,                          // I: Source Link
    ]);
  }

  if (toAppend.length > 0) {
    dstSheet.insertRowsBefore(2, toAppend.length);
    const range = dstSheet.getRange(2, 1, toAppend.length, 9);
    range.setValues(toAppend);
    range.setBackground('#FFFFFF').setFontColor('#000000').setFontWeight('normal');
    dstSheet.getRange(2, 1, toAppend.length, 1).setNumberFormat('yyyy-mm-dd');
  }
}
