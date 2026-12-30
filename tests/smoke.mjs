import { chromium } from 'playwright';
import { PDFDocument, StandardFonts, rgb, PDFName } from 'pdf-lib';
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root=path.resolve('dist');
const csp="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'";
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm','.ttf':'font/ttf','.gz':'application/gzip'};
const server=createServer(async(req,res)=>{
 try{const p=path.resolve(root,'.'+decodeURIComponent(new URL(req.url,'http://local').pathname));if(!p.startsWith(root+path.sep)&&p!==root)throw Error('invalid');const f=(await stat(p)).isDirectory()?path.join(p,'index.html'):p;res.writeHead(200,{'Content-Type':types[path.extname(f)]||'application/octet-stream','Content-Security-Policy':csp});res.end(await readFile(f));}
 catch{res.writeHead(404);res.end('not found');}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{}),headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
 page.on('pageerror',e=>console.error('PAGE ERROR',e.message));
 page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')console.log('BROWSER',m.type(),m.text().slice(0,400));});
 const external=[];page.on('request',r=>{if(!r.url().startsWith(origin)&&!r.url().startsWith('blob:')&&!r.url().startsWith('data:'))external.push(r.url())});
 await page.goto(origin);await page.locator('#modeHint').waitFor();
 await mkdir('tests/artifacts',{recursive:true});
 if(!process.env.SKIP_SCREENSHOTS)await page.screenshot({path:'tests/artifacts/desktop.png',fullPage:true});
 const png=await page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=1200;c.height=800;const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,1200,800);g.fillStyle='black';g.font='bold 55px Arial';g.fillText('DOKUMEN UJI BPJS',60,120);g.font='40px Arial';g.fillText('Nomor simulasi 123456789',60,210);g.fillText('Contoh pemeriksaan dokumen',60,290);return c.toDataURL('image/png').split(',')[1];
 });
 const src=await PDFDocument.create();const font=await src.embedFont(StandardFonts.Helvetica);
 const native=src.addPage([595,842]);native.drawText('Dokumen Uji Native 987654321',{x:45,y:770,size:21,font,color:rgb(0,0,0)});
 const scan=src.addPage([600,400]);const img=await src.embedPng(Buffer.from(png,'base64'));scan.drawImage(img,{x:0,y:0,width:600,height:400});
 src.addPage([595,842]);
 src.addJavaScript('test','app.alert("should not run")');await src.attach(Buffer.from('not carried'),'dummy.txt',{mimeType:'text/plain'});
 const pdf=Buffer.from(await src.save());
 await page.locator('#fileInput').setInputFiles({name:'uji-hybrid.pdf',mimeType:'application/pdf',buffer:pdf});
 await page.locator('#start').click();
 await page.locator('.result-card').waitFor({timeout:180000});
 await page.waitForFunction(()=>document.getElementById('start').disabled===false,{timeout:180000});
 console.log('HYBRID',await page.locator('.result-card').innerText());
 const status=await page.locator('.result-card .status').innerText();
 assert.match(status,/Tinjauan|Terverifikasi|Perlu tinjauan/i);
 const jsonDownload=page.waitForEvent('download');await page.getByRole('button',{name:'Laporan JSON'}).click();const json=await jsonDownload;const report=JSON.parse(await readFile(await json.path(),'utf8'));
 console.log(JSON.stringify(report,null,2));
 assert.equal(report.total,3);assert.equal(report.records[0].source,'Teks asli');assert.equal(report.records[0].status,'Searchable');
 assert.equal(report.records[1].source,'OCR');assert.ok(report.records[1].extracted>10);assert.ok(report.records[1].match);
 assert.equal(report.records[2].status,'Tampak kosong');
 const dlPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Unduh PDF'}).click();const dl=await dlPromise;const output=await PDFDocument.load(await readFile(await dl.path()));
 assert.equal(output.getPageCount(),3);assert.equal(output.catalog.has(PDFName.of('Names')),false);
 assert.equal(output.catalog.has(PDFName.of('OpenAction')),false);
 await page.locator('.result-detail summary').click();if(!process.env.SKIP_SCREENSHOTS)await page.screenshot({path:'tests/artifacts/result.png',fullPage:true});
 await page.locator('#clear').click();await page.locator('#mode').selectOption('image');await page.locator('#fileInput').setInputFiles({name:'uji-gambar.pdf',mimeType:'application/pdf',buffer:pdf});
 await page.locator('#start').click();await page.locator('.result-card').waitFor({timeout:90000});
 assert.match(await page.locator('.result-card .status').innerText(),/Perlu tinjauan/);
 console.log('MODE GAMBAR OK');
 await page.locator('#clear').click();await page.locator('#mode').selectOption('ocr');
 const shape=await PDFDocument.create();const shapePage=shape.addPage([300,300]);shapePage.drawCircle({x:150,y:150,size:70,color:rgb(.3,.3,.3)});
 await page.locator('#fileInput').setInputFiles({name:'uji-nonteks.pdf',mimeType:'application/pdf',buffer:Buffer.from(await shape.save())});
 await page.locator('#start').click();await page.locator('.result-card').waitFor({timeout:180000});
 assert.equal(await page.locator('.result-card .status').innerText(),'Diblokir: teks');
 assert.equal(await page.getByRole('button',{name:'PDF diblokir oleh validasi'}).isDisabled(),true);
 console.log('STRICT OCR BLOKIR GAMBAR NONTEKS OK');
 await page.locator('#clear').click();await page.locator('#mode').selectOption('image');
 const signed=await PDFDocument.create();signed.addPage([300,300]);signed.catalog.set(PDFName.of('ByteRange'),signed.context.obj([0,10,20,30]));
 await page.locator('#fileInput').setInputFiles({name:'uji-tandatangan.pdf',mimeType:'application/pdf',buffer:Buffer.from(await signed.save())});
 await page.locator('#start').click();await page.locator('.result-card').waitFor({timeout:15000});
 assert.match(await page.locator('.result-card').innerText(),/tanda tangan/i);
 console.log('DETEKSI SIGNATURE OK');
 await page.locator('#clear').click();await page.locator('#fileInput').setInputFiles({name:'bukan.pdf',mimeType:'application/pdf',buffer:Buffer.from('bukan pdf')});await page.locator('#start').click();await page.locator('.result-card').waitFor({timeout:15000});
 assert.equal(await page.locator('.result-card .status').innerText(),'Gagal');
 console.log('VALIDASI INPUT OK');assert.deepEqual(external,[]);console.log('Tidak ada request origin eksternal; PASS');
 await page.setViewportSize({width:390,height:844});await page.locator('#clear').click();if(!process.env.SKIP_SCREENSHOTS)await page.screenshot({path:'tests/artifacts/mobile.png',fullPage:true});
}finally{await browser?.close();await new Promise(r=>server.close(r));}
