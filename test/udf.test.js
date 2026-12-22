import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import { readUdf, udfToText, extractUdfFiles, UdfError, unzip } from '../index.js';
import { inflateRaw } from '../src/unzip.js';
import { sampleUdf, makeZip, udfBuilder } from './build-udf.js';

test('reads text, page format and formatting from a sample document', () => {
  const doc = readUdf(sampleUdf());
  assert.equal(doc.formatId, '1.8');
  assert.equal(doc.page.paper, 'A4');
  assert.equal(doc.page.landscape, false);
  assert.ok(doc.page.height > doc.page.width);
  assert.equal(doc.page.margins.left, 70.875);
  assert.equal(doc.signed, false);
  assert.deepEqual(doc.entries, ['content.xml']);
  assert.deepEqual(doc.properties, {});
  assert.deepEqual(doc.warnings, []);

  const title = doc.blocks[0];
  assert.equal(title.type, 'paragraph');
  assert.equal(title.align, 'center');
  assert.equal(title.runs[0].text, 'ÖRNEK MAHKEMESİ’NE');
  assert.equal(title.runs[0].bold, true);
  assert.equal(title.runs[0].size, 14);
  assert.equal(title.runs[0].font, 'Times New Roman');

  const table = doc.blocks[1];
  assert.equal(table.type, 'table');
  assert.deepEqual(table.columnWidths, [120, 330]);
  assert.equal(table.border, 'all');
  assert.equal(table.rows[0].cells[0].background, '#dcdcdc');
  assert.equal(table.rows[1].cells[0].colspan, 2);
  assert.equal(table.rows[1].cells[0].blocks[0].runs[1].text, 'alacak & faiz <örnek>');

  const para = doc.blocks[2];
  assert.equal(para.align, 'justify');
  assert.equal(para.indent.firstLine, 35.4);
  const red = para.runs.find((r) => r.text === 'kırmızı');
  assert.equal(red.color, '#ff0000');
  assert.equal(red.underline, true);

  assert.deepEqual(doc.blocks.filter((b) => b.list).map((b) => [b.list.type, b.list.number]), [['number', 1], ['number', 2], ['bullet', undefined]]);
  const img = doc.blocks[6].runs.find((r) => r.image);
  assert.equal(img.image.mimeType, 'image/png');
  assert.ok(doc.blocks.some((b) => b.type === 'pageBreak'));

  assert.equal(doc.header[0].runs[0].text, 'Örnek üst bilgi');
  assert.equal(doc.footer[0].runs[0].text, 'Örnek alt bilgi');
  assert.deepEqual(doc.pageNumber, { spec: 'BSP', prefix: 'Sayfa ', separator: '/', fontSize: 9 });
});

test('plain text output', () => {
  const text = udfToText(sampleUdf());
  assert.equal(text, [
    'ÖRNEK MAHKEMESİ’NE',
    'DAVACI | : Deneme Kişisi (uydurma)',
    'Konu: alacak & faiz <örnek>',
    'Birinci kalın ve kırmızı metin; ğüşiöç ĞÜŞİÖÇ.',
    '1. Sözleşme',
    '2. Fatura',
    '• Madde işaretli satır',
    'İmza:',
    'Ek\tsayfa iki',
  ].join('\n'));
  assert.match(readUdf(sampleUdf()).rawText, /Deneme Kişisi/);
});

test('stored (uncompressed) ZIP entries work too', () => {
  assert.equal(udfToText(sampleUdf({ method: 0 })), udfToText(sampleUdf()));
});

test('landscape page swaps width and height', () => {
  const doc = readUdf(sampleUdf({ orientation: '0' }));
  assert.equal(doc.page.landscape, true);
  assert.ok(doc.page.width > doc.page.height);
});

test('signed package is reported but not verified', () => {
  const doc = readUdf(sampleUdf({ signed: true }));
  assert.equal(doc.signed, true);
  assert.deepEqual(doc.entries, ['documentproperties.xml', 'content.xml', 'sign.sgn']);
  assert.deepEqual(doc.properties, { uyapdogrulamakodu: 'TEST1234', uyapsicil: '0000000' });
  assert.match(doc.warnings.join(' '), /NOT verified/);
});

test('bare content.xml (not zipped) is accepted', () => {
  const b = udfBuilder();
  b.elements.push(b.paragraph({}, [['Yalın XML']]));
  assert.equal(udfToText(new TextEncoder().encode(b.toXml())), 'Yalın XML');
});

test('falls back to raw text when there is no <elements> block', () => {
  const xml = '<?xml version="1.0"?><template><content><![CDATA[satır bir\nsatır iki\n]]></content></template>';
  const doc = readUdf(makeZip({ 'content.xml': xml }));
  assert.equal(doc.text, 'satır bir\nsatır iki');
  assert.match(doc.warnings[0], /plain text/);
});

test('extracts .udf files from a UYAP bulk ZIP, sorted naturally', () => {
  const one = sampleUdf();
  const zip = makeZip({ 'evrak/10.udf': one, 'evrak/2.udf': one, 'not.txt': 'x', '__MACOSX/evrak/._2.udf': 'junk' });
  const files = extractUdfFiles(zip);
  assert.deepEqual(files.map((f) => f.name), ['2.udf', '10.udf']);
  assert.equal(udfToText(files[0].data).split('\n')[0], 'ÖRNEK MAHKEMESİ’NE');
  assert.deepEqual(extractUdfFiles(new TextEncoder().encode('plain')), []);
});

test('clear errors for wrong or damaged input', () => {
  const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof UdfError, e); return e.code; } return 'no error'; };
  assert.equal(code(() => readUdf(new Uint8Array(0))), 'empty');
  assert.equal(code(() => readUdf(new TextEncoder().encode('%PDF-1.7 …'))), 'pdf');
  assert.equal(code(() => readUdf(new TextEncoder().encode('hello world'))), 'not-udf');
  assert.equal(code(() => readUdf(makeZip({ 'readme.txt': 'x' }))), 'no-content');
  const z = sampleUdf();
  assert.equal(code(() => readUdf(z.subarray(0, z.length - 40))), 'bad-zip');
  const broken = sampleUdf(); broken[60] ^= 0xff; // flip a byte in the compressed data
  assert.equal(code(() => readUdf(broken)), 'bad-zip');
});

test('inflate matches zlib for stored, fixed and dynamic blocks', () => {
  const rnd = (n, k) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = k ? 97 + ((i * 7919 + (i >> 3)) % k) : (i * 2654435761) >>> 24; return b; };
  const samples = [Buffer.alloc(0), Buffer.from('a'), rnd(70000), rnd(200000, 5), Buffer.from('UDF '.repeat(20000))];
  for (const s of samples) {
    for (const level of [0, 1, 9]) {
      for (const strategy of [zlib.constants.Z_DEFAULT_STRATEGY, zlib.constants.Z_FIXED]) {
        const out = inflateRaw(zlib.deflateRawSync(s, { level, strategy }));
        assert.ok(Buffer.from(out).equals(s), `len ${s.length} level ${level} strategy ${strategy}`);
      }
    }
  }
});

test('unzip enforces size limits', () => {
  const zip = makeZip({ 'big.xml': 'x'.repeat(100000) });
  assert.throws(() => unzip(zip, { maxTotalSize: 1000 }), /too large/);
  assert.equal(unzip(zip)[0].data.length, 100000);
});

test('CLI example file is a valid UDF', () => {
  const doc = readUdf(readFileSync(new URL('../examples/sample.udf', import.meta.url)));
  assert.match(doc.text, /ÖRNEK MAHKEMESİ/);
});
