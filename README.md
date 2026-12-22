# udf-reader

No coding needed? Open your file in the browser: https://udf-okuyucu.albatroshami.workers.dev (free, files stay on your device)

Read UYAP Document Editor (`.udf`) files in JavaScript. `.udf` is the document format of the Turkish court system's editor (UYAP Doküman Editörü). This library gives you the plain text and the document structure: paragraphs with their formatting, tables, lists, images, header/footer and page format.

- No dependencies (includes a small ZIP + DEFLATE reader)
- Works in the browser and in Node.js 18+ (ES module)
- Synchronous, runs entirely in memory; nothing is sent anywhere

## Install

The package is not published to npm. Copy the folder into your project, or install it from a local path:

```sh
npm install ./udf-reader
```

## Usage

```js
import { readFile } from 'node:fs/promises';
import { readUdf, udfToText } from 'udf-reader';

const bytes = await readFile('dilekce.udf');

console.log(udfToText(bytes)); // plain text

const doc = readUdf(bytes);
doc.page;     // { paper: 'A4', width: 595.28, height: 841.89, landscape: false, margins: {...}, ... } (points)
doc.blocks;   // [{ type: 'paragraph', align, indent, spacing, list?, runs: [{ text, font, size, bold, italic, ... }] },
              //  { type: 'table', columnWidths, border, rows: [{ cells: [{ colspan, rowspan, background, blocks }] }] },
              //  { type: 'pageBreak' }]
doc.header;   // blocks or null
doc.footer;   // blocks or null
doc.signed;   // true if the package contains e-signature files (not verified!)
doc.properties; // documentproperties.xml entries if present, e.g. { uyapdogrulamakodu: '…', uyapsicil: '…' }
doc.warnings; // human-readable notes, e.g. skipped elements
```

In the browser:

```js
import { readUdf } from './udf-reader/index.js';

input.addEventListener('change', async () => {
  const doc = readUdf(await input.files[0].arrayBuffer());
  pre.textContent = doc.text;
});
```

UYAP bulk downloads often come as a ZIP of several `.udf` files:

```js
import { extractUdfFiles, udfToText } from 'udf-reader';

for (const f of extractUdfFiles(zipBytes)) {
  console.log(f.name, udfToText(f.data));
}
```

### Command line

```sh
node bin/cli.js examples/sample.udf          # prints the text
node bin/cli.js examples/sample.udf --json   # prints the full structure
node bin/cli.js bulk-download.zip            # every .udf inside the ZIP
```

## API

| Function | Returns |
|---|---|
| `readUdf(bytes)` | Document object: `text`, `rawText`, `formatId`, `page`, `blocks`, `header`, `footer`, `pageNumber`, `signed`, `entries`, `properties`, `warnings` |
| `udfToText(bytes)` | Plain text. One line per paragraph, list numbers and bullets added, table cells joined with ` \| ` |
| `extractUdfFiles(zipBytes)` | `[{ name, path, data }]` for every `.udf` inside a ZIP (empty array if none) |
| `blocksToText(blocks)` | Plain text from `blocks` (also works for `header` / `footer`) |
| `unzip(bytes, opts)` | The bundled ZIP reader, in case you need it |

`bytes` can be a `Uint8Array`, `ArrayBuffer` or Node `Buffer`. Errors are thrown as `UdfError` with a `code` (`empty`, `pdf`, `not-udf`, `bad-zip`, `no-content`, `bad-xml`, `no-text`).

Run-level formatting: `font`, `size`, `bold`, `italic`, `underline`, `strike`, `color`, `background`, `superscript`, `subscript`. Colours are converted from UYAP's signed integer form to `#rrggbb`. Images are returned as base64 with a guessed MIME type.

## What it does not do

- **It does not verify e-signatures.** Signed packages (`sign.sgn` and similar entries) are detected and reported with `signed: true`, nothing more. Use UYAP's own verification for that.
- It does not render or convert. There is no PDF or Word output in this library.
- It does not write or edit `.udf` files.
- `properties.uyapdogrulamakodu` is only read from the file; checking it against UYAP's document verification service is up to you.
- The format has no public specification. The parser follows the structure seen in real UYAP files and described by other open-source UDF projects, so unusual elements may be skipped (you get a note in `warnings`).
- How `mediaSizeName` encodes paper sizes is not documented; unknown values are treated as A4.
- Encrypted ZIP entries and ZIP64 archives are not supported.
- Not affiliated with UYAP or the Turkish Ministry of Justice.

## Tests

```sh
npm test
```

The tests build small invented `.udf` files on the fly (see `test/build-udf.js`); no real documents are included.

## Türkçe

Kod yazmanız gerekmiyor mu? Dosyanızı tarayıcıda açın: https://udf-okuyucu.albatroshami.workers.dev (ücretsiz, dosyalar cihazınızda kalır)

`udf-reader`, UYAP Doküman Editörü'nün `.udf` dosyalarını JavaScript ile okur: düz metin, paragraflar ve biçimleri (kalın, italik, yazı tipi, hizalama, girinti), tablolar, numaralı/madde işaretli listeler, resimler, üst/alt bilgi ve sayfa yapısı. Bağımlılığı yoktur; tarayıcıda ve Node.js 18+ ile çalışır, dosya hiçbir yere gönderilmez.

```js
import { readUdf, udfToText } from 'udf-reader';
const metin = udfToText(dosyaBaytlari);
```

Sınırlar: e-imzayı **doğrulamaz** (yalnız imza dosyası olduğunu söyler), PDF/Word'e çevirmez, `.udf` yazmaz. Biçimin resmî bir belgesi yoktur; ayrıştırıcı gerçek UYAP dosyalarında görülen ve başka açık kaynak UDF projelerinde anlatılan yapıya göre yazıldı; tanınmayan öğeler atlanır ve `warnings` içinde belirtilir.

## License

MIT © 2026 emirdesing
