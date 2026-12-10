/**
 * Optional Google Apps Script Web App Receiver for Official Tracker format.
 * Deploy as Web App (Execute as: Me, Who has access: Anyone) and set
 * SHEETS_WEBHOOK_URL in GitHub Actions / .env if not using a Service Account.
 */
const SPREADSHEET_ID = '1Svi75eGhoj0FuvrMWcdvELET6EcfUDq2yjAxOHuQw6E';
const SHEET_NAME = 'Sheet1';

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    if (rows.length === 0) {
      return ContentService.createTextOutput(JSON.stringify({ ok: true, appended: 0 }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
    const startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, rows.length, rows[0].length).setValues(rows);

    return ContentService.createTextOutput(JSON.stringify({ ok: true, appended: rows.length }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
