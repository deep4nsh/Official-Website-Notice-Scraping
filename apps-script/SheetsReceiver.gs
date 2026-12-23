/**
 * Optional Google Apps Script Web App Receiver for Official Tracker format.
 * Deploy as Web App (Execute as: Me, Who has access: Anyone) and set
 * SHEETS_WEBHOOK_URL in GitHub Actions / .env if not using a Service Account.
 */
const RECEIVER_SPREADSHEET_ID = '1Svi75eGhoj0FuvrMWcdvELET6EcfUDq2yjAxOHuQw6E';
const RECEIVER_SHEET_NAME = 'Sheet1';
const RECEIVER_PW_CATEGORIES = ["Board Exam + CUET","Defence","Defence Offline","Foundation","NEET-JEE","Pre-Foundation","State Board","Vernacular","ACCA","BDS","CA","CA Final","CA Offline","CFA","CLAT","Commerce","CS","CUET PG","Design Wallah","IELTS","IIT JAM + CSIR NET","IPMAT","MBA","NEET PG","NIMCET","Nursing","Pharma","SB Commerce","UGC Net","AE JE","Agriculture Wallah","GATE","Judiciary","UPSC Offline","State PSC - BPSC","State PSC - MPPSC","State PSC - MPSC","State PSC - OPSC","State PSC - UPPSC","State PSC - RAS","UPSC","SSC","State Exams","Banking","JAIIB & CAIIB","Teaching","State PSC - WBPSC","Govt Exam - Offline","Railways","Career Kaptain","Test Series","Power Batch","Skills","PW IOI","SOH","AcadFly","Medharthi","Devices","PW Academy","Govt Partnership","E-COM","Curious Junior - Fundo","VP","PS","TC","PW Talks","LexGlobal","CBSE Science","CBSE Arts","PIOTT","PiTAB","Learnx","Vernacular english","Earners","Paramedical","Gurukulam","Xylem - Online","KP","UC - Offline","UC - Online","Penpencil","Finz","Bothra","Preponline","PW Foundation","Subsi Others","Subsi misc.","Ineuron","Kay Lifestyle","BIG","Saarthi","Sheryians (Associate)","CAP","G2V","CLM","Moengage","PR","Influencer - Affiliates","OPS","PW Product Testing","GYAANE","Olympiad","Others","Superclass","Disha","BFSI","PUNJAB EXAMS","School of Startup(pwsos)","PW books","Chess","Semester prep","CAREER_PASS","Gmat","Particulars","Overall Marketing","PW(w/o subs)","Brand Marketing","Direct Marketing"];

function applyReceiverCategoryDropdown_(sheet) {
  const maxRows = Math.max(sheet.getMaxRows(), 2);
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(RECEIVER_PW_CATEGORIES, true)
    .setAllowInvalid(true)
    .build();
  sheet.getRange(2, 1, maxRows - 1, 1).setDataValidation(rule);
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    if (rows.length === 0) {
      return ContentService.createTextOutput(JSON.stringify({ ok: true, appended: 0 }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    let appended = 0;
    try {
      const ss = SpreadsheetApp.openById(RECEIVER_SPREADSHEET_ID);
      const sheet = ss.getSheetByName(RECEIVER_SHEET_NAME) || ss.getSheets()[0];

      const existingHashes = new Set();
      const lastRow = sheet.getLastRow();
      if (lastRow >= 2) {
        const hashCol = sheet.getRange(2, 9, lastRow - 1, 1).getValues();
        for (let i = 0; i < hashCol.length; i++) {
          const h = String(hashCol[i][0] || '').trim().toLowerCase();
          if (h) existingHashes.add(h);
        }
      }

      const uniqueRows = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const h = String((row && row[8]) || '').trim().toLowerCase();
        if (h && existingHashes.has(h)) continue;
        if (h) existingHashes.add(h);
        uniqueRows.push(row);
      }

      if (uniqueRows.length > 0) {
        sheet.insertRowsBefore(2, uniqueRows.length);
        const range = sheet.getRange(2, 1, uniqueRows.length, uniqueRows[0].length);
        range.setValues(uniqueRows);
        range.setBackground('#FFFFFF').setFontColor('#000000').setFontWeight('normal');
        applyReceiverCategoryDropdown_(sheet);
        appended = uniqueRows.length;
      }
    } finally {
      lock.releaseLock();
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: true, appended }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
