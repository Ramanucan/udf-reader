// Test helper: builds small synthetic .udf files (no personal data).
// A .udf is a ZIP package with content.xml; the ZIP is written here with node:zlib.
import zlib from 'node:zlib';
import { crc32 } from '../src/unzip.js';

/** Writes a ZIP archive. files: { name: Uint8Array|string }, method: 0 = store, 8 = deflate */
export function makeZip(files, method = 8) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const comp = method === 8 ? zlib.deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Collects text into one CDATA string and returns <content startOffset length> runs pointing into it. */
export function udfBuilder() {
  let text = '';
  const elements = [];
  const piece = (t) => { const s = text.length; text += t; return { s, l: t.length }; };
  const run = (t, style = {}) => {
    const p = piece(t);
    const a = Object.entries(style).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
    return `<content${a} startOffset="${p.s}" length="${p.l}" />`;
  };
  /** runs: [[text, style], …]; a line break is appended to the last run */
  function paragraph(attrs, runs) {
    const inner = runs.map(([t, st], i) => {
      if (t === '\t') { const p = piece('\t'); return `<tab startOffset="${p.s}" length="1" />`; }
      if (st && st.image) { const p = piece(' '); return `<image imageData="${st.image}" width="20" height="10" startOffset="${p.s}" length="1" />`; }
      return run(t + (i === runs.length - 1 ? '\n' : ''), st);
    });
    if (!runs.length) inner.push(run('\n'));
    const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
    return `<paragraph${a}>${inner.join('')}</paragraph>`;
  }
  function toXml({ orientation = '1', margins = 70.875 } = {}) {
    return `<?xml version="1.0" encoding="UTF-8" ?>\n<template format_id="1.8">\n<content><![CDATA[${text}]]></content>\n` +
      `<properties><pageFormat mediaSizeName="1" leftMargin="${margins}" rightMargin="${margins}" topMargin="${margins}" bottomMargin="${margins}" paperOrientation="${orientation}" headerFOffset="20.0" footerFOffset="20.0" /></properties>\n` +
      `<elements resolver="hvl-default">\n${elements.join('\n')}\n</elements>\n` +
      `<styles><style name="default" family="Dialog" size="12" /><style name="hvl-default" family="Times New Roman" size="12" /></styles>\n</template>\n`;
  }
  return { paragraph, elements, toXml, get text() { return text; } };
}

// 1x1 transparent PNG
export const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A sample petition-like document with every supported element (all content invented). */
export function sampleUdf({ signed = false, orientation = '1', method = 8 } = {}) {
  const b = udfBuilder();
  const P = b.paragraph;
  b.elements.push(`<header>${P({ Alignment: '2' }, [['Örnek üst bilgi', { size: '9', italic: 'true' }]])}</header>`);
  b.elements.push(P({ Alignment: '1' }, [['ÖRNEK MAHKEMESİ’NE', { bold: 'true', size: '14' }]]));
  b.elements.push(`<table columnCount="2" columnSpans="120,330" border="borderCell">` +
    `<row><cell background="-2302756">${P({}, [['DAVACI', { bold: 'true' }]])}</cell><cell>${P({}, [[': Deneme Kişisi (uydurma)']])}</cell></row>` +
    `<row><cell colspan="2">${P({ Alignment: '3' }, [['Konu: ', { bold: 'true' }], ['alacak & faiz <örnek>']])}</cell></row>` +
    `</table>`);
  b.elements.push(P({ Alignment: '3', FirstLineIndent: '35.4' }, [['Birinci ', {}], ['kalın', { bold: 'true' }], [' ve ', {}], ['kırmızı', { foreground: '-65536', underline: 'true' }], [' metin; ğüşiöç ĞÜŞİÖÇ.']]));
  for (const t of ['Sözleşme', 'Fatura']) b.elements.push(P({ Numbered: 'true', ListLevel: '1', ListId: '7', NumberType: 'NUMBER_TYPE_NUMBER_DOT' }, [[t]]));
  b.elements.push(P({ Bulleted: 'true', ListLevel: '1' }, [['Madde işaretli satır']]));
  b.elements.push(P({ Alignment: '2' }, [['İmza:', {}], ['', { image: PNG_1PX }]]));
  b.elements.push('<page-break><paragraph /></page-break>');
  b.elements.push(P({}, [['Ek', {}], ['\t'], ['sayfa iki', { family: 'Arial', size: '10', strikethrough: 'true' }]]));
  b.elements.push(`<footer pageNumber-spec="BSP" pageNumber-foreStr="Sayfa " pageNumber-fontSize="9">${P({ Alignment: '1' }, [['Örnek alt bilgi', { size: '9' }]])}</footer>`);
  const files = {};
  if (signed) {
    // real signed files also carry documentproperties.xml (Java Properties XML); values here are invented
    files['documentproperties.xml'] = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE properties SYSTEM "http://java.sun.com/dtd/properties.dtd"><properties><entry key="uyapdogrulamakodu">TEST1234</entry><entry key="uyapsicil">0000000</entry></properties>';
  }
  files['content.xml'] = b.toXml({ orientation });
  if (signed) files['sign.sgn'] = 'placeholder, not a real signature';
  return makeZip(files, method);
}
