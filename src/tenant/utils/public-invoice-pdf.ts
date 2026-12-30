import PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';

type PdfInvoiceItem = {
  product?: { name?: string; skuCode?: string } | null;
  productFlavour?: { flavour?: { name?: string } | null } | null;
  productPricing?: {
    tradePrice?: number | string;
    uom?: { name?: string } | null;
  } | null;
  quantity?: number;
  discountPercentage?: number;
  discountAmount?: number;
  tradeOffer?: number;
  totalAmount?: number;
};

type PdfInvoicePayload = {
  tenantCode: string;
  currency: string;
  business: {
    businessName: string;
    address: string;
    contactPhone: string;
    customerSupportNumber: string;
    ntn: string;
    logoUrl: string;
  };
  balances: {
    previousBalance: number;
    thisBill: number;
    currentBalance: number;
  };
  order: {
    id: string;
    orderNumber: string;
    orderDate: Date | string;
    deliveredDate?: Date | string | null;
    dueDate?: Date | string | null;
    orderTotal?: number;
    discountAmount?: number;
    totalAmount?: number;
    taxPercentage?: number;
    taxAmount?: number;
    retailer?: { shopName?: string; phone?: string; address?: string } | null;
    salesman?: { name?: string } | null;
    items?: PdfInvoiceItem[];
  };
  publicUrl: string;
};

const ONES = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function twoDigits(value: number) {
  if (value < 20) return ONES[value];
  const ten = Math.floor(value / 10);
  const one = value % 10;
  return one ? `${TENS[ten]}-${ONES[one]}` : TENS[ten];
}

function threeDigits(value: number) {
  const hundred = Math.floor(value / 100);
  const rest = value % 100;
  if (hundred && rest) return `${ONES[hundred]} hundred ${twoDigits(rest)}`;
  if (hundred) return `${ONES[hundred]} hundred`;
  return twoDigits(rest);
}

