/**
 * udf-reader — reads UYAP Document Editor (.udf) files.
 *
 * A .udf file is a ZIP package with a `content.xml` inside:
 *   <template format_id="…">
 *     <content><![CDATA[ the whole document text ]]></content>
 *     <properties><pageFormat … /></properties>
 *     <elements> paragraph / table / header / footer / page-break …
 *       (text runs point into the CDATA with startOffset + length) </elements>
 *     <styles> … </styles>
 *   </template>
 *
 * No dependencies. Works in browsers and Node.js 18+.
 * @module udf-reader
 */
import { unzip, isZip, ZipError } from './src/unzip.js';

export class UdfError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'UdfError';
    this.code = code;
  }
}

// ------------------------------------------------------------ small XML parser (no DOMParser needed)
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(n); } catch (_) { return m; }
    }
    return ENT[e] !== undefined ? ENT[e] : m;
  });
}

function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const n = xml.length;
  if (xml.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += decodeEntities(xml.slice(i)); break; }
    if (lt > i) top.text += decodeEntities(xml.slice(i, lt));
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('Unclosed CDATA');
      const chunk = xml.slice(lt + 9, end);
      top.text += chunk;
      top.cdata = (top.cdata || '') + chunk;
      i = end + 3;
    } else if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
    } else if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const end = xml.indexOf('>', lt);
      i = end < 0 ? n : end + 1;
    } else if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt);
      const name = xml.slice(lt + 2, end).trim();
      // lenient: close up to the matching open element
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      i = end + 1;
    } else {
      let j = lt + 1, q = null;
      while (j < n) { const c = xml[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; j++; }
      let body = xml.slice(lt + 1, j);
      const selfClosing = body.endsWith('/');
      if (selfClosing) body = body.slice(0, -1);
      const m = /^([^\s/>]+)/.exec(body);
      const el = { name: m ? m[1] : '?', attrs: {}, children: [], text: '' };
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = re.exec(body))) el.attrs[a[1]] = decodeEntities(a[3] !== undefined ? a[3] : a[4]);
      top.children.push(el);
      if (!selfClosing) stack.push(el);
      i = j + 1;
    }
  }
  return root;
}

// ------------------------------------------------------------ helpers
const norm = (s) => String(s).toLowerCase().replace(/[-_]/g, '');
function attr(el, ...names) {
  if (!el) return undefined;
  for (const nm of names) if (el.attrs[nm] !== undefined) return el.attrs[nm];
  const wanted = names.map(norm);
  for (const k in el.attrs) if (wanted.includes(norm(k))) return el.attrs[k];
  return undefined;
}
const num = (v, fallback) => { const f = parseFloat(v); return Number.isFinite(f) ? f : fallback; };
const yes = (v) => v !== undefined && /^(true|1|yes|evet)$/i.test(String(v).trim());
/** UDF stores colours as signed Java RGB integers (e.g. -16777216) or hex. */
function color(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (/^#?[0-9a-f]{6}$/i.test(s)) return '#' + s.replace('#', '').toLowerCase();
  const n = parseInt(s, 10);
  if (!Number.isFinite(n)) return null;
  return '#' + ((n >>> 0) & 0xffffff).toString(16).padStart(6, '0');
}
const tag = (el) => norm(el.name);
const first = (el, name) => el && el.children.find((c) => tag(c) === name);

// Paper sizes in points. How UYAP encodes mediaSizeName is not documented; unknown values fall back to A4.
const PAPER = { a4: [595.28, 841.89], a3: [841.89, 1190.55], a5: [419.53, 595.28], letter: [612, 792], legal: [612, 1008] };
function paper(v) {
  const s = String(v || '').toLowerCase();
  for (const k in PAPER) if (s.includes(k)) return { name: k.toUpperCase(), size: PAPER[k] };
  return { name: 'A4', size: PAPER.a4 };
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input.constructor === Uint8Array ? input : new Uint8Array(input.buffer, input.byteOffset, input.byteLength); // Buffer -> plain view
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Expected a Uint8Array, ArrayBuffer or Buffer');
}
const utf8 = (b) => new TextDecoder('utf-8').decode(b);

// ------------------------------------------------------------ locate content.xml
function findContent(bytes) {
  if (bytes.length < 4) throw new UdfError('empty', 'The file is empty or too short.');
  if (isZip(bytes)) {
    let entries;
    try { entries = unzip(bytes); } catch (e) {
      throw new UdfError('bad-zip', 'The UDF package could not be opened; the file may be truncated or damaged. (' + e.message + ')');
    }
    const names = entries.map((e) => e.name);
    const main = entries.find((e) => /(^|\/)content\.xml$/i.test(e.name)) ||
      entries.find((e) => /\.xml$/i.test(e.name) && !/propert|sign/i.test(e.name));
    if (!main) throw new UdfError('no-content', 'The package has no content.xml; this may not be a UDF document.');
    const propsEntry = entries.find((e) => /(^|\/)documentproperties\.xml$/i.test(e.name));
    return {
      xml: utf8(main.data),
      entries: names,
      signed: names.some((a) => /sign|\.sgn$|\.imz$/i.test(a)),
      properties: propsEntry ? readProperties(utf8(propsEntry.data)) : {},
    };
  }
  const head = utf8(bytes.subarray(0, 200)).replace(/^﻿/, '').trim();
  if (head.startsWith('<')) return { xml: utf8(bytes), entries: [], signed: false, properties: {} };
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    throw new UdfError('pdf', 'This is a PDF file, not a UDF document.');
  }
  throw new UdfError('not-udf', 'This file is not in UDF format (no ZIP package or XML found).');
}

