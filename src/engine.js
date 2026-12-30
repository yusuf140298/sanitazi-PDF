import * as pdfjs from 'pdfjs-dist';
import { PDFDocument, PDFDict, PDFArray, PDFStream, PDFName, degrees } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { createWorker, PSM } from 'tesseract.js';

const root = new URL('./', location.href).href;
const vendor = new URL('vendor/', root).href;
pdfjs.GlobalWorkerOptions.workerSrc = vendor + 'pdfjs/pdf.worker.min.mjs';
const rawFont = () => fetch(root+'fonts/Inter-Regular.ttf').then(r=>{if(!r.ok)throw Error('Font lokal tidak tersedia.');return r.arrayBuffer()});
const abortCheck = signal => { if(signal?.aborted) throw new DOMException('Dibatalkan oleh pengguna','AbortError'); };
const clean = s => String(s??'').normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g,' ').replace(/\s+/g,' ').trim();
const significant = s => (s.match(/[\p{L}\p{N}]/gu)||[]).length;
const normalized = s => clean(s).normalize('NFKC').replace(/\s+/g,'').toLowerCase();
const clamp = (x,lo,hi) => Math.min(hi,Math.max(lo,x));
const message = err => err instanceof Error ? err.message : String(err);
const formatSize = n => (n/1024/1024).toFixed(2)+' MiB';
const timeout = (promise,ms,label,signal) => new Promise((resolve,reject)=>{
  let id; const cancel=()=>finish(reject,new DOMException('Dibatalkan','AbortError'));
  const finish=(fn,value)=>{clearTimeout(id);signal?.removeEventListener('abort',cancel);fn(value)};
  id=setTimeout(()=>finish(reject,new Error(label)),ms);
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)cancel();
  Promise.resolve(promise).then(v=>finish(resolve,v),e=>finish(reject,e));
});
function pdfTask(bytes) {
  return pdfjs.getDocument({data:bytes.slice(),cMapUrl:vendor+'pdfjs/cmaps/',cMapPacked:true,
    standardFontDataUrl:vendor+'pdfjs/standard_fonts/',wasmUrl:vendor+'pdfjs/wasm/',
    iccUrl:vendor+'pdfjs/iccs/',enableXfa:false,isEvalSupported:false,
    stopAtErrors:true,disableAutoFetch:true,disableStream:true,maxImageSize:-1,
    canvasMaxAreaInBytes:64_000_000});
}
function inspectObjects(doc, forbidden){
  const seen=new Set(),hits=new Set();
  function walk(o){
    if(!o || seen.has(o))return;seen.add(o);
    if(o instanceof PDFStream)walk(o.dict);
    else if(o instanceof PDFDict){
      for(const [k,v] of o.entries()){
        const name=k.decodeText();
        if(forbidden.has(name))hits.add(name);
        if(name==='FT' && v instanceof PDFName && v.decodeText()==='Sig')hits.add('Sig');
        if(name==='Type' && v instanceof PDFName && ['Sig','Filespec','EmbeddedFile'].includes(v.decodeText()))hits.add(v.decodeText());
        walk(v);
      }
    }else if(o instanceof PDFArray){for(let i=0;i<o.size();i++)walk(o.get(i));}
  }
  for(const [,obj] of doc.context.enumerateIndirectObjects())walk(obj);
  return [...hits];
}
const riskyKeys=new Set(['JS','JavaScript','OpenAction','AA','Launch','EmbeddedFiles','AcroForm','XFA','RichMedia','Annots','AF','ByteRange','Metadata']);
const signatureKeys=new Set(['ByteRange','XFA','AcroForm']);
async function sourceInfo(bytes, allowSigned){
  try{
    const doc=await PDFDocument.load(bytes,{updateMetadata:false,ignoreEncryption:false,throwOnInvalidObject:true});
    const found=inspectObjects(doc,signatureKeys);
    if(found.includes('XFA'))throw Error('PDF memakai formulir XFA; tidak diproses untuk menghindari kehilangan isi.');
    if((found.includes('Sig')||found.includes('ByteRange'))&&!allowSigned) throw Error('PDF terdeteksi bertanda tangan/berkolom tanda tangan digital. Aktifkan izin salinan hanya jika sesuai kebutuhan.');
    return {signed:found.includes('Sig')||found.includes('ByteRange'),unverified:false,forms:found.includes('AcroForm')};
  }catch(err){
    if(/XFA|tanda tangan|encrypted|password|encryption/i.test(message(err)))throw err;
    // Tidak boleh membangun ulang jika tanda tangan tidak bisa diperiksa.
    throw Error('Struktur sumber tidak dapat diperiksa dengan aman: '+message(err).slice(0,160));
  }
}
function canvasBlob(canvas,type='image/jpeg',quality=.88){
  return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Gagal mengenkode gambar.')),type,quality));
}
async function render(page,dpi,signal){
  abortCheck(signal);
  const base=page.getViewport({scale:1});
  if(!Number.isFinite(base.width)||!Number.isFinite(base.height)||base.width<1||base.height<1||base.width>20000||base.height>20000)throw Error('Dimensi halaman tidak valid.');
  const scale=Math.min(dpi/72,Math.sqrt(12_000_000/(base.width*base.height)),4096/Math.max(base.width,base.height));
  const viewport=page.getViewport({scale});
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
  const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
  const task=page.render({canvas,canvasContext:ctx,viewport,background:'#fff',annotationMode:pdfjs.AnnotationMode.ENABLE});
  const cancel=()=>task.cancel();signal?.addEventListener('abort',cancel,{once:true});
  let timer;
  try{timer=setTimeout(cancel,90_000);await task.promise;abortCheck(signal);return {canvas,viewport,base,scale};}
  catch(e){canvas.width=canvas.height=0;throw e;}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
function looksBlank(canvas){
  const thumb=document.createElement('canvas');thumb.width=256;thumb.height=Math.max(1,Math.round(256*canvas.height/canvas.width));
  const ctx=thumb.getContext('2d',{willReadFrequently:true});ctx.drawImage(canvas,0,0,thumb.width,thumb.height);
  const a=ctx.getImageData(0,0,thumb.width,thumb.height).data;
  let ink=0;for(let i=0;i<a.length;i+=4)if(Math.min(a[i],a[i+1],a[i+2])<225)ink++;
  return ink===0;
}
async function nativeText(page,base){
  const c=await page.getTextContent();
  return c.items.filter(i=>'str' in i).map(i=>{
    const str=clean(i.str);const m=pdfjs.Util.transform(base.transform,i.transform);
    const height=Math.max(.5,Math.hypot(m[2],m[3]));
    const angle=Math.atan2(-m[1],m[0])*180/Math.PI;
    return {text:str,x:m[4],y:base.height-m[5],size:height,width:Math.max(0,i.width||0),angle};
  }).filter(x=>x.text&&Number.isFinite(x.x)&&Number.isFinite(x.y)&&Number.isFinite(x.size)&&x.x>=-2&&x.x<=base.width+2&&x.y>=-2&&x.y<=base.height+2);
}
function ocrWords(data,rendered){
  const {canvas,base}=rendered, sx=base.width/canvas.width,sy=base.height/canvas.height;
  const words=[];
  for(const block of data.blocks||[])for(const para of block.paragraphs||[])for(const line of para.lines||[])for(const w of line.words||[]){
    const text=clean(w.text);const b=w.bbox;
    if(!text||!b||![b.x0,b.y0,b.x1,b.y1].every(Number.isFinite))continue;
    const x0=clamp(b.x0,0,canvas.width),x1=clamp(b.x1,0,canvas.width),y0=clamp(b.y0,0,canvas.height),y1=clamp(b.y1,0,canvas.height);
    if(x1<=x0||y1<=y0)continue;
    words.push({text,x:x0*sx,y:base.height-y1*sy,size:Math.max(1,(y1-y0)*sy*.85),width:(x1-x0)*sx,angle:0,confidence:w.confidence});
  }
  return words;
}
function score(words){return words.reduce((s,w)=>s+significant(w.text)*Math.max(.05,(w.confidence??100)/100),0)}
class OcrRunner{
  constructor(lang,signal,progress){this.lang=lang;this.signal=signal;this.progress=progress;this.worker=null;this.alive=true;}
  async get(){
    if(this.worker)return this.worker;
    const creating=createWorker(this.lang.split('+'),1,{workerPath:vendor+'ocr/worker.min.js',
      corePath:vendor+'ocr/core/',langPath:vendor+'ocr/lang/',workerBlobURL:false,cacheMethod:'none',
      logger:m=>{if(m.status==='recognizing text')this.progress('OCR '+Math.round(m.progress*100)+'%');else this.progress('Menyiapkan mesin OCR…');}});
    try{this.worker=await timeout(creating,120_000,'Inisialisasi OCR melebihi batas waktu.',this.signal);return this.worker;}
    catch(e){creating.then(w=>w.terminate()).catch(()=>{});throw e;}
  }
  async run(image,psm){
    try{
      const worker=await this.get();await worker.setParameters({tessedit_pageseg_mode:psm});
      const {data}=await timeout(worker.recognize(image.canvas,{}, {text:true,blocks:true}),90_000,'OCR melebihi batas waktu.',this.signal);
      return ocrWords(data,image);
    }catch(e){await this.close();throw e;}
  }
  async close(){if(this.worker){const w=this.worker;this.worker=null;try{await w.terminate();}catch{}}}
}
async function embedText(page,font,words){
  let expected='', skipped=0;
  const chars=new Set(font.getCharacterSet());
  for(const w of words){
    let text='';
    for(const ch of w.text){if(chars.has(ch.codePointAt(0)))text+=ch;else skipped++;}
    text=clean(text);
    if(!text)continue;
    const size=clamp(w.size,1,1000);
    const width=font.widthOfTextAtSize(text,size);
    const fitted=width&&w.width>0?Math.min(size,size*w.width/width):size;
    try{page.drawText(text,{x:w.x,y:w.y,size:Math.max(.6,fitted),font,opacity:0,rotate:degrees(w.angle||0)});expected+=text+' ';}
    catch{skipped+=text.length;}
  }
  return {expected:clean(expected),skipped};
}
async function preview(canvas){
  const t=document.createElement('canvas');const scale=Math.min(1,520/canvas.width,700/canvas.height);
  t.width=Math.max(1,Math.round(canvas.width*scale));t.height=Math.max(1,Math.round(canvas.height*scale));t.getContext('2d').drawImage(canvas,0,0,t.width,t.height);
  const blob=await canvasBlob(t,'image/jpeg',.86);t.width=t.height=0;return blob;
}
const qualities={small:[150,.78],balanced:[200,.88],high:[300,.94]};
export async function sanitizePdf(file, options, onProgress, signal){
  const {mode,preset,lang,strict,allowSigned,limit}=options;
  if(file.size>100*1024*1024)throw Error('Ukuran sumber melebihi 100 MiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());abortCheck(signal);
  if(!new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-'))throw Error('Berkas bukan PDF.');
  onProgress(2,'Memeriksa struktur sumber…');
  const info=await sourceInfo(bytes,allowSigned);
  const task=pdfTask(bytes);const notes=[];
  if(info.signed)notes.push('Tanda tangan digital tidak dipertahankan; ini hanya salinan baru.');
  if(info.forms)notes.push('Formulir terdeteksi: periksa nilai, kotak centang, dan tanda tangan visual terhadap sumber.');
  if(mode==='hybrid')notes.push('Hybrid memakai teks sumber yang terdeteksi; teks tersembunyi sumber dapat ikut direkonstruksi. Gunakan OCR visual untuk ekstraksi ulang.');
  const runner=new OcrRunner(lang,signal,s=>onProgress(null,s));
  const records=[];let originalPreview=null,outputPreview=null;
  try{
    const pdf=await timeout(task.promise,90_000,'PDF tidak dapat dibuka dalam batas waktu.',signal);
    if(pdf.isPureXfa)throw Error('Formulir XFA tidak didukung.');
    if(pdf.numPages<1||pdf.numPages>150)throw Error('Jumlah halaman harus 1–150.');
    const fontBytes=mode==='image'?null:await rawFont();
    let [dpi,quality]=qualities[preset]||qualities.balanced;
    const target=limit>0?limit*1024*1024:0;
    let outBytes, outputDoc, lastExpected=[];
    const maxPass=target?4:1;
    for(let pass=0;pass<maxPass;pass++){
      abortCheck(signal);outputDoc=await PDFDocument.create();
      outputDoc.setTitle('Dokumen PDF');outputDoc.setProducer('SanitizerPDF 2.0');
      outputDoc.setCreator('SanitizerPDF 2.0');
      if(mode!=='image')outputDoc.registerFontkit(fontkit);
      const font=fontBytes?await outputDoc.embedFont(fontBytes,{subset:true}):null;
      lastExpected=[];
      for(let i=1;i<=pdf.numPages;i++){
        abortCheck(signal);onProgress(5+Math.round((i-1)/pdf.numPages*75), 'Halaman '+i+'/'+pdf.numPages+' · '+(pass?'optimasi ukuran':'pembangunan ulang'));
        const page=await pdf.getPage(i);let rendered;
        try{
          rendered=await render(page,dpi,signal);
          if(i===1&&pass===0)originalPreview=await preview(rendered.canvas);
          const {canvas,base}=rendered;
          let r=records[i-1];
          if(!r){
            let words=[],source='Gambar',warning='',blank=looksBlank(canvas);
            if(mode!=='image'&&!blank){
              if(mode==='hybrid'&&!info.forms){
                try{words=await nativeText(page,base);}catch{warning='Ekstraksi teks asli gagal; mencoba OCR.';}
                const native=words.map(x=>x.text).join(' ');
                if(significant(native)>0&&!native.includes('\ufffd'))source='Teks asli';
                else words=[];
              }
              if(source!=='Teks asli'){
                source='OCR';
                try{
                  let first=[];let ocrImage=rendered;
                  if(rendered.scale*72<220)ocrImage=await render(page,250,signal);
                  try{first=await runner.run(ocrImage,PSM.AUTO);}catch(e){abortCheck(signal);warning='OCR pertama gagal; mencoba mode sparse.';}
                  if(score(first)<12){
                    let second=[];try{second=await runner.run(ocrImage,PSM.SPARSE_TEXT);}catch(e){abortCheck(signal);warning='OCR ulang gagal.';}
                    if(score(second)>score(first))first=second;
                  }
                  if(ocrImage!==rendered)ocrImage.canvas.width=ocrImage.canvas.height=0;
                  words=first.filter(w=>significant(w.text)>0||score(first)>0);
                  if(!words.length)warning='Tidak ada teks terdeteksi. Periksa apakah halaman hanya gambar/stempel atau OCR gagal.';
                  else if(words.reduce((a,w)=>a+(w.confidence??0),0)/words.length<65)warning='Kepercayaan OCR rendah; tinjau teks terhadap sumber.';
                }catch(e){abortCheck(signal);warning='OCR gagal: '+message(e).slice(0,100);words=[];}
              }
            }else if(blank&&mode!=='image')source='Tampak kosong';
            r={page:i,source,words,warning,blank};records.push(r);
          }
          const blob=await canvasBlob(canvas,'image/jpeg',quality);
          const img=await outputDoc.embedJpg(await blob.arrayBuffer());
          const out=outputDoc.addPage([base.width,base.height]);out.drawImage(img,{x:0,y:0,width:base.width,height:base.height});out.node.delete(PDFName.of('Annots'));
          const result=font?await embedText(out,font,r.words):{expected:'',skipped:0};
          lastExpected.push(result.expected);
          r.skipped=result.skipped;r.dpi=Math.round(rendered.scale*72);
        }finally{if(rendered){rendered.canvas.width=rendered.canvas.height=0;}page.cleanup();}
        await new Promise(r=>setTimeout(r,0));
      }
      onProgress(84,'Menyimpan PDF baru…');outBytes=await outputDoc.save({useObjectStreams:false,addDefaultPage:false});
      if(!target||outBytes.length<=target||pass===maxPass-1)break;
      dpi=Math.max(120,Math.round(dpi*.83));quality=Math.max(.62,quality-.09);
    }
    await runner.close();abortCheck(signal);
    onProgress(88,'Memeriksa struktur PDF keluaran…');
    const verification=await PDFDocument.load(outBytes,{updateMetadata:false,throwOnInvalidObject:true});
    const hits=inspectObjects(verification,riskyKeys);
    if(hits.length)throw Error('Validasi struktur gagal: objek tidak diharapkan '+hits.join(', '));
    if(verification.getPageCount()!==pdf.numPages)throw Error('Jumlah halaman hasil berbeda dari sumber.');
    const verifyTask=pdfTask(outBytes);
    try{
      const finalPdf=await timeout(verifyTask.promise,60_000,'PDF keluaran tidak dapat dibuka.',signal);
      if(finalPdf.numPages!==pdf.numPages)throw Error('Jumlah halaman keluaran tidak sesuai.');
      for(let i=1;i<=finalPdf.numPages;i++){
        abortCheck(signal);onProgress(88+Math.round(i/finalPdf.numPages*10),'Validasi halaman '+i+'/'+finalPdf.numPages);
        const page=await finalPdf.getPage(i),r=records[i-1];
        const data=await page.getTextContent();
        const got=data.items.filter(x=>'str' in x).map(x=>x.str).join(' ');
        const want=lastExpected[i-1];
        const normGot=normalized(got),normWant=normalized(want);
        r.expected=significant(want);r.extracted=significant(got);
        r.match=normWant===normGot;
        if(mode==='image')r.status='Gambar';
        else if(r.blank&&!r.extracted)r.status='Tampak kosong';
        else if(r.expected>0&&r.extracted>0&&r.match&&!r.skipped&&!r.warning)r.status='Searchable';
        else if(r.expected>0&&r.extracted>0&&r.match)r.status='Perlu tinjauan';
        else r.status='Teks tidak terverifikasi';
        // Render tiap halaman hasil untuk memastikan dekoder dapat membuka gambar.
        const thumb=await render(page,56,signal);
        if(i===1)outputPreview=await preview(thumb.canvas);
        thumb.canvas.width=thumb.canvas.height=0;page.cleanup();
      }
    }finally{await verifyTask.destroy();}
    const unverified=records.filter(r=>r.status==='Teks tidak terverifikasi'||r.skipped>0).length;
    const warnings=records.filter(r=>r.warning||r.status==='Perlu tinjauan'||r.skipped>0).length;
    const missed=target>0&&outBytes.length>target;
    if(missed)notes.push('Target ukuran belum tercapai dalam batas kualitas dan jumlah percobaan. Hasil: '+formatSize(outBytes.length)+'.');
    if(unverified)notes.push(unverified+' halaman memiliki teks tidak terverifikasi atau karakter yang tidak dapat ditanam.');
    if(warnings)notes.push(warnings+' halaman memerlukan pemeriksaan OCR/karakter.');
    const blocked=mode!=='image'&&strict&&unverified>0;
    const status=blocked?'blocked':(warnings||unverified||missed||info.signed||info.forms||mode==='image'||records.some(r=>r.blank))?'review':'pass';
    onProgress(100,'Validasi selesai.');
    return {name:file.name,originalSize:file.size,size:outBytes.length,total:pdf.numPages,mode,preset,limit,
      structure:'PDF baru dibuka kembali, jumlah halaman sama, tidak ditemukan objek terlarang pada pemeriksaan lokal.',
      status,notes,records:records.map(({words,...r})=>r),blob:new Blob([outBytes],{type:'application/pdf'}),
      originalPreview,outputPreview};
  }finally{await runner.close();await task.destroy();}
}
