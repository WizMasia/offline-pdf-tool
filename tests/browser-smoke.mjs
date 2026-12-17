import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PDFDocument } = require('../src/vendor/pdf-lib.min.js');
const dir = await mkdtemp(join(tmpdir(), 'pdf-smoke-'));
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_BIN || undefined, headless:true});
let server;
try {
  const dev = await browser.newContext({acceptDownloads:true});
  server = createServer(async (req,res) => {
    const name = req.url === '/' ? 'index.html' : req.url?.slice(1);
    if (!name || !/^(?:index\.html|styles\.css|app\.js|vendor\/[A-Za-z0-9.-]+)$/.test(name)) { res.writeHead(404).end(); return; }
    try {
      const data = await readFile(new URL('../src/' + name, import.meta.url));
      res.setHeader('Content-Type', ({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript'})[extname(name)] || 'text/plain');
      res.end(data);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const d = await dev.newPage();
  await d.goto('http://127.0.0.1:' + server.address().port);
  await d.waitForFunction(()=>document.querySelector('#engineBadge').textContent.includes('개발 모드'));
  const [packageDownload] = await Promise.all([d.waitForEvent('download'), d.locator('#btnPackageCdn').click()]);
  const downloaded = join(dir,'browser-packaged.html');
  await packageDownload.saveAs(downloaded);
  await dev.close();

  const offline = await browser.newContext({offline:true,acceptDownloads:true});
  const remoteRequests = [];
  const errors = [];
  offline.on('request', r => { if (/^https?:/.test(r.url())) remoteRequests.push(r.url()); });
  const page = await offline.newPage();
  page.on('pageerror', e => errors.push(e.message));
  for (const url of [pathToFileURL(downloaded), new URL('../dist/pdf_tool.html',import.meta.url)]) {
    await page.goto(url.href);
    await page.waitForFunction(()=>document.querySelector('#engineBadge').textContent.includes('오프라인 엔진 내장됨'));
    assert.equal(await page.locator('#packagerBox').isVisible(),false);
  }

  // Generate raster-only fixture in browser memory. No user PDF is used.
  const jpeg = await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=900;canvas.height=900;
    const ctx=canvas.getContext('2d');
    const im=ctx.createImageData(900,900);
    let x=1;
    for(let i=0;i<im.data.length;i+=4){
      x=(Math.imul(x,1664525)+1013904223)>>>0;
      im.data[i]=(x>>>8)&255;im.data[i+1]=(x>>>16)&255;im.data[i+2]=x>>>24;im.data[i+3]=255;
    }
    ctx.putImageData(im,0,0);
    return canvas.toDataURL('image/jpeg',0.99).split(',')[1];
  });
  async function fixture(name,n) {
    const doc=await PDFDocument.create();
    const img=await doc.embedJpg(Buffer.from(jpeg,'base64'));
    for(let i=0;i<n;i++) doc.addPage([216,216]).drawImage(img,{x:0,y:0,width:216,height:216});
    return {name,mimeType:'application/pdf',buffer:Buffer.from(await doc.save())};
  }
  const first = await fixture('scan-a.pdf',2);
  const second = await fixture('scan-b.pdf',1);
  await page.locator('#fileInput').setInputFiles(first);
  await page.waitForFunction(()=>!document.querySelector('#btnStart').disabled);
  await page.locator('[data-act=preview]').click();
  for(const [mode, marker] of [['color','컬러'],['gray','회색조'],['bw_flate','1-bit']]){
    await page.locator('#colorSelect').selectOption(mode);
    await page.waitForFunction(expected=>{const t=document.querySelector('#previewStatus').innerText;return t.includes(expected)&&t.includes('페이지 미리보기')},marker);
  }
  await page.locator('#previewZoomCheck').check();
  await page.locator('#workerSelect').selectOption('2');
  await page.locator('#splitSize').fill('1');
  const queueDownloads=[];
  page.on('download', d=>queueDownloads.push(d));
  await page.locator('#btnStart').click();
  await page.waitForFunction(()=>document.querySelector('#statusText').innerText.includes('작업 완료: 압축 1개'));
  const output = queueDownloads.find(x=>x.suggestedFilename().endsWith('.pdf'));
  const report = queueDownloads.find(x=>x.suggestedFilename().endsWith('.csv'));
  assert.ok(output,'compressed download');
  assert.ok(report,'CSV download');
  assert.equal((await PDFDocument.load(await readFile(await output.path()))).getPageCount(),2);
  assert.deepEqual((await readFile(await report.path())).subarray(0,3),Buffer.from([0xEF,0xBB,0xBF]));

  await page.locator('[data-tab=merge]').click();
  await page.locator('#mergeFileInput').setInputFiles([first,second]);
  const [mergeDownload] = await Promise.all([page.waitForEvent('download'),page.locator('#btnMergeStart').click()]);
  assert.equal((await PDFDocument.load(await readFile(await mergeDownload.path()))).getPageCount(),3);
  assert.deepEqual(remoteRequests,[]);
  assert.deepEqual(errors,[]);
  console.log('PASS: local browser packager, offline file://, 3 preview modes, parallel split/merge compression, BOM CSV, manual merge, zero remote requests.');
} finally {
  await browser.close();
  if (server) await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true});
}