/** documentproperties.xml is a Java Properties XML file: <properties><entry key="…">value</entry></properties> */
function readProperties(xml) {
  const out = {};
  try {
    const tree = parseXml(xml);
    const walk = (el) => {
      for (const c of el.children) {
        if (tag(c) === 'entry' && c.attrs.key !== undefined) out[c.attrs.key] = c.text.trim();
        else walk(c);
      }
    };
    walk(tree);
  } catch (_) { /* optional file; ignore if unreadable */ }
  return out;
}

// ------------------------------------------------------------ main parser
/**
 * Parses a .udf file.
 * @param {Uint8Array|ArrayBuffer} input file bytes (a Node Buffer works too)
 * @returns {UdfDocument}
 */
export function readUdf(input) {
  const { xml, entries, signed, properties } = findContent(toBytes(input));
  let tree;
  try { tree = parseXml(xml); } catch (e) { throw new UdfError('bad-xml', 'The document XML could not be read: ' + e.message); }
  const tpl = tree.children.find((c) => tag(c) === 'template') || tree;
  const warnings = [];
  const cdataEl = first(tpl, 'content');
  const raw = cdataEl ? (cdataEl.cdata !== undefined ? cdataEl.cdata : cdataEl.text) : '';

  const styles = {};
  const stylesEl = first(tpl, 'styles');
  if (stylesEl) for (const s of stylesEl.children) if (tag(s) === 'style') styles[attr(s, 'name') || ''] = s;
  const defaultStyle = styles['hvl-default'] || styles['default'];

  const pf = first(first(tpl, 'properties'), 'pageformat');
  const pp = paper(attr(pf, 'mediaSizeName'));
  let [w, h] = pp.size;
  const orient = attr(pf, 'paperOrientation');
  // Java PageFormat: 0 = landscape, 1 = portrait, 2 = reverse landscape
  const landscape = orient !== undefined && (String(orient) === '2' || String(orient) === '0' || /land/i.test(orient));
  if (landscape) [w, h] = [h, w];
  const page = {
    paper: pp.name,
    width: w,
    height: h,
    landscape,
    margins: {
      left: num(attr(pf, 'leftMargin'), 70.875),
      right: num(attr(pf, 'rightMargin'), 70.875),
      top: num(attr(pf, 'topMargin'), 70.875),
      bottom: num(attr(pf, 'bottomMargin'), 70.875),
    },
    headerOffset: num(attr(pf, 'headerFOffset'), 20),
    footerOffset: num(attr(pf, 'footerFOffset'), 20),
  };

  const listCounters = {};
  const unknown = new Set();

  function runStyle(el, resolverStyle) {
    const st = resolverStyle || defaultStyle;
    const get = (...names) => { const v = attr(el, ...names); return v !== undefined ? v : attr(st, ...names); };
    return {
      font: get('family', 'fontFamily') || 'Times New Roman',
      size: num(get('size', 'fontSize'), 12),
      bold: yes(get('bold')),
      italic: yes(get('italic')),
      underline: yes(get('underline')),
      strike: yes(get('strikethrough', 'strikeThrough')),
      color: color(get('foreground', 'color')),
      background: color(attr(el, 'background')),
      superscript: yes(get('superscript')),
      subscript: yes(get('subscript')),
    };
  }
  function slice(el) {
    const s = num(attr(el, 'startOffset'), NaN), l = num(attr(el, 'length'), NaN);
    if (!Number.isFinite(s) || !Number.isFinite(l)) return null;
    return raw.substr(s, l);
  }
  function image(el) {
    const data = attr(el, 'imageData', 'data');
    if (!data) return null;
    const clean = data.replace(/\s+/g, '');
    let mimeType = 'image/png';
    if (clean.startsWith('/9j/')) mimeType = 'image/jpeg';
    else if (clean.startsWith('R0lGOD')) mimeType = 'image/gif';
    return { image: { base64: clean, mimeType, width: num(attr(el, 'width'), 0), height: num(attr(el, 'height'), 0) } };
  }
  const emptyParagraph = (runs) => ({ type: 'paragraph', align: 'left', indent: { left: 0, right: 0, firstLine: 0 }, spacing: { before: 0, after: 0, line: 0 }, runs });

  function paragraph(el) {
    const a = String(attr(el, 'Alignment') ?? '0');
    const align = { 0: 'left', 1: 'center', 2: 'right', 3: 'justify' }[a] ||
      (/cent/i.test(a) ? 'center' : /right/i.test(a) ? 'right' : /just/i.test(a) ? 'justify' : 'left');
    const p = {
      type: 'paragraph',
      align,
      indent: {
        left: num(attr(el, 'LeftIndent'), 0),
        right: num(attr(el, 'RightIndent'), 0),
        firstLine: attr(el, 'FirstLineIndent') !== undefined ? num(attr(el, 'FirstLineIndent'), 0) : -Math.abs(num(attr(el, 'Hanging'), 0)),
      },
      spacing: { before: num(attr(el, 'SpaceAbove'), 0), after: num(attr(el, 'SpaceBelow'), 0), line: num(attr(el, 'LineSpacing'), 0) },
      runs: [],
    };
    const resolver = styles[attr(el, 'resolver') || ''] || null;
    if (yes(attr(el, 'Bulleted'))) {
      p.list = { type: 'bullet', level: Math.max(1, num(attr(el, 'ListLevel'), 1)) };
    } else if (yes(attr(el, 'Numbered'))) {
      const key = (attr(el, 'ListId') || '0') + '|' + num(attr(el, 'ListLevel'), 1);
      listCounters[key] = (listCounters[key] || 0) + 1;
      p.list = { type: 'number', level: Math.max(1, num(attr(el, 'ListLevel'), 1)), number: listCounters[key], format: attr(el, 'NumberType') || '' };
    }
    for (const c of el.children) {
      const n = tag(c);
      if (n === 'image') { const r = image(c); if (r) p.runs.push(r); continue; }
      let t = slice(c);
      if (t === null) { if (n !== 'content') unknown.add(c.name); continue; }
      if (n === 'tab') t = '\t';
      t = t.replace(/[\r​￼]/g, '');
      if (!t) continue;
      p.runs.push(Object.assign({ text: t }, runStyle(c, styles[attr(c, 'resolver') || ''] || resolver)));
    }
    // the trailing line break belongs to the paragraph, not to its text
    for (let k = p.runs.length - 1; k >= 0; k--) {
      const r = p.runs[k];
      if (r.text === undefined) break;
      r.text = r.text.replace(/\n+$/, '');
      if (r.text) break;
      p.runs.splice(k, 1);
    }
    return p;
  }

  function table(el) {
    const rowEls = el.children.filter((c) => tag(c) === 'row');
    const colCount = num(attr(el, 'columnCount'), 0) || Math.max(1, ...rowEls.map((r) => r.children.filter((c) => tag(c) === 'cell').length));
    let widths = String(attr(el, 'columnSpans') || '').split(/[,; ]+/).map(Number).filter((x) => Number.isFinite(x) && x > 0);
    if (widths.length !== colCount) widths = Array(colCount).fill(0);
    const border = String(attr(el, 'border') ?? 'borderCell');
    const t = {
      type: 'table',
      columnWidths: widths,
      border: /none|false|^0$/i.test(border) ? 'none' : /outer|bordertable/i.test(border) ? 'outer' : 'all',
      rows: [],
    };
    for (const r of rowEls) {
      const cells = [];
      for (const c of r.children) {
        if (tag(c) !== 'cell') continue;
        cells.push({
          colspan: Math.max(1, num(attr(c, 'colspan', 'columnSpan', 'hspan'), 1)),
          rowspan: Math.max(1, num(attr(c, 'rowspan', 'rowSpan', 'vspan'), 1)),
          background: color(attr(c, 'fillColor', 'background', 'bgColor')),
          verticalAlign: String(attr(c, 'align') || 'top').toLowerCase(),
          width: num(attr(c, 'width'), 0),
          blocks: blocks(c),
        });
      }
      t.rows.push({ cells });
    }
    return t;
  }

  function blocks(el) {
    const out = [];
    for (const c of el.children) {
      const n = tag(c);
      if (n === 'paragraph') out.push(paragraph(c));
      else if (n === 'table') out.push(table(c));
      else if (n === 'pagebreak' || n === 'page') {
        // <page-break> usually wraps an empty paragraph; what follows starts a new page
        const inner = blocks(c).filter((b) => b.type !== 'paragraph' || b.runs.length);
        out.push(...inner, { type: 'pageBreak' });
      } else if (n === 'bgimage') unknown.add('background image');
      else if (n === 'header' || n === 'footer') { /* handled separately */ }
      else if (n === 'image') { const r = image(c); if (r) out.push(emptyParagraph([r])); }
      else if (c.children.length) out.push(...blocks(c));
      else unknown.add(c.name);
    }
    return out;
  }

  const elementsEl = first(tpl, 'elements');
  let body = [], header = null, footer = null, pageNumber = null;
  if (elementsEl) {
    body = blocks(elementsEl);
    const hb = first(elementsEl, 'header'), fb = first(elementsEl, 'footer');
    if (hb) header = blocks(hb);
    if (fb) {
      footer = blocks(fb);
      const spec = attr(fb, 'pageNumber-spec');
      if (spec) {
        pageNumber = {
          spec,
          prefix: attr(fb, 'pageNumber-foreStr') || '',
          separator: attr(fb, 'pageNumber-seperator', 'pageNumber-separator') || '/',
          fontSize: num(attr(fb, 'pageNumber-fontSize'), 10),
        };
      }
    }
  }
  if (!body.length && raw) {
    warnings.push('No layout information found; only the plain text is available.');
    body = raw.replace(/\r/g, '').replace(/\n$/, '').split('\n')
      .map((s) => emptyParagraph(s ? [Object.assign({ text: s }, runStyle({ attrs: {} }))] : []));
  }
  if (!body.length) throw new UdfError('no-text', 'The document contains no text.');
  if (signed) warnings.push('The package contains e-signature data. The signature is NOT verified by this library.');
  if (unknown.size) warnings.push('Some elements were skipped: ' + [...unknown].slice(0, 6).join(', ') + '.');

  const doc = {
    formatId: attr(tpl, 'format_id', 'formatId') || '',
    page,
    blocks: body,
    header,
    footer,
    pageNumber,
    signed,
    entries,
    properties,
    rawText: raw,
    warnings,
  };
  doc.text = blocksToText(body);
  return doc;
}

