import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { PDFDocument, PDFName } from 'pdf-lib';
import { createZip, folderEntries } from '../src/archive.js';

// Exercise filtering and filename collisions before testing the browser workflow.
const blob = new Blob(['PDF test']);
const entries = folderEntries([
  { name:'a?.pdf', relativePath:'Folder/a?.pdf', status:'pass', blob },
  { name:'a*.pdf', relativePath:'Folder/a*.pdf', status:'review', blob },
  { name:'a.pdf', relativePath:'Folder/sub/a.pdf', status:'blocked', blob },
  { name:'b.pdf', relativePath:'Folder/b.pdf', status:'error' },
]);
assert.deepEqual(entries.map(e => e.name), ['Folder/a_.pdf', 'Folder/a_ (2).pdf']);
await assert.rejects(createZip([]));
await assert.rejects(createZip([{ name:'../escape.pdf', blob }]));

const fixtures = await mkdtemp(path.join(tmpdir(), 'sanitizer-folders-'));
const folderA = path.join(fixtures, 'Klaim A'), folderB = path.join(fixtures, 'Klaim B');
await mkdir(path.join(folderA, 'Subfolder'), { recursive:true });
await mkdir(folderB);
const doc = await PDFDocument.create();
doc.addPage([200,200]).drawText('Dokumen uji folder');
const pdf = await doc.save();
await Promise.all([
  writeFile(path.join(folderA, 'sama.pdf'), pdf),
  writeFile(path.join(folderA, 'Subfolder', 'sama.pdf'), pdf),
  writeFile(path.join(folderA, 'catatan.txt'), 'Abaikan file ini'),
  writeFile(path.join(folderA, 'rusak.pdf'), 'bukan pdf'),
  writeFile(path.join(folderB, 'résumé.pdf'), pdf),
]);
const signed = await PDFDocument.create();
signed.addPage([200,200]);
signed.catalog.set(PDFName.of('ByteRange'), signed.context.obj([0,10,20,30]));
await writeFile(path.join(folderA, 'signed.pdf'), await signed.save());

const server = await preview({ preview:{ host:'127.0.0.1', port:0, open:false } });
let browser;
try {
  browser = await chromium.launch({ headless:true, ...(process.env.CHROMIUM ? { executablePath:process.env.CHROMIUM } : {}) });
  const page = await browser.newPage({ acceptDownloads:true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name:'Pilih folder', exact:true }).click();
  await (await chooserPromise).setFiles(folderA);
  assert.equal(await page.locator('#count').innerText(), '4 file');
  assert.match(await page.locator('#notices').innerText(), /1 file selain PDF diabaikan/);
  assert.match(await page.locator('#queue').innerText(), /Klaim A\/Subfolder\/sama.pdf/);
  await page.locator('#folderInput').setInputFiles(folderB);
  assert.equal(await page.locator('#count').innerText(), '5 file');
  // Re-selecting the same directory should not duplicate PDFs.
  await page.locator('#folderInput').setInputFiles(folderB);
  assert.equal(await page.locator('#count').innerText(), '5 file');
  await page.locator('#mode').selectOption('image');
  await page.locator('#start').click();
  assert.equal(await page.locator('#chooseFolder').isDisabled(), true);
  await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout:90000 });
  assert.equal(await page.locator('.result-card').count(), 5);
  assert.equal(await page.locator('.folder-download').count(), 2);
  assert.match(await page.locator('.folder-download').first().innerText(), /2 PDF siap diunduh dari 4 file/);
  for (const folder of ['Klaim A', 'Klaim B']) {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name:'Unduh folder ' + folder + ' sebagai ZIP', exact:true }).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), folder + '_sanitized.zip');
    await download.saveAs(path.join(fixtures, folder + '.zip'));
  }
  const pendingPdf = page.waitForEvent('download');
  await page.getByRole('button', { name:'Unduh PDF', exact:true }).first().click();
  const individual = await pendingPdf;
  assert.equal(individual.suggestedFilename(), 'sama.pdf');
  assert.equal((await PDFDocument.load(await readFile(await individual.path()))).getPageCount(), 1);
  await page.locator('#clear').click();
  assert.equal(await page.locator('#folderDownloads').isHidden(), true);
  const invalid = path.join(fixtures, 'Gagal');
  await mkdir(invalid);
  await writeFile(path.join(invalid, 'invalid.pdf'), 'bukan pdf');
  await page.locator('#folderInput').setInputFiles(invalid);
  await page.locator('#start').click();
  await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout:15000 });
  assert.equal(await page.getByRole('button', { name:'Unduh folder Gagal sebagai ZIP' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name:'Unduh PDF', exact:true }).count(), 0);
  await page.locator('#clear').click();
  // A folder larger than the existing limit must be visibly truncated at 25 PDFs.
  const large = path.join(fixtures, 'Banyak');
  await mkdir(large);
  await Promise.all(Array.from({ length:26 }, (_,i) => writeFile(path.join(large, i + '.pdf'), pdf)));
  await page.locator('#folderInput').setInputFiles(large);
  assert.equal(await page.locator('#count').innerText(), '25 file');
  assert.match(await page.locator('#notices').innerText(), /Maksimal 25 file/);
  assert.deepEqual(errors, []);
  console.log('PASS: folder picker, nested PDFs, separate folder ZIPs, duplicate input, rejected files, individual PDF, clear, and queue limit.');
  console.log('ZIP_FIXTURES=' + fixtures);
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
