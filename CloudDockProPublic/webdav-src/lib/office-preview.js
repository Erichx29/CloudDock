/* 5.3.0：Office 文档（OOXML）在线预览解析（纯 Node 内置模块，无第三方依赖）
 * - 自带极简 ZIP 读取（中央目录 + stored/deflate），带条目数与解压体积上限防 zip bomb
 * - docx：段落/标题 + 表格（word/document.xml）
 * - xlsx：共享字符串 + 多工作表（xl/workbook.xml + sharedStrings + worksheets）
 * - pptx：幻灯片文本（ppt/slides/slideN.xml）
 * - 返回结构化 JSON，前端仅以 DOM API/textContent 渲染，不使用 innerHTML
 *
 * This file is a modified work derived from RzdPai/Huawei_Cloud_Webdav, AGPL-3.0.
 */
const zlib = require('zlib');
const driveFs = require('./drive-fs');

const MAX_OFFICE_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4000;
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_OUTPUT_CHARS = 200000;
const MAX_DOC_BLOCKS = 1500;
const MAX_TABLE_ROWS = 80;
const MAX_TABLE_COLS = 20;
const MAX_SHEETS = 6;
const MAX_SHEET_ROWS = 120;
const MAX_SHEET_COLS = 30;
const MAX_SLIDES = 80;
const MAX_SHARED_STRINGS = 200000;

const OOXML_KINDS = {
    docx: 'word', docm: 'word',
    xlsx: 'sheet', xlsm: 'sheet',
    pptx: 'slides', pptm: 'slides'
};

function officeError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function extOf(name) {
    const text = String(name || '');
    const base = text.slice(text.lastIndexOf('/') + 1).replace(/\\/g, '/');
    const clean = base.slice(base.lastIndexOf('/') + 1);
    const idx = clean.lastIndexOf('.');
    if (idx <= 0 || idx === clean.length - 1) return '';
    return clean.slice(idx + 1).toLowerCase();
}

function decodeXmlText(value) {
    return String(value || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, ent) {
        if (ent === 'amp') return '&';
        if (ent === 'lt') return '<';
        if (ent === 'gt') return '>';
        if (ent === 'quot') return '"';
        if (ent === 'apos') return "'";
        let code = 0;
        if (ent.charAt(1) === 'x' || ent.charAt(1) === 'X') code = parseInt(ent.slice(2), 16);
        else code = parseInt(ent.slice(1), 10);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
        try { return String.fromCodePoint(code); } catch (e) { return ''; }
    });
}

function attrOf(tag, name) {
    const src = String(tag || '');
    const escaped = String(name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let m = new RegExp('(?:^|[\\s<])' + escaped + '\\s*=\\s*"([^"]*)"', 'i').exec(src);
    if (!m) m = new RegExp("(?:^|[\\s<])" + escaped + "\\s*=\\s*'([^']*)'", 'i').exec(src);
    return m ? decodeXmlText(m[1]) : '';
}

/* ---------- minimal ZIP reader (central directory + stored/deflate) ---------- */

function readZipEntries(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw officeError('invalid_office', 'Not a zip container');
    let eocd = -1;
    const min = Math.max(0, buffer.length - 65558);
    for (let i = buffer.length - 22; i >= min; i--) {
        if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw officeError('invalid_office', 'Zip end record not found');
    const total = buffer.readUInt16LE(eocd + 10);
    const cdSize = buffer.readUInt32LE(eocd + 12);
    const cdOffset = buffer.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
        throw officeError('invalid_office', 'Zip64 not supported');
    }
    if (total > MAX_ZIP_ENTRIES) throw officeError('office_too_large', 'Too many zip entries');
    if (cdOffset + cdSize > buffer.length) throw officeError('invalid_office', 'Zip central directory out of range');
    const entries = new Map();
    let pos = cdOffset;
    for (let i = 0; i < total; i++) {
        if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
            throw officeError('invalid_office', 'Zip central directory corrupted');
        }
        const method = buffer.readUInt16LE(pos + 10);
        const compSize = buffer.readUInt32LE(pos + 20);
        const uncompSize = buffer.readUInt32LE(pos + 24);
        const nameLen = buffer.readUInt16LE(pos + 28);
        const extraLen = buffer.readUInt16LE(pos + 30);
        const commentLen = buffer.readUInt16LE(pos + 32);
        const localOffset = buffer.readUInt32LE(pos + 42);
        if (pos + 46 + nameLen > buffer.length) throw officeError('invalid_office', 'Zip entry name out of range');
        const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen).replace(/\\/g, '/');
        entries.set(name, { method, compSize, uncompSize, localOffset });
        pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
}

