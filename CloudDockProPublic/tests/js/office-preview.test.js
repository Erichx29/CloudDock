const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const office = require('../../webdav-src/lib/office-preview');

function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const method = f.method === 'store' ? 0 : 8;
    const data = method === 0 ? raw : zlib.deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(f.declaredUncompSize || raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(f.declaredUncompSize || raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

const DOC_XML = '<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>'
  + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>项目计划</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>第一段 &amp; 内容</w:t></w:r><w:r><w:br/><w:t>换行后</w:t></w:r></w:p>'
  + '<w:tbl>'
  + '<w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>年龄</w:t></w:r></w:p></w:tc></w:tr>'
  + '<w:tr><w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr>'
  + '</w:tbl>'
  + '<w:p><w:r><w:t>结尾</w:t></w:r></w:p>'
  + '</w:body></w:document>';

const SHEET_XML = '<?xml version="1.0"?><worksheet><sheetData>'
  + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row>'
  + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="str"><v>ok</v></c></row>'
  + '<row r="3"><c r="A3" t="inlineStr"><is><t>内联</t></is></c><c r="C3" t="b"><v>1</v></c></row>'
  + '</sheetData></worksheet>';

const SLIDE1 = '<p:sld><p:cSld><p:spTree><p:sp><p:txBody>'
  + '<a:p><a:r><a:t>标题一</a:t></a:r></a:p>'
  + '<a:p><a:r><a:t>要点 A</a:t></a:r><a:br/><a:r><a:t>要点 B</a:t></a:r></a:p>'
  + '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
const SLIDE2 = '<p:sld><p:cSld><p:spTree><p:sp><p:txBody>'
  + '<a:p><a:r><a:t>第二页</a:t></a:r></a:p>'
  + '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>';

test('docx parses headings, paragraphs, tables and xml entities', () => {
  const buf = makeZip([{ name: 'word/document.xml', data: DOC_XML }]);
  const out = office.parseOfficeBuffer(buf, 'plan.docx');
  assert.equal(out.kind, 'word');
  assert.equal(out.truncated, false);
  assert.deepEqual(out.blocks[0], { t: 'p', text: '项目计划', style: 1 });
  assert.equal(out.blocks[1].t, 'p');
  assert.ok(out.blocks[1].text.indexOf('第一段 & 内容') >= 0);
  assert.ok(out.blocks[1].text.indexOf('换行后') >= 0);
  const table = out.blocks.find(b => b.t === 'table');
  assert.deepEqual(table.rows, [['姓名', '年龄'], ['张三', '30']]);
  assert.equal(out.blocks[out.blocks.length - 1].text, '结尾');
});

test('docx stored entries also parse', () => {
  const buf = makeZip([{ name: 'word/document.xml', data: DOC_XML, method: 'store' }]);
  const out = office.parseOfficeBuffer(buf, 'plan.docx');
  assert.equal(out.blocks.length, 4);
});

test('xlsx parses sheets, shared strings, inline strings and booleans', () => {
  const buf = makeZip([
    { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="统计&amp;汇总" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>姓名</t></si><si><t>Alice</t></si></sst>' },
    { name: 'xl/worksheets/sheet1.xml', data: SHEET_XML }
  ]);
  const out = office.parseOfficeBuffer(buf, 'data.xlsx');
  assert.equal(out.kind, 'sheet');
  assert.equal(out.sheets.length, 1);
  assert.equal(out.sheets[0].name, '统计&汇总');
  assert.deepEqual(out.sheets[0].rows, [
    ['姓名', '42'],
    ['Alice', 'ok'],
    ['内联', '', 'TRUE']
  ]);
  assert.equal(out.truncated, false);
});

test('xlsx falls back to sheet1.xml when workbook relationships are missing', () => {
  const buf = makeZip([
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row><c r="A1"><v>7</v></c></row></sheetData></worksheet>' }
  ]);
  const out = office.parseOfficeBuffer(buf, 'plain.xlsx');
  assert.equal(out.kind, 'sheet');
  assert.equal(out.sheets.length, 1);
  assert.equal(out.sheets[0].name, 'Sheet1');
  assert.deepEqual(out.sheets[0].rows, [['7']]);
});

test('pptx parses slides ordered by slide number', () => {
  const buf = makeZip([
    { name: 'ppt/slides/slide2.xml', data: SLIDE2 },
    { name: 'ppt/slides/slide1.xml', data: SLIDE1 }
  ]);
  const out = office.parseOfficeBuffer(buf, 'deck.pptx');
  assert.equal(out.kind, 'slides');
  assert.equal(out.slides.length, 2);
  assert.equal(out.slides[0].index, 1);
  assert.equal(out.slides[1].index, 2);
  assert.ok(out.slides[0].lines.indexOf('标题一') >= 0);
  assert.ok(out.slides[0].lines.some(l => l.indexOf('要点 A') >= 0 && l.indexOf('要点 B') >= 0));
  assert.deepEqual(out.slides[1].lines, ['第二页']);
});

test('rejects unsupported extensions, fake zips, missing parts and oversized entries', () => {
  const notZip = Buffer.from('definitely not a zip');
  assert.throws(() => office.parseOfficeBuffer(notZip, 'a.txt'), e => e.code === 'unsupported_office');
  assert.throws(() => office.parseOfficeBuffer(notZip, 'a.docx'), e => e.code === 'invalid_office');
  const noDoc = makeZip([{ name: 'foo.txt', data: 'x' }]);
  assert.throws(() => office.parseOfficeBuffer(noDoc, 'a.docx'), e => e.code === 'invalid_office');
  const huge = makeZip([{ name: 'word/document.xml', data: '<w:document/>', declaredUncompSize: 40 * 1024 * 1024 }]);
  assert.throws(() => office.parseOfficeBuffer(huge, 'a.docx'), e => e.code === 'office_too_large');
});

test('docx blocks are truncated when document is too large', () => {
  let xml = '<w:document><w:body>';
  for (let i = 0; i < 1500 + 10; i++) xml += '<w:p><w:r><w:t>line ' + i + '</w:t></w:r></w:p>';
  xml += '</w:body></w:document>';
  const buf = makeZip([{ name: 'word/document.xml', data: xml }]);
  const out = office.parseOfficeBuffer(buf, 'long.docx');
  assert.equal(out.truncated, true);
  assert.ok(out.blocks.length <= 1500);
});

test('service preview enforces bounded download and propagates parsed result', async () => {
  const fixture = makeZip([{ name: 'word/document.xml', data: DOC_XML }]);
  let calls = [];
  const service = office.createOfficePreviewService({
    downloadBuffer: async (username, fileId, maxBytes) => {
      calls.push({ username, fileId, maxBytes });
      return fixture;
    }
  });
  const out = await service.preview('alice', 'file_1', 'plan.docx');
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'word');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fileId, 'file_1');
  assert.ok(calls[0].maxBytes > 0);
  await assert.rejects(() => service.preview('alice', 'file_1', 'bad.txt'), e => e.code === 'unsupported_office');
  const failing = office.createOfficePreviewService({
    downloadBuffer: async () => { const e = new Error('too big'); e.code = 'office_too_large'; throw e; }
  });
  await assert.rejects(() => failing.preview('alice', 'file_1', 'plan.docx'), e => e.code === 'office_too_large');
});