function indianWords(value: number): string {
  if (value === 0) return 'zero';
  const crore = Math.floor(value / 10000000);
  const lakh = Math.floor((value % 10000000) / 100000);
  const thousand = Math.floor((value % 100000) / 1000);
  const rest = value % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${indianWords(crore)} crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} thousand`);
  if (rest) parts.push(threeDigits(rest));
  return parts.join(' ');
}

function amountInRupeesWords(value: number) {
  const absolute = Math.abs(Number.isFinite(value) ? value : 0);
  const whole = Math.floor(absolute);
  const fraction = Math.round((absolute - whole) * 100);
  const prefix = value < 0 ? 'Minus ' : '';
  const rupees = `${prefix}Rupees ${indianWords(whole)}`;
  if (!fraction) return `${rupees} only`;
  return `${rupees} and ${indianWords(fraction)} paisa only`;
}

function money(value: unknown) {
  const numeric = Number(value);
  const amount = Number.isFinite(numeric) ? numeric : 0;
  return amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function qtyText(value: unknown) {
  const numeric = Number(value);
  const amount = Number.isFinite(numeric) ? numeric : 0;
  return Number.isInteger(amount) ? String(amount) : money(amount);
}

function formatDate(value?: Date | string | null) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

async function fetchImage(url: string) {
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

export async function buildPublicInvoicePdf(payload: PdfInvoicePayload) {
  const order = payload.order;
  const items = order.items ?? [];
  const invoiceNo = order.orderNumber || '-';
  const invoiceDate = formatDate(order.deliveredDate || order.orderDate);
  const dueDate = formatDate(order.dueDate);
  const subtotal = Number(order.orderTotal) || items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.productPricing?.tradePrice || 0), 0);
  const lineDiscount = items.reduce((sum, item) => sum + Number(item.discountAmount || 0), 0);
  const totalDiscount = lineDiscount + Number(order.discountAmount || 0);
  const taxPercentage = Number(order.taxPercentage) || 0;
  const taxAmount = Number(order.taxAmount) || 0;
  const grandTotal = Number(order.totalAmount) || 0;
  const showTax = taxPercentage > 0 || taxAmount > 0;
  const currencyLabel = (payload.currency || 'PKR').toUpperCase() === 'PKR' ? 'PKR (Rs)' : payload.currency;
  const logo = await fetchImage(payload.business.logoUrl);
  const qrBuffer = payload.publicUrl
    ? await QRCode.toBuffer(payload.publicUrl, { type: 'png', width: 140, margin: 1 })
    : null;

  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk) => chunks.push(chunk as Buffer));

  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = 36;
  const right = 559;
  const width = right - left;
  let y = 36;

  if (logo) {
    try {
      doc.image(logo, left, y, { fit: [54, 54] });
    } catch {
      // Skip unreadable logos.
    }
  }

  doc.fillColor('#1f2937').font('Helvetica-Bold').fontSize(18).text(payload.business.businessName || '-', left + 64, y, { width: 280 });
  doc.font('Helvetica').fontSize(9).fillColor('#4b5563');
  let brandY = y + 22;
  if (payload.business.ntn) {
    doc.text(`NTN | STRN ${payload.business.ntn}`, left + 64, brandY, { width: 280 });
    brandY += 12;
  }
  if (payload.business.address) {
    doc.text(payload.business.address, left + 64, brandY, { width: 280 });
    brandY += 12;
  }
  const contact = [
    payload.business.contactPhone ? `Mobile ${payload.business.contactPhone}` : '',
    payload.business.customerSupportNumber && payload.business.customerSupportNumber !== payload.business.contactPhone
      ? `Customer support ${payload.business.customerSupportNumber}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (contact) doc.text(contact, left + 64, brandY, { width: 280 });

  doc.fillColor('#1f2937').font('Helvetica-Bold').fontSize(20).text('Sale Invoice', 360, y, { width: 199, align: 'right' });
  doc.fillColor('#9786ee').fontSize(11).text(`No. ${invoiceNo}`, 360, y + 26, { width: 199, align: 'right' });

  y = 104;
  doc.moveTo(left, y).lineTo(right, y).strokeColor('#9786ee').lineWidth(2).stroke();
  y += 14;

  doc.roundedRect(left, y, 250, 92, 8).fill('#f4f0ff');
  doc.roundedRect(left + 262, y, 261, 92, 8).fill('#f4f0ff');
  doc.fillColor('#6b7280').font('Helvetica-Bold').fontSize(8).text('BILL TO', left + 10, y + 8);
  doc.fillColor('#1f2937').fontSize(12).text(order.retailer?.shopName || '-', left + 10, y + 22, { width: 230 });
  doc.font('Helvetica').fontSize(9).fillColor('#6b7280');
  if (order.retailer?.address) doc.text(order.retailer.address, left + 10, y + 40, { width: 230 });
  if (order.retailer?.phone) doc.text(`Contact ${order.retailer.phone}`, left + 10, y + 64, { width: 230 });

  const detailsX = left + 272;
  doc.fillColor('#6b7280').font('Helvetica-Bold').fontSize(8).text('INVOICE DETAILS', detailsX, y + 8);
  const detailCols = [detailsX, detailsX + 86, detailsX + 172];
  const drawDetail = (label: string, value: string, col: number, rowY: number) => {
    doc.fillColor('#6b7280').font('Helvetica').fontSize(8).text(label, detailCols[col], rowY, { width: 82 });
    doc.fillColor('#1f2937').font('Helvetica-Bold').fontSize(9).text(value || '-', detailCols[col], rowY + 11, { width: 82 });
  };
  drawDetail('Salesman', order.salesman?.name || '-', 0, y + 24);
  drawDetail('Order no.', invoiceNo, 1, y + 24);
  drawDetail('Currency', currencyLabel, 0, y + 56);
  drawDetail('Invoice date', invoiceDate, 1, y + 56);
  drawDetail('Due date', dueDate, 2, y + 56);

  y += 108;
  const cols = [
    { x: left, w: 22, label: '#', align: 'left' as const },
    { x: left + 22, w: 168, label: 'Description', align: 'left' as const },
    { x: left + 190, w: 48, label: 'Qty', align: 'right' as const },
    { x: left + 238, w: 58, label: 'Unit price', align: 'right' as const },
    { x: left + 296, w: 42, label: 'Disc. %', align: 'right' as const },
    { x: left + 338, w: 52, label: 'Discount', align: 'right' as const },
    { x: left + 390, w: 58, label: 'Trade offer', align: 'right' as const },
    { x: left + 448, w: 75, label: 'Amount', align: 'right' as const },
  ];

  const drawTableHeader = () => {
    doc.fillColor('#6b7280').font('Helvetica-Bold').fontSize(8);
    cols.forEach((col) => doc.text(col.label, col.x, y, { width: col.w, align: col.align }));
    y += 14;
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#d1d5db').lineWidth(1).stroke();
    y += 6;
  };

  drawTableHeader();

  items.forEach((item, index) => {
    const name = `${item.product?.name || '-'}${item.product?.skuCode ? ` (${item.product.skuCode})` : ''}`;
    const flavour = item.productFlavour?.flavour?.name || '';
    const rowHeight = flavour ? 28 : 18;
    if (y + rowHeight > 760) {
      doc.addPage();
      y = 36;
      drawTableHeader();
    }
    doc.fillColor('#1f2937').font('Helvetica').fontSize(8);
    doc.text(String(index + 1), cols[0].x, y, { width: cols[0].w });
    doc.font('Helvetica-Bold').text(name.toUpperCase(), cols[1].x, y, { width: cols[1].w });
    if (flavour) doc.font('Helvetica').fillColor('#6b7280').text(`(${flavour})`, cols[1].x, y + 11, { width: cols[1].w });
    doc.fillColor('#1f2937').font('Helvetica');
    const unit = item.productPricing?.uom?.name || 'pcs';
    doc.text(`${qtyText(item.quantity)} ${unit}`, cols[2].x, y, { width: cols[2].w, align: 'right' });
    doc.text(money(item.productPricing?.tradePrice), cols[3].x, y, { width: cols[3].w, align: 'right' });
    doc.text(Number(item.discountPercentage) > 0 ? `${item.discountPercentage}%` : '-', cols[4].x, y, { width: cols[4].w, align: 'right' });
    doc.text(money(item.discountAmount), cols[5].x, y, { width: cols[5].w, align: 'right' });
    doc.text(money(item.tradeOffer), cols[6].x, y, { width: cols[6].w, align: 'right' });
    doc.text(money(item.totalAmount), cols[7].x, y, { width: cols[7].w, align: 'right' });
    y += rowHeight;
    doc.moveTo(left, y - 4).lineTo(right, y - 4).strokeColor('#e5e7eb').lineWidth(0.6).stroke();
  });

  y += 8;
  if (qrBuffer) doc.image(qrBuffer, left, y, { width: 72, height: 72 });
  doc.fillColor('#6b7280').font('Helvetica-Bold').fontSize(8).text('AMOUNT IN WORDS', left + (qrBuffer ? 84 : 0), y);
  doc.fillColor('#1f2937').font('Helvetica-Bold').fontSize(9).text(amountInRupeesWords(grandTotal), left + (qrBuffer ? 84 : 0), y + 14, {
    width: 230,
  });

  const totalsX = 370;
  const drawTotal = (label: string, value: string, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#1f2937');
    doc.text(label, totalsX, y, { width: 90 });
    doc.text(value, totalsX + 90, y, { width: 99, align: 'right' });
    y += 14;
  };
  const totalsStart = y;
  drawTotal('Total', money(subtotal));
  drawTotal('Less discount', money(totalDiscount));
  if (showTax) drawTotal(`Tax (${taxPercentage}%)`, money(taxAmount));
  doc.moveTo(totalsX, y).lineTo(right, y).strokeColor('#111827').stroke();
  y += 6;
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#1f2937').text('TOTAL AMOUNT', totalsX, y, { width: 90 });
  doc.fillColor('#9786ee').text(`Rs ${money(grandTotal)}`, totalsX + 90, y, { width: 99, align: 'right' });
  y = Math.max(y + 28, totalsStart + 86);

  doc.roundedRect(left, y, width, 48, 8).fill('#9786ee');
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
  doc.text('PREVIOUS BALANCE', left + 12, y + 10);
  doc.text('THIS BILL', left + 190, y + 10);
  doc.text('CURRENT BALANCE', left + 360, y + 10, { width: 150, align: 'right' });
  doc.fontSize(11);
  doc.text(money(payload.balances.previousBalance), left + 12, y + 24);
  doc.text('+', left + 160, y + 24);
  doc.text(money(payload.balances.thisBill), left + 190, y + 24);
  doc.text('=', left + 330, y + 24);
  doc.text(`Rs ${money(payload.balances.currentBalance)}`, left + 360, y + 24, { width: 150, align: 'right' });

  y += 62;
  doc.fillColor('#374151').font('Helvetica-Bold').fontSize(9).text('Disclaimer: Please do not pay any amount without invoice', left, y);
  y += 36;
  const signWidth = 160;
  const signX = right - signWidth;
  doc.moveTo(signX, y).lineTo(right, y).strokeColor('#1f2937').lineWidth(1).stroke();
  doc.fillColor('#374151').font('Helvetica-Bold').fontSize(9).text('Retailer Signature', signX, y + 6, { width: signWidth, align: 'center' });
  y += 28;
  doc.fillColor('#6b7280').font('Helvetica').fontSize(9).text('Page 1/1', left, y);
  y += 14;
  doc.text('Powered by salesvince.com', left, y);

  doc.end();
  return done;
}
