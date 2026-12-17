import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
test('release embeds exact local engines and has no external asset tags', async () => {
  const html = await readFile(new URL('../dist/pdf_tool.html', import.meta.url), 'utf8').catch(() => assert.fail('Run the single-file builder first'));
  assert.match(html, /<style id="app-styles">/);
  assert.match(html, /<script id="app-script">/);
  assert.doesNotMatch(html, /<(?:script|img|iframe|link)\b[^>]*\s(?:src|href)\s*=/i);
  for (const [id, name] of [['pdfjs','pdf.min.js'],['worker','pdf.worker.min.js'],['pdflib','pdf-lib.min.js']]) {
    const data = html.match(new RegExp('<script id="embedded-' + id + '" type="text/plain">([A-Za-z0-9+/=]+)</script>'))?.[1];
    assert.ok(data, id);
    const vendor = await readFile(new URL('../src/vendor/' + name, import.meta.url));
    assert.equal(createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex'), createHash('sha256').update(vendor).digest('hex'));
  }
  assert.match(html, /isEvalSupported:\s*false/);
  assert.match(html, /window\.pdfjsLib\.getDocument/);
  assert.match(html, /PDFDataRangeTransport/);
  assert.match(html, /OffscreenCanvas/);
  assert.match(html, /THIRD-PARTY NOTICES/);
});
