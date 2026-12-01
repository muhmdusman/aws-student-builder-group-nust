'use strict';

/*
 * Certificate geometry, measured from assets/certificate-template.png (2048 x 1582).
 * Right panel: x 1128–1945 (center ~1536).
 * "Proudly present to" ends at y 826; the recognition paragraph starts at y 1038.
 * Adjust NAME to move or resize the name; the rendering code reads only from here.
 */
const CERTIFICATE = { width: 2048, height: 1582 };

const NAME = {
  x: 1536, // horizontal center of the name area
  y: 936, // vertical center of the name (between the two text blocks)
  maxWidth: 640, // widest a line may be (about the width of the paragraph below)
  fontSize: 64, // intended size for short and typical names
  minFontSize: 40, // never shrink below this; wrap to two lines instead
  twoLineFontSize: 50, // size cap when a very long name wraps to two lines
  lineHeight: 1.2, // line spacing for wrapped names
  fontWeight: 500,
  fontFamily: '"Roboto Mono"',
  color: '#ffffff',
  align: 'center',
};

const TEMPLATE_SRC = 'assets/certificate-template.png';
const FILE_PREFIX = 'AWS-SCD-Islamabad-Certificate';

// PDF page: US Letter width (11in), height from the certificate's aspect ratio.
const PDF_PAGE_WIDTH = 792;
const PDF_JPEG_QUALITY = 0.95;

