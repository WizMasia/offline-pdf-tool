import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (path, encoding) => readFile(new URL(path, root), encoding);
const checksums = (await read('src/vendor/SHA256SUMS', 'utf8')).trim().split('\n');
for (const line of checksums) {
  const [expected, path] = line.trim().split(/\s+/);
  const actual = createHash('sha256').update(await read(path)).digest('hex');
  if (actual !== expected) throw new Error('Dependency checksum mismatch: ' + path);
}

let html = await read('src/index.html', 'utf8');
function replaceOnce(token, replacement) {
  if (html.split(token).length !== 2) throw new Error('Expected exactly one marker: ' + token);
  html = html.replace(token, () => replacement); // keep $ sequences literal
}
for (const [kind, file, token, tag] of [
  ['style', 'styles.css', '<link id="app-styles" rel="stylesheet" href="./styles.css" />', 'app-styles'],
  ['script', 'app.js', '<script id="app-script" src="./app.js"></script>', 'app-script'],
]) {
  const source = await read('src/' + file, 'utf8');
  if (new RegExp('</' + kind, 'i').test(source)) throw new Error('Unsafe inline boundary: ' + file);
  replaceOnce(token, '<' + kind + ' id="' + tag + '">' + source + '</' + kind + '>');
}
replaceOnce('<!-- OFFLINE_CSP -->', '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">');
for (const [id, file] of Object.entries({pdfjs:'pdf.min.js', worker:'pdf.worker.min.js', pdflib:'pdf-lib.min.js'})) {
  const start = '<script id="embedded-' + id + '" type="text/plain">';
  replaceOnce(start + '</script>', start + (await read('src/vendor/' + file)).toString('base64') + '</script>');
}
const notices = 'THIRD-PARTY NOTICES\nPDF.js 3.11.174\n' + await read('src/vendor/LICENSE.pdfjs', 'utf8') +
  '\nPDF-Lib 1.17.1\n' + await read('src/vendor/LICENSE.pdf-lib', 'utf8');
replaceOnce('<!-- THIRD_PARTY_NOTICES -->', '<!--\n' + notices.replaceAll('--', '- -') + '\n-->');
await mkdir(new URL('dist/', root), {recursive:true});
await writeFile(new URL('dist/pdf_tool.html', root), html);
console.log('dist/pdf_tool.html: ' + Buffer.byteLength(html) + ' bytes');