function readZipEntry(buffer, entries, name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.uncompSize > MAX_ZIP_ENTRY_BYTES || entry.compSize > MAX_ZIP_ENTRY_BYTES) {
        throw officeError('office_too_large', 'Zip entry too large');
    }
    const off = entry.localOffset;
    if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
        throw officeError('invalid_office', 'Zip local header invalid');
    }
    const nameLen = buffer.readUInt16LE(off + 26);
    const extraLen = buffer.readUInt16LE(off + 28);
    const start = off + 30 + nameLen + extraLen;
    const end = start + entry.compSize;
    if (end > buffer.length) throw officeError('invalid_office', 'Zip entry data out of range');
    const data = buffer.subarray(start, end);
    if (entry.method === 0) return Buffer.from(data);
    if (entry.method === 8) {
        try {
            return zlib.inflateRawSync(data, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
        } catch (err) {
            if (/maxOutputLength/i.test(String(err && err.message))) {
                throw officeError('office_too_large', 'Zip entry inflate too large');
            }
            throw officeError('invalid_office', 'Zip entry inflate failed');
        }
    }
    throw officeError('invalid_office', 'Unsupported zip compression');
}

function entryText(buffer, entries, name) {
    const buf = readZipEntry(buffer, entries, name);
    return buf ? buf.toString('utf8') : '';
}

/* ---------- DOCX ---------- */

