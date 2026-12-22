#!/usr/bin/env node
// Usage: udf-reader <file.udf|bulk.zip> [--json]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readUdf, extractUdfFiles } from '../index.js';

const args = process.argv.slice(2);
const json = args.includes('--json');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('Usage: udf-reader <file.udf|bulk.zip> [--json]');
  process.exit(1);
}

try {
  const bytes = readFileSync(file);
  const inner = extractUdfFiles(bytes);
  const docs = inner.length ? inner.map((f) => ({ name: f.path, doc: readUdf(f.data) })) : [{ name: basename(file), doc: readUdf(bytes) }];
  if (json) {
    console.log(JSON.stringify(docs.length === 1 ? docs[0].doc : docs, null, 2));
  } else {
    for (const { name, doc } of docs) {
      if (docs.length > 1) console.log(`===== ${name} =====`);
      for (const w of doc.warnings) console.error('warning: ' + w);
      console.log(doc.text);
    }
  }
} catch (e) {
  console.error('error: ' + e.message);
  process.exit(2);
}
