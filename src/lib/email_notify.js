import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

export const DEFAULT_SENDER = 'deepansh.gupta@pw.live';

export const DEFAULT_RECIPIENTS = [
  'manoj.kumar10@pw.live',
  'kundan.mishra@pw.live',
  'nitish.kumar10@pw.live',
  'praphul.singh@pw.live',
  'lavkesh.singh@pw.live',
  'priyanka.dahima@pw.live',
  'roshni.yadav@pw.live',
  'divya.sharma3@pw.live',
  'nazish.fatima@pw.live',
  'supriya.shrivastava@pw.live',
  'varnika.srivastava@pw.live',
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSheetUrls() {
  const velocityUrl =
    process.env.VELOCITY_SHEET_URL ||
    (process.env.VELOCITY_SHEET_ID
      ? `https://docs.google.com/spreadsheets/d/${process.env.VELOCITY_SHEET_ID}/edit`
      : '');
  const scraperUrl =
    process.env.SCRAPER_SHEET_URL ||
    (process.env.SPREADSHEET_ID
      ? `https://docs.google.com/spreadsheets/d/${process.env.SPREADSHEET_ID}/edit`
      : '');
  return { velocityUrl, scraperUrl };
}

function formatIstTimestamp(date = new Date()) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function buildUniqueSubject(notice, uniqueTag) {
  const category = String(notice.Category || 'Official Portal').trim();
  const rawHeadline = String(notice.headline || 'New Notice Update').replace(/\s+/g, ' ').trim();
  const shortHeadline = rawHeadline.length > 72 ? `${rawHeadline.slice(0, 69)}...` : rawHeadline;
  return `[New Notice] ${category} — ${shortHeadline} [${uniqueTag}]`;
}

function buildNoticeHtml(notice, { velocityUrl, scraperUrl, sentAtIst }) {
  const category = escapeHtml(notice.Category || 'Official Portal');
  const template = escapeHtml(notice.Template || 'others');
  const headline = escapeHtml(notice.headline || '');
  const noticeDate = escapeHtml(notice['Notice Date'] || 'Not specified');
  const scrapeDate = escapeHtml(notice['Scrape Date'] || '');
  const hashId = escapeHtml(notice['Hash ID'] || '');
  const noticeUrl = escapeHtml(notice.pdfPath || '#');
  const isPdf = /\.pdf(\?|$)/i.test(notice.pdfPath || '');
  const primaryBtnLabel = isPdf ? 'Open Official PDF' : 'Open Official Notice';

  const actionButtons = [
    `<a href="${noticeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#2563EB;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:8px;margin-right:10px;margin-bottom:8px;">${primaryBtnLabel} &rarr;</a>`,
  ];

  if (velocityUrl) {
    actionButtons.push(
      `<a href="${escapeHtml(velocityUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#059669;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:8px;margin-right:10px;margin-bottom:8px;">Open Scraper to Velocity Sheet</a>`
    );
  }

  if (scraperUrl) {
    actionButtons.push(
      `<a href="${escapeHtml(scraperUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background-color:#F1F5F9;color:#1E293B;border:1px solid #CBD5E1;text-decoration:none;font-weight:600;font-size:14px;padding:11px 18px;border-radius:8px;margin-bottom:8px;">Open Scraper Format Sheet</a>`
    );
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Official Notice Update</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F6F9;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background-color:#FFFFFF;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(15,23,42,0.05);">
          <!-- Header -->
          <tr>
            <td style="background-color:#0F172A;padding:20px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#94A3B8;">Official Website Notice Scraper</div>
                    <div style="font-size:18px;font-weight:700;color:#FFFFFF;margin-top:4px;">New Notice Detected</div>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;background-color:#1E293B;color:#CBD5E1;font-size:12px;padding:6px 10px;border-radius:6px;border:1px solid #334155;">${escapeHtml(sentAtIst)} IST</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Badges -->
          <tr>
            <td style="padding:24px 28px 0 28px;">
              <span style="display:inline-block;background-color:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;margin-right:8px;margin-bottom:6px;">${category}</span>
              <span style="display:inline-block;background-color:#F0FDF4;color:#15803D;border:1px solid #BBF7D0;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;margin-bottom:6px;">${template}</span>
            </td>
          </tr>

          <!-- Full Headline -->
          <tr>
            <td style="padding:16px 28px 20px 28px;">
              <div style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#64748B;margin-bottom:6px;">Full Notice Headline</div>
              <div style="font-size:18px;line-height:1.5;font-weight:700;color:#0F172A;">${headline}</div>
            </td>
          </tr>

          <!-- Metadata Box -->
          <tr>
            <td style="padding:0 28px 24px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
                <tr>
                  <td width="50%" style="padding:12px 16px;border-bottom:1px solid #E2E8F0;border-right:1px solid #E2E8F0;">
                    <div style="font-size:11px;font-weight:600;text-transform:uppercase;color:#64748B;">Notice Date</div>
                    <div style="font-size:14px;font-weight:600;color:#0F172A;margin-top:2px;">${noticeDate}</div>
                  </td>
                  <td width="50%" style="padding:12px 16px;border-bottom:1px solid #E2E8F0;">
                    <div style="font-size:11px;font-weight:600;text-transform:uppercase;color:#64748B;">Scrape Date (UTC)</div>
                    <div style="font-size:14px;font-weight:600;color:#0F172A;margin-top:2px;">${scrapeDate}</div>
                  </td>
                </tr>
                <tr>
                  <td width="50%" style="padding:12px 16px;border-right:1px solid #E2E8F0;">
                    <div style="font-size:11px;font-weight:600;text-transform:uppercase;color:#64748B;">Template</div>
                    <div style="font-size:13px;font-weight:500;color:#334155;margin-top:2px;">${template}</div>
                  </td>
                  <td width="50%" style="padding:12px 16px;">
                    <div style="font-size:11px;font-weight:600;text-transform:uppercase;color:#64748B;">Hash ID</div>
                    <div style="font-size:13px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#334155;margin-top:2px;">${hashId || '—'}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Action Buttons -->
          <tr>
            <td style="padding:0 28px 24px 28px;">
              ${actionButtons.join('\n              ')}
            </td>
          </tr>

          <!-- Direct URL fallback -->
          <tr>
            <td style="padding:16px 28px;background-color:#F8FAFC;border-top:1px solid #E2E8F0;">
              <div style="font-size:12px;color:#475569;word-break:break-all;">
                <strong>Direct Source Link:</strong>
                <a href="${noticeUrl}" style="color:#2563EB;text-decoration:underline;">${noticeUrl}</a>
              </div>
              ${
                velocityUrl
                  ? `<div style="font-size:12px;color:#475569;word-break:break-all;margin-top:6px;">
                <strong>Scraper to Velocity Sheet:</strong>
                <a href="${escapeHtml(velocityUrl)}" style="color:#059669;text-decoration:underline;">${escapeHtml(velocityUrl)}</a>
              </div>`
                  : ''
              }
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildNoticeText(notice, { velocityUrl, scraperUrl, sentAtIst }) {
  const lines = [
    `Official Website Notice Scraper — New Notice Detected (${sentAtIst} IST)`,
    ``,
    `Category:    ${notice.Category || ''}`,
    `Template:    ${notice.Template || ''}`,
    `Notice Date: ${notice['Notice Date'] || 'Not specified'}`,
    `Scrape Date: ${notice['Scrape Date'] || ''}`,
    `Hash ID:     ${notice['Hash ID'] || ''}`,
    ``,
    `Headline:`,
    `${notice.headline || ''}`,
    ``,
    `Official Notice / PDF: ${notice.pdfPath || ''}`,
  ];
  if (velocityUrl) lines.push(`Scraper to Velocity Sheet: ${velocityUrl}`);
  if (scraperUrl) lines.push(`Scraper Format Sheet:      ${scraperUrl}`);
  return lines.join('\n');
}

/**
 * Send one standalone (non-threaded) email per new notice via Gmail SMTP.
 * Uses unique Subject, Message-ID, and X-Entity-Ref-ID so Gmail never threads messages.
 */
export async function sendNoticeEmails(notices, options = {}) {
  if (!Array.isArray(notices) || notices.length === 0) {
    return { sent: 0, skipped: true, reason: 'no_notices' };
  }

  const smtpUser = options.user || process.env.SMTP_USER || DEFAULT_SENDER;
  const rawPass = options.pass || process.env.SMTP_APP_PASSWORD || '';
  const smtpPass = rawPass.replace(/\s+/g, '');

  if (!smtpPass) {
    console.log('[email] SMTP_APP_PASSWORD not set; skipping email notifications.');
    return { sent: 0, skipped: true, reason: 'missing_credentials' };
  }

  const envRecipients = (process.env.EMAIL_RECIPIENTS || '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  const recipients =
    Array.isArray(options.recipients) && options.recipients.length > 0
      ? options.recipients
      : envRecipients.length > 0
        ? envRecipients
        : DEFAULT_RECIPIENTS;

  const maxPerRun = Number(options.maxPerRun || process.env.EMAIL_MAX_PER_RUN || 25);
  const toSend = notices.slice(0, maxPerRun);
  const { velocityUrl, scraperUrl } = getSheetUrls();

  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
  });

  let sent = 0;
  const errors = [];

  for (const notice of toSend) {
    const uniqueSuffix = crypto.randomBytes(3).toString('hex');
    const shortHash = String(notice['Hash ID'] || uniqueSuffix).slice(0, 6);
    const uniqueTag = `${shortHash}-${uniqueSuffix}`;
    const sentAtIst = formatIstTimestamp(new Date());

    const subject = buildUniqueSubject(notice, uniqueTag);
    const html = buildNoticeHtml(notice, { velocityUrl, scraperUrl, sentAtIst });
    const text = buildNoticeText(notice, { velocityUrl, scraperUrl, sentAtIst });
    const messageId = `<notice-${uniqueTag}-${Date.now()}@pw.live>`;

    try {
      await transporter.sendMail({
        from: `"Official Notice Scraper" <${smtpUser}>`,
        to: recipients.join(', '),
        subject,
        text,
        html,
        messageId,
        headers: {
          'X-Entity-Ref-ID': `${uniqueTag}-${Date.now()}`,
        },
      });
      sent++;
    } catch (err) {
      errors.push(`${notice.Category || 'unknown'}: ${err.message}`);
      console.error(`[email] Failed to send notice mail (${uniqueTag}): ${err.message}`);
    }
  }

  return { sent, total: toSend.length, truncated: notices.length - toSend.length, errors };
}