function parseDocxXml(xml) {
    const blocks = [];
    let truncated = false;
    let chars = 0;
    let tblDepth = 0;
    let trDepth = 0;
    let tcDepth = 0;
    let table = null;
    let row = null;
    let cellBuf = '';
    let para = null;
    let inText = false;
    let lastEnd = 0;
    const tagRe = /<(\/?)([A-Za-z0-9_:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
    let m;
    const appendText = function (text) {
        if (!text) return;
        if (tcDepth > 0) cellBuf += text;
        else if (para) para.text += text;
    };
    const emitPara = function () {
        if (!para) return;
        const text = para.text.replace(/\s+$/, '');
        const style = para.style;
        para = null;
        if (!text.trim()) return;
        if (blocks.length >= MAX_DOC_BLOCKS || chars > MAX_OUTPUT_CHARS) { truncated = true; return; }
        chars += text.length;
        blocks.push(style ? { t: 'p', text, style } : { t: 'p', text });
    };
    const closeCell = function () {
        if (row) row.push(cellBuf.replace(/\n+$/, '').trim());
        cellBuf = '';
    };
    const closeRow = function () {
        if (table && row) {
            if (row.length > 0 && table.length < MAX_TABLE_ROWS) {
                if (row.length > MAX_TABLE_COLS) truncated = true;
                row.length = Math.min(row.length, MAX_TABLE_COLS);
                table.push(row);
            } else if (row.length > 0) {
                truncated = true;
            }
        }
        row = null;
    };
    while ((m = tagRe.exec(xml))) {
        const raw = xml.slice(lastEnd, m.index);
        lastEnd = tagRe.lastIndex;
        if (inText && raw) appendText(decodeXmlText(raw));
        const closing = m[1] === '/';
        const name = m[2].toLowerCase();
        const attrText = m[3] || '';
        const selfClosing = m[4] === '/';
        if (!closing) {
            if (name === 'w:tbl') {
                tblDepth += 1;
                if (tblDepth === 1) table = [];
            } else if (name === 'w:tr') {
                trDepth += 1;
                if (tblDepth === 1 && trDepth === 1) row = [];
            } else if (name === 'w:tc') {
                tcDepth += 1;
                if (tblDepth === 1 && trDepth === 1 && tcDepth === 1) cellBuf = '';
            } else if (name === 'w:p') {
                if (tcDepth === 0) para = { text: '', style: 0 };
            } else if (name === 'w:pstyle') {
                if (para && tcDepth === 0) {
                    const val = attrOf(attrText, 'w:val');
                    const hm = /^heading\s*([1-3])$/i.exec(val) || /^heading([1-3])$/i.exec(val);
                    if (hm) para.style = parseInt(hm[1], 10);
                    else if (/^title$/i.test(val)) para.style = 1;
                }
            } else if (name === 'w:t') {
                if (!selfClosing) inText = true;
            } else if ((name === 'w:br' || name === 'w:cr') && selfClosing) {
                appendText('\n');
            }
            continue;
        }
        // closing tags
        if (name === 'w:t') {
            inText = false;
        } else if (name === 'w:p') {
            if (tcDepth > 0) {
                if (cellBuf && cellBuf.charAt(cellBuf.length - 1) !== '\n') cellBuf += '\n';
            } else {
                emitPara();
            }
        } else if (name === 'w:tc') {
            if (tblDepth === 1 && trDepth === 1 && tcDepth === 1) closeCell();
            tcDepth = Math.max(0, tcDepth - 1);
        } else if (name === 'w:tr') {
            if (tblDepth === 1 && trDepth === 1) closeRow();
            trDepth = Math.max(0, trDepth - 1);
        } else if (name === 'w:tbl') {
            tblDepth = Math.max(0, tblDepth - 1);
            if (tblDepth === 0 && table) {
                if (table.length > 0) {
                    if (blocks.length >= MAX_DOC_BLOCKS) truncated = true;
                    else blocks.push({ t: 'table', rows: table });
                }
                table = null;
            }
        }
    }
    if (blocks.length >= MAX_DOC_BLOCKS) truncated = true;
    return { kind: 'word', blocks, truncated };
}

/* ---------- XLSX ---------- */

function extractXmlTexts(xml) {
    let out = '';
    const re = /<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g;
    let m;
    while ((m = re.exec(xml))) {
        if (m[1] !== undefined) out += decodeXmlText(m[1]);
    }
    return out;
}

function parseSharedStrings(xml) {
    const list = [];
    if (!xml) return list;
    const re = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
    let m;
    while ((m = re.exec(xml))) {
        if (list.length >= MAX_SHARED_STRINGS) break;
        list.push(m[1] !== undefined ? extractXmlTexts(m[1]) : '');
    }
    return list;
}

function columnIndexFromRef(ref) {
    const m = /^([A-Za-z]+)/.exec(String(ref || ''));
    if (!m) return -1;
    let n = 0;
    const letters = m[1].toUpperCase();
    for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
}

function parseSheetXml(xml, shared) {
    const rows = [];
    let truncated = false;
    let chars = 0;
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
        if (rows.length >= MAX_SHEET_ROWS) { truncated = true; break; }
        const rowXml = rm[1];
        const cells = [];
        let maxCol = 0;
        let hasValue = false;
        const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
        let cm;
        while ((cm = cellRe.exec(rowXml))) {
            const attrs = cm[1] || '';
            const body = cm[2] || '';
            const ref = attrOf(attrs, 'r');
            let col = ref ? columnIndexFromRef(ref) : cells.length;
            if (col < 0) col = cells.length;
            const type = attrOf(attrs, 't');
            const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
            const rawV = vMatch ? decodeXmlText(vMatch[1].trim()) : '';
            let val = '';
            if (type === 's') val = shared[Number(rawV)] || '';
            else if (type === 'inlineStr') val = extractXmlTexts(body);
            else if (type === 'b') val = rawV === '1' ? 'TRUE' : (rawV === '0' ? 'FALSE' : rawV);
            else if (type === 'str' || type === 'e') val = rawV;
            else val = rawV;
            if (!val) continue;
            if (col >= MAX_SHEET_COLS) { truncated = true; continue; }
            cells[col] = val;
            if (col + 1 > maxCol) maxCol = col + 1;
            hasValue = true;
            chars += val.length;
        }
        if (!hasValue) continue;
        const line = [];
        for (let i = 0; i < maxCol; i++) line.push(cells[i] || '');
        rows.push(line);
        if (chars > MAX_OUTPUT_CHARS / 2) { truncated = true; break; }
    }
    return { rows, truncated };
}

function resolveXlTarget(target) {
    let t = String(target || '').replace(/\\/g, '/');
    if (!t) return '';
    if (t.charAt(0) === '/') return t.slice(1);
    if (t.indexOf('xl/') === 0) return t;
    const parts = ('xl/' + t).split('/');
    const out = [];
    for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (!seg || seg === '.') continue;
        if (seg === '..') out.pop(); else out.push(seg);
    }
    return out.join('/');
}