/** Plain text from blocks: one line per paragraph, table cells joined with " | ". */
export function blocksToText(list) {
  const lines = [];
  const walk = (bl) => {
    for (const b of bl) {
      if (b.type === 'paragraph') {
        const prefix = b.list ? (b.list.type === 'bullet' ? '• ' : b.list.number + '. ') : '';
        lines.push(prefix + b.runs.map((r) => r.text || '').join(''));
      } else if (b.type === 'table') {
        for (const r of b.rows) {
          lines.push(r.cells.map((c) => {
            const start = lines.length;
            walk(c.blocks);
            return lines.splice(start).join(' ');
          }).join(' | '));
        }
      }
    }
  };
  walk(list);
  return lines.join('\n');
}

/**
 * Plain text of a .udf file (paragraphs, list numbers, table rows).
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {string}
 */
export function udfToText(input) {
  return readUdf(input).text;
}

/**
 * UYAP bulk downloads arrive as a ZIP of .udf files. Returns them sorted by name,
 * or an empty array if the input is not a ZIP / contains no .udf files.
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {{name: string, path: string, data: Uint8Array}[]}
 */
export function extractUdfFiles(input) {
  const bytes = toBytes(input);
  if (!isZip(bytes)) return [];
  let entries;
  try {
    entries = unzip(bytes, { filter: (n) => /\.udf$/i.test(n) && !/(^|\/)__MACOSX\//.test(n) });
  } catch (e) {
    if (e instanceof ZipError) return [];
    throw e;
  }
  return entries
    .sort((a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true }))
    .map((e) => ({ name: e.name.split('/').pop(), path: e.name, data: e.data }));
}

export { unzip, ZipError };

/**
 * @typedef {object} UdfDocument
 * @property {string} text plain text (paragraphs, list numbers, table rows joined with " | ")
 * @property {string} rawText the CDATA text exactly as stored in content.xml
 * @property {string} formatId value of template/@format_id (editor format version)
 * @property {{paper: string, width: number, height: number, landscape: boolean, margins: {left: number, right: number, top: number, bottom: number}, headerOffset: number, footerOffset: number}} page sizes in points
 * @property {Array<object>} blocks paragraphs, tables and page breaks
 * @property {Array<object>|null} header
 * @property {Array<object>|null} footer
 * @property {object|null} pageNumber footer page-number settings, if present
 * @property {boolean} signed the package contains signature files (not verified)
 * @property {string[]} entries file names inside the ZIP package
 * @property {Object<string, string>} properties entries of documentproperties.xml, if present (e.g. uyapdogrulamakodu)
 * @property {string[]} warnings
 */
