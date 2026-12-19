/**
 * Optional Google Apps Script Web App Receiver for Official Tracker format.
 * Deploy as Web App (Execute as: Me, Who has access: Anyone) and set
 * SHEETS_WEBHOOK_URL in GitHub Actions / .env if not using a Service Account.
 */
const RECEIVER_SPREADSHEET_ID = 'YOUR_SPREADSHEET_ID';
const RECEIVER_SHEET_NAME = 'Sheet1';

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