function parseXlsxXml(buffer, entries) {
    const workbook = entryText(buffer, entries, 'xl/workbook.xml');
    const relsXml = entryText(buffer, entries, 'xl/_rels/workbook.xml.rels');
    const shared = parseSharedStrings(entryText(buffer, entries, 'xl/sharedStrings.xml'));
    const relMap = new Map();
    const relRe = /<Relationship\b[^>]*>/g;
    let rm;
    while ((rm = relRe.exec(relsXml))) {
        const id = attrOf(rm[0], 'Id');
        const target = attrOf(rm[0], 'Target');
        if (id && target) relMap.set(id, resolveXlTarget(target));
    }
    const sheetDefs = [];
    const sheetRe = /<sheet\b[^>]*>/g;
    let sm;
    while ((sm = sheetRe.exec(workbook))) {
        const name = attrOf(sm[0], 'name') || ('Sheet' + (sheetDefs.length + 1));
        const rid = attrOf(sm[0], 'r:id');
        const target = relMap.get(rid) || '';
        sheetDefs.push({ name, target });
    }
    if (sheetDefs.length === 0) {
        let idx = 1;
        while (entries.has('xl/worksheets/sheet' + idx + '.xml') && sheetDefs.length < MAX_SHEETS) {
            sheetDefs.push({ name: 'Sheet' + idx, target: 'xl/worksheets/sheet' + idx + '.xml' });
            idx += 1;
        }
    }
    const sheets = [];
    let truncated = sheetDefs.length > MAX_SHEETS;
    for (let i = 0; i < sheetDefs.length && i < MAX_SHEETS; i++) {
        const def = sheetDefs[i];
        const candidates = [];
        if (def.target) candidates.push(def.target);
        candidates.push('xl/worksheets/sheet' + (i + 1) + '.xml');
        let xml = '';
        for (let c = 0; c < candidates.length; c++) {
            const t = entryText(buffer, entries, candidates[c]);
            if (t) { xml = t; break; }
        }
        const parsed = parseSheetXml(xml, shared);
        if (parsed.truncated) truncated = true;
        sheets.push({ name: def.name, rows: parsed.rows });
    }
    return { kind: 'sheet', sheets, truncated };
}

/* ---------- PPTX ---------- */

function parseSlideXml(xml) {
    const lines = [];
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm;
    while ((pm = pRe.exec(xml))) {
        const block = pm[1];
        let line = '';
        const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<\/a:br>/g;
        let tm;
        while ((tm = tRe.exec(block))) {
            if (tm[0].indexOf('<a:br') === 0) { line += '\n'; continue; }
            if (tm[1] !== undefined) line += decodeXmlText(tm[1]);
        }
        const text = line.replace(/\s+$/, '');
        if (text.trim()) lines.push(text);
    }
    return lines;
}

