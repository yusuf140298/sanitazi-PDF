import { mkdir, cp, readdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
const pub='public/vendor';
await mkdir(pub,{recursive:true});
for (const name of ['cmaps','standard_fonts','wasm','iccs']) await cp('node_modules/pdfjs-dist/'+name,pub+'/pdfjs/'+name,{recursive:true});
await copyFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs',pub+'/pdfjs/pdf.worker.min.mjs');
await mkdir(pub+'/ocr/core',{recursive:true});
await mkdir(pub+'/ocr/lang',{recursive:true});
await copyFile('node_modules/tesseract.js/dist/worker.min.js',pub+'/ocr/worker.min.js');
await copyFile('node_modules/tesseract.js/dist/worker.min.js.LICENSE.txt',pub+'/ocr/worker.min.js.LICENSE.txt');
for(const file of await readdir('node_modules/tesseract.js-core')) if(file.includes('-lstm.')||file==='LICENSE') await copyFile(join('node_modules/tesseract.js-core',file),join(pub+'/ocr/core',file));
for(const lang of ['ind','eng']) await copyFile('node_modules/@tesseract.js-data/'+lang+'/4.0.0_best_int/'+lang+'.traineddata.gz',pub+'/ocr/lang/'+lang+'.traineddata.gz');
await mkdir(pub+'/licenses',{recursive:true});
for(const [pkg, filename] of [['pdfjs-dist','LICENSE'],['pdf-lib','LICENSE.md'],['@pdf-lib/fontkit','LICENSE.md'],['tesseract.js','LICENSE.md']]){
  try { await copyFile('node_modules/'+pkg+'/'+filename,pub+'/licenses/'+pkg.replace('/','-').replace('@','')+'.txt'); } catch {}
}
for(const pkg of ['pako','tslib','@pdf-lib/standard-fonts','@pdf-lib/upng','bmp-js','zlibjs','wasm-feature-detect','idb-keyval','regenerator-runtime','is-url']){
  const dir='node_modules/'+pkg;
  try{for(const f of await readdir(dir))if(/^(license|copying|notice)/i.test(f))await copyFile(join(dir,f),join(pub+'/licenses',pkg.replace('/','-').replace('@','')+'-'+f));}catch{}
}
