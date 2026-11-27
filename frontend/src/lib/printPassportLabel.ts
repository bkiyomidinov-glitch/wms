import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";
import type { PassportRead } from "@/types/api";
import { formatProductionDate, formatQty } from "@/lib/utils";

function escapeHtml(text: string | null | undefined): string {
  if (!text) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatLabelQty(value: string | number | null | undefined, unit?: string): string {
  return formatQty(value, unit).replace(/\u00A0/g, " ");
}

async function resolveLogoDataUrl(url: string): Promise<string> {
  try {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok) return url;
    const blob = await res.blob();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else resolve(url);
      };
      reader.onerror = () => resolve(url);
      reader.readAsDataURL(blob);
    });
  } catch {
    return url;
  }
}

function diamondSvg(checked: boolean): string {
  return `<svg width="26" height="26" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg" style="display:block;flex-shrink:0;">
    <polygon points="18,2 34,18 18,34 2,18" fill="none" stroke="#000" stroke-width="2.2" />
    ${
      checked
        ? `<path d="M11 18.5 L16 23.5 L25.5 13" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" />`
        : ""
    }
  </svg>`;
}

/**
 * Собирает HTML-разметку одной этикетки 100x65 мм с QR-кодом в верхнем правом углу.
 */
export function buildLabelSheetHtml(passport: PassportRead, logoSrc: string): string {
  const stateLower = (passport.current_state || "").toLowerCase();
  const isFrozen = stateLower.includes("замороз");
  const isChilled =
    !isFrozen &&
    (stateLower.includes("охлажд") || stateLower.includes("парн") || stateLower === "");

  const prodType = (passport.current_product_type || "").trim();
  const prodName = (passport.product_name || "").trim();
  const productDisplay =
    prodType && !prodName.toLowerCase().includes(prodType.toLowerCase())
      ? `${prodType} — ${prodName}`
      : prodName || prodType || "Продукция";

  const cleanQty = formatLabelQty(passport.current_qty, passport.unit_name);
  const formattedDate = formatProductionDate(passport.production_date);
  const responsible = (passport.current_storage_responsible || "—").trim();
  const qrPayload = (passport.qr_payload || `PKZ:${passport.passport_code}`).trim();

  const qrSvgMarkup = renderToStaticMarkup(
    createElement(QRCodeSVG, {
      value: qrPayload,
      size: 72,
      level: "M",
      bgColor: "#ffffff",
      fgColor: "#000000",
      marginSize: 1,
    })
  );

  return `
    <div class="label-sheet">
      <table class="label-grid">
        <colgroup>
          <col style="width: 32%;" />
          <col style="width: 42%;" />
          <col style="width: 26%;" />
        </colgroup>
        <tbody>
          <tr class="state-row">
            <td rowspan="2" class="logo-cell">
              <img class="logo-img" src="${logoSrc}" alt="POKIZA" />
            </td>
            <td class="state-cell">
              <div class="state-row-inner">
                <span class="state-text">Охлаждёнка</span>
                ${diamondSvg(isChilled)}
              </div>
            </td>
            <td rowspan="2" class="qr-cell">
              <div class="qr-wrap">
                ${qrSvgMarkup}
                <div class="qr-caption">${escapeHtml(qrPayload)}</div>
              </div>
            </td>
          </tr>
          <tr class="state-row">
            <td class="state-cell">
              <div class="state-row-inner">
                <span class="state-text">Заморозка</span>
                ${diamondSvg(isFrozen)}
              </div>
            </td>
          </tr>
          <tr class="field-row">
            <td class="field-label">Вид продукции</td>
            <td colspan="2" class="field-value">${escapeHtml(productDisplay)}</td>
          </tr>
          <tr class="field-row">
            <td class="field-label">№ партии</td>
            <td colspan="2" class="field-value">${escapeHtml(passport.passport_code)}</td>
          </tr>
          <tr class="field-row">
            <td class="field-label">Количество</td>
            <td colspan="2" class="field-value">${escapeHtml(cleanQty)}</td>
          </tr>
          <tr class="field-row">
            <td class="field-label">Дата<br/>изготовления</td>
            <td colspan="2" class="field-value">${escapeHtml(formattedDate)}</td>
          </tr>
          <tr class="field-row">
            <td class="field-label">Ответственный<br/>за хранение</td>
            <td colspan="2" class="field-value">${escapeHtml(responsible)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;
}

