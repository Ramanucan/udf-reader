// Regenerates examples/sample.udf (invented content, no personal data).
import { writeFileSync } from 'node:fs';
import { sampleUdf } from '../test/build-udf.js';

writeFileSync(new URL('./sample.udf', import.meta.url), sampleUdf());
console.log('examples/sample.udf written');