// Latin letters (including accents), spaces, apostrophes, hyphens and periods.
const NAME_PATTERN = /^[\p{Script=Latin}\p{M}][\p{Script=Latin}\p{M} .'’-]*$/u;

const els = {
  form: document.getElementById('certificateForm'),
  nameInput: document.getElementById('nameInput'),
  generateButton: document.getElementById('generateButton'),
  message: document.getElementById('formMessage'),
  result: document.getElementById('result'),
  frame: document.getElementById('certificateFrame'),
  frameNote: document.getElementById('frameNote'),
  canvas: document.getElementById('certificateCanvas'),
  actions: document.getElementById('actions'),
  downloadPngButton: document.getElementById('downloadPngButton'),
  downloadPdfButton: document.getElementById('downloadPdfButton'),
  editButton: document.getElementById('editButton'),
};

const ctx = els.canvas.getContext('2d');

const state = {
  template: null,
  ready: false, // template loaded and font available
  generatedName: '', // name currently rendered on the canvas ('' = nothing generated)
};

/* ---------- Loading ---------- */

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load image: ${src}`));
    img.src = src;
  });
}

function fontString(size) {
  return `${NAME.fontWeight} ${size}px ${NAME.fontFamily}`;
}

// Loads the Roboto Mono subsets needed for `text` and confirms they are usable.
async function ensureFont(text) {
  if (!document.fonts || !document.fonts.load) return true;
  await document.fonts.load(fontString(NAME.fontSize), text);
  return document.fonts.check(fontString(NAME.fontSize), text);
}

/* ---------- Name handling ---------- */

function normalizeName(value) {
  return value
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function validateName(name) {
  if (!name) return 'Please enter your full name.';
  if ((name.match(/\p{L}/gu) || []).length < 2) return 'Please enter your full name.';
  if (!NAME_PATTERN.test(name)) {
    return 'Please use English letters only. Spaces, hyphens, apostrophes and periods are fine.';
  }
  return '';
}

/* ---------- Rendering ---------- */

function measure(c, text, size) {
  c.font = fontString(size);
  return c.measureText(text).width;
}

// Largest size between minFontSize and maxSize at which every line fits maxWidth.
function fitSize(c, lines, maxSize) {
  const widest = Math.max(...lines.map((line) => measure(c, line, maxSize)));
  const size = Math.floor(maxSize * Math.min(1, NAME.maxWidth / widest));
  return Math.max(NAME.minFontSize, size);
}

// Splits a long name into two lines at the space that best balances their widths.
function splitInTwo(c, text) {
  const words = text.split(' ');
  if (words.length < 2) return [text];
  let best = null;
  for (let i = 1; i < words.length; i += 1) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const widest = Math.max(...lines.map((line) => measure(c, line, NAME.fontSize)));
    if (!best || widest < best.widest) best = { lines, widest };
  }
  return best.lines;
}

// Decides font size and line breaks for the name.
function layoutName(c, text) {
  let lines = [text];
  let size = fitSize(c, lines, NAME.fontSize);
  if (measure(c, text, size) > NAME.maxWidth) {
    lines = splitInTwo(c, text);
    size = fitSize(c, lines, NAME.twoLineFontSize);
  }
  return { lines, size };
}

function drawParticipantName(c, text) {
  const { lines, size } = layoutName(c, text);
  const step = size * NAME.lineHeight;
  const firstY = NAME.y - (step * (lines.length - 1)) / 2;

  c.save();
  c.font = fontString(size);
  c.fillStyle = NAME.color;
  c.textAlign = NAME.align;
  c.textBaseline = 'middle';
  lines.forEach((line, i) => {
    // maxWidth is a last-resort guard so a line can never overflow the area.
    c.fillText(line, NAME.x, firstY + i * step, NAME.maxWidth);
  });
  c.restore();
}

function drawCertificate(name) {
  ctx.clearRect(0, 0, CERTIFICATE.width, CERTIFICATE.height);
  ctx.drawImage(state.template, 0, 0, CERTIFICATE.width, CERTIFICATE.height);
  if (name) drawParticipantName(ctx, name);
}

/* ---------- UI state ---------- */

function showMessage(text, type = 'error') {
  els.message.textContent = text;
  els.message.dataset.type = text ? type : '';
}

function setGenerated(name) {
  state.generatedName = name;
  const has = Boolean(name);
  els.actions.hidden = !has;
  els.frame.classList.toggle('is-generated', has);
  els.frame.classList.remove('is-stale');
  els.frameNote.hidden = has;
  els.canvas.setAttribute(
    'aria-label',
    has ? `Certificate of participation for ${name}` : 'Blank certificate template'
  );
}

function setBusy(busy) {
  els.generateButton.disabled = busy || !state.ready;
  els.downloadPngButton.disabled = busy;
  els.downloadPdfButton.disabled = busy;
}

async function generateCertificate() {
  const name = normalizeName(els.nameInput.value);
  els.nameInput.value = name;

  if (!state.ready) {
    showMessage('The certificate template didn’t load. Please refresh the page and try again.');
    return;
  }
  const error = validateName(name);
  if (error) {
    showMessage(error);
    els.nameInput.focus();
    return;
  }

  setBusy(true);
  try {
    if (!(await ensureFont(name))) throw new Error('Font unavailable');
    drawCertificate(name);
    setGenerated(name);
    showMessage('Your certificate is ready. Download it below.', 'success');
    els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch {
    showMessage('We couldn’t load the certificate font. Please check your connection and try again.');
  } finally {
    setBusy(false);
  }
}

/* ---------- Downloads ---------- */

function fileBaseName(name) {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${FILE_PREFIX}-${slug || 'Participant'}`;
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function canvasToBlob(type, quality) {
  return new Promise((resolve, reject) => {
    els.canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Export failed'))), type, quality);
  });
}

function canDownload() {
  if (state.generatedName && state.generatedName === normalizeName(els.nameInput.value)) return true;
  showMessage('Please generate your certificate first.');
  return false;
}

async function downloadPng() {
  if (!canDownload()) return;
  setBusy(true);
  try {
    const blob = await canvasToBlob('image/png');
    saveBlob(blob, `${fileBaseName(state.generatedName)}.png`);
    showMessage('Your PNG certificate is downloading.', 'success');
  } catch {
    showMessage('Something went wrong while creating the PNG. Please try again.');
  } finally {
    setBusy(false);
  }
}

// PDF text string as UTF-16BE hex, so any character in the title is safe.
function pdfTextString(text) {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i += 1) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

/*
 * Builds a single-page PDF with the certificate as a full-page JPEG image.
 * No library needed: a PDF with one DCT-encoded image is a handful of objects.
 */
function buildPdf(jpegBytes, title) {
  const pageW = PDF_PAGE_WIDTH;
  const pageH = +((PDF_PAGE_WIDTH * CERTIFICATE.height) / CERTIFICATE.width).toFixed(2);
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;

  const push = (chunk) => {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id, body) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  const content = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // binary marker comment
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>'
  );
  object(4, `<< /Length ${enc.encode(content).length} >>\nstream\n${content}endstream`);

  offsets[5] = length;
  push(
    `5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${CERTIFICATE.width} ` +
      `/Height ${CERTIFICATE.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
      `/Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  push(jpegBytes);
  push('\nendstream\nendobj\n');

  object(6, `<< /Title ${pdfTextString(title)} /Producer (AWS Student Builder Group NUST) >>`);

  const xrefStart = length;
  let xref = `xref\n0 7\n0000000000 65535 f \n`;
  for (let id = 1; id <= 6; id += 1) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  return new Blob(parts, { type: 'application/pdf' });
}

async function downloadPdf() {
  if (!canDownload()) return;
  setBusy(true);
  try {
    const jpeg = await canvasToBlob('image/jpeg', PDF_JPEG_QUALITY);
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    const pdf = buildPdf(bytes, `AWS Student Community Day Islamabad Certificate - ${state.generatedName}`);
    saveBlob(pdf, `${fileBaseName(state.generatedName)}.pdf`);
    showMessage('Your PDF certificate is downloading.', 'success');
  } catch {
    showMessage('Something went wrong while creating the PDF. Please try again.');
  } finally {
    setBusy(false);
  }
}

function editName() {
  els.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  els.nameInput.focus({ preventScroll: true });
  els.nameInput.select();
}

/* ---------- Mobile menu ---------- */

function setupMenu() {
  const header = document.getElementById('siteHeader');
  const button = document.getElementById('menuButton');
  if (!header || !button) return;

  const setOpen = (open) => {
    header.classList.toggle('menu-open', open);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  };

  button.addEventListener('click', () => setOpen(!header.classList.contains('menu-open')));
  header.querySelectorAll('#mainmenu a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && header.classList.contains('menu-open')) {
      setOpen(false);
      button.focus();
    }
  });
}