function parsePptxXml(buffer, entries) {
    const slides = [];
    let truncated = false;
    const list = [];
    for (const name of entries.keys()) {
        const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
        if (m) list.push({ name, num: parseInt(m[1], 10) });
    }
    list.sort(function (a, b) { return a.num - b.num; });
    if (list.length > MAX_SLIDES) truncated = true;
    let chars = 0;
    for (let i = 0; i < list.length && i < MAX_SLIDES; i++) {
        const xml = entryText(buffer, entries, list[i].name);
        const lines = parseSlideXml(xml);
        chars += lines.join('').length;
        slides.push({ index: list[i].num, lines });
        if (chars > MAX_OUTPUT_CHARS) { truncated = true; break; }
    }
    return { kind: 'slides', slides, truncated };
}

/* ---------- entry ---------- */

function parseOfficeBuffer(buffer, fileName) {
    const ext = extOf(fileName);
    const kind = OOXML_KINDS[ext];
    if (!kind) throw officeError('unsupported_office', 'Unsupported office format');
    const entries = readZipEntries(buffer);
    if (kind === 'word') {
        const xml = entryText(buffer, entries, 'word/document.xml');
        if (!xml) throw officeError('invalid_office', 'word/document.xml missing');
        return parseDocxXml(xml);
    }
    if (kind === 'sheet') {
        if (!entries.has('xl/workbook.xml') && !entries.has('xl/worksheets/sheet1.xml')) {
            throw officeError('invalid_office', 'xl workbook missing');
        }
        return parseXlsxXml(buffer, entries);
    }
    const hasSlide = Array.from(entries.keys()).some(function (n) { return /^ppt\/slides\/slide\d+\.xml$/.test(n); });
    if (!hasSlide) throw officeError('invalid_office', 'pptx slides missing');
    return parsePptxXml(buffer, entries);
}

/* ---------- download buffer (bounded) ---------- */

async function downloadOfficeBuffer(username, fileId, maxBytes) {
    const limit = Number(maxBytes) > 0 ? Number(maxBytes) : MAX_OFFICE_FILE_BYTES;
    const resp = await driveFs.downloadAsStream(username, fileId, null);
    return await new Promise(function (resolve, reject) {
        const chunks = [];
        let total = 0;
        let settled = false;
        const fail = function (err) {
            if (settled) return;
            settled = true;
            try { resp.destroy(); } catch (e) { /* ignore */ }
            reject(err);
        };
        resp.on('data', function (chunk) {
            if (settled) return;
            total += chunk.length;
            if (total > limit) {
                fail(officeError('office_too_large', 'Office file too large for inline preview'));
                return;
            }
            chunks.push(chunk);
        });
        resp.on('end', function () {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks, total));
        });
        resp.on('error', fail);
    });
}

function createOfficePreviewService(deps) {
    const downloadBuffer = (deps && deps.downloadBuffer) || downloadOfficeBuffer;
    async function preview(username, fileId, fileName) {
        const ext = extOf(fileName);
        if (!OOXML_KINDS[ext]) throw officeError('unsupported_office', 'Unsupported office format');
        const buffer = await downloadBuffer(username, fileId, MAX_OFFICE_FILE_BYTES);
        const parsed = parseOfficeBuffer(buffer, fileName);
        return Object.assign({ ok: true, fileName: String(fileName || '') }, parsed);
    }
    return { preview };
}

const defaultService = createOfficePreviewService();

module.exports = {
    MAX_OFFICE_FILE_BYTES,
    OOXML_KINDS,
    officeError,
    extOf,
    decodeXmlText,
    readZipEntries,
    readZipEntry,
    parseOfficeBuffer,
    createOfficePreviewService,
    previewOffice: defaultService.preview
};
