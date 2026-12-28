/* 测试用假 HUKS 文件桥（worker 线程）：在独立线程响应 .kbc 请求，避免与主线程同步轮询互斥。
 * 加解密用可逆的 base64 变换模拟：box = 'CDHTEST1:' + base64(name + '\n' + plaintext)。
 * 当密文以 'BROKEN' 开头时返回 decrypt_failed，用于模拟无法解密。 */
const { workerData } = require('worker_threads');
const FS = require('fs');
const PATH = require('path');

const dir = workerData.dir;
FS.mkdirSync(dir, { recursive: true });

function box(name, text) {
  return 'CDHTEST1:' + Buffer.from(name + '\n' + text, 'utf8').toString('base64');
}
function unbox(name, data) {
  if (!String(data).startsWith('CDHTEST1:')) throw new Error('decrypt_failed');
  const raw = Buffer.from(String(data).slice(9), 'base64').toString('utf8');
  const idx = raw.indexOf('\n');
  if (idx < 0 || raw.slice(0, idx) !== name) throw new Error('decrypt_failed');
  return raw.slice(idx + 1);
}
setInterval(() => {
  let names = [];
  try { names = FS.readdirSync(dir); } catch (e) { return; }
  for (const n of names) {
    if (!n.startsWith('req-') || !n.endsWith('.json')) continue;
    const reqPath = PATH.join(dir, n);
    const resPath = PATH.join(dir, n.replace(/^req-/, 'res-'));
    let req = null;
    try { req = JSON.parse(FS.readFileSync(reqPath, 'utf8')); } catch (e) { continue; }
    let res;
    try {
      if (req.op === 'seal') {
        res = { id: req.id, ok: true, data: box(req.name, Buffer.from(req.data, 'base64').toString('utf8')) };
      } else if (req.op === 'unseal') {
        if (String(req.data || '').startsWith('BROKEN')) throw new Error('decrypt_failed');
        res = { id: req.id, ok: true, data: Buffer.from(unbox(req.name, req.data), 'utf8').toString('base64') };
      } else {
        res = { id: req.id, ok: false, error: 'bad_op' };
      }
    } catch (e) {
      res = { id: req.id, ok: false, error: e.message || 'keychain_error' };
    }
    const tmp = resPath + '.tmp';
    FS.writeFileSync(tmp, JSON.stringify(res), { mode: 0o600 });
    FS.renameSync(tmp, resPath);
    try { FS.unlinkSync(reqPath); } catch (e) { /* ignore */ }
  }
}, 5);