/**
 * Пакетная печать 1..N этикеток паспортов (100x65 мм, термопринтер TSC DC2700)
 * в одном скрытом iframe с QR-кодом в верхнем правом углу каждой этикетки.
 */
export async function printPassportLabels(passports: PassportRead[]): Promise<void> {
  if (!passports || passports.length === 0) return;

  const logoAbsUrl = `${window.location.origin}/pokiza-label-logo.jfif`;
  const logoSrc = await resolveLogoDataUrl(logoAbsUrl);
  const sheetsMarkup = passports.map((p) => buildLabelSheetHtml(p, logoSrc)).join("\n");

  const html = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <title></title>
    <style>
      @page {
        size: 100mm 65mm;
        margin: 0 !important;
      }
      * {
        box-sizing: border-box;
      }
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100mm;
        background: #ffffff;
        color: #000000;
        font-family: Arial, Helvetica, sans-serif;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .label-sheet {
        width: 100mm;
        height: 65mm;
        padding: 2mm;
        display: flex;
        align-items: stretch;
        justify-content: stretch;
        background: #ffffff;
        page-break-inside: avoid;
        break-inside: avoid;
        page-break-after: always;
        break-after: page;
      }
      .label-sheet:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      table.label-grid {
        width: 100%;
        height: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        border: 2px solid #000000;
        background: #ffffff;
      }
      table.label-grid td {
        border: 1.5px solid #000000;
        background: #ffffff;
        color: #000000;
        padding: 0;
        vertical-align: middle;
        overflow: hidden;
      }
      .logo-cell {
        height: 38%;
        text-align: center;
        vertical-align: middle;
        padding: 2px !important;
      }
      .logo-img {
        max-width: 90%;
        max-height: 90%;
        object-fit: contain;
        filter: grayscale(100%) contrast(180%);
        display: block;
        margin: 0 auto;
      }
      .state-row {
        height: 19%;
      }
      .state-cell {
        padding: 0 7px !important;
      }
      .state-row-inner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        height: 100%;
        gap: 4px;
      }
      .state-text {
        font-size: 14.5px;
        font-weight: 600;
        line-height: 1.1;
        color: #000000;
        white-space: nowrap;
      }
      .qr-cell {
        height: 38%;
        text-align: center;
        vertical-align: middle;
        padding: 1.5px 2px !important;
        background: #ffffff;
      }
      .qr-wrap {
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 1px;
      }
      .qr-wrap svg {
        width: 17.5mm;
        height: 17.5mm;
        display: block;
        shape-rendering: crispEdges;
      }
      .qr-caption {
        font-family: "Courier New", Courier, monospace;
        font-size: 7px;
        font-weight: 700;
        line-height: 1.05;
        color: #000000;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .field-row {
        height: 12.4%;
      }
      .field-label {
        text-align: center;
        vertical-align: middle;
        font-size: 9.5px;
        font-weight: 700;
        line-height: 1.1;
        padding: 1px 3px !important;
      }
      .field-value {
        text-align: left;
        vertical-align: middle;
        padding: 1px 6px 1px 7px !important;
        font-size: 12.5px;
        font-weight: 700;
        line-height: 1.15;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
    </style>
  </head>
  <body>
    ${sheetsMarkup}
  </body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.left = "-10000px";
  iframe.style.top = "0";
  iframe.style.width = "100mm";
  iframe.style.height = "65mm";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    document.body.removeChild(iframe);
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const imgs = Array.from(doc.querySelectorAll("img.logo-img")) as HTMLImageElement[];
  await Promise.all(
    imgs.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          const timer = window.setTimeout(resolve, 1500);
          img.onload = () => {
            window.clearTimeout(timer);
            resolve();
          };
          img.onerror = () => {
            window.clearTimeout(timer);
            resolve();
          };
        })
    )
  );

  await new Promise<void>((r) => window.setTimeout(r, 60));

  const cleanup = () => {
    if (iframe.parentNode) {
      iframe.parentNode.removeChild(iframe);
    }
  };

  win.onafterprint = cleanup;
  window.setTimeout(cleanup, 60_000);

  win.focus();
  win.print();
}

/**
 * Печать одной этикетки паспорта 1 в 1 (100x65 мм, термопринтер TSC DC2700).
 */
export async function printPassportLabel(passport: PassportRead): Promise<void> {
  await printPassportLabels([passport]);
}
