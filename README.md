# Official Website Notice Scraping

Isolated, schema-driven pipeline for scraping **official government, commission, board, and exam portals** with high accuracy and zero reliance on 3rd-party news aggregators.

## Target Output Schema (`Official Tracker format`)

Every extracted notice is normalized and validated to match the 9-column Google Sheet schema:

| Column | Type | Description |
|---|---|---|
| `Category` | string | Mapped exam/board category (e.g. `SSC`, `UPSC`, `BPSC`, `NEET`, `CA`) |
| `Scrape Date` | `YYYY-MM-DD HH:mm:ss` | Timestamp when the scraper captured the notice |
| `Notice Date` | `DD/MM/YYYY` | Official publication/notice date from the portal (when available) |
| `headline` | string | Clean, HTML-entity-decoded official notice title |
| `pdfPath` | string (URL) | Absolute URL to the official PDF or notice page |
| `Sequence` | string / number | Optional ordering sequence |
| `Template` | string | Optional template identifier |
| `Type` | string | Processing status (e.g. `Processed`) |
| `Hash ID` | string (16-char hex) | Deterministic SHA-256 hash of `pdfPath` for deduplication & verification |

## Architecture (3-Tier Official Portal Strategy)

1. **Tier 1 — Native JSON / REST / XHR APIs:** Direct structured API calls (e.g. `ssc.gov.in`, `mpsc.gov.in`).
2. **Tier 2 — Deterministic HTML / ASP.NET Parsers:** Per-portal CSS/table/list selectors with relative-to-absolute URL resolution.
3. **Tier 3 — Headless Browser (Playwright) / Network Intercept:** Used only for JS-rendered SPAs or strict WAF-protected portals.