/* ---------- Init ---------- */

function bindEvents() {
  setupMenu();

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    generateCertificate();
  });

  // If the name is edited after generating, hide downloads until it is regenerated,
  // so the downloaded file always matches what was typed.
  els.nameInput.addEventListener('input', () => {
    if (els.message.dataset.type === 'error') showMessage('');
    if (!state.generatedName) return;
    const matches = normalizeName(els.nameInput.value) === state.generatedName;
    els.actions.hidden = !matches;
    els.frame.classList.toggle('is-stale', !matches);
    if (!matches) showMessage('Press “Generate My Certificate” to update your certificate.', 'info');
    else showMessage('');
  });

  els.downloadPngButton.addEventListener('click', downloadPng);
  els.downloadPdfButton.addEventListener('click', downloadPdf);
  els.editButton.addEventListener('click', editName);
}

async function init() {
  bindEvents();
  setBusy(true);
  try {
    const [template] = await Promise.all([
      loadImage(TEMPLATE_SRC),
      ensureFont('Certificate').catch(() => false),
    ]);
    state.template = template;
    state.ready = true;
    drawCertificate('');
    els.frame.classList.add('is-ready');
  } catch {
    els.frameNote.textContent = 'Certificate template unavailable';
    showMessage('The certificate template didn’t load. Please check your connection and refresh.');
  } finally {
    setBusy(false);
  }
}

init();
