const test = require('node:test');
const assert = require('node:assert/strict');
const FS = require('node:fs');
const PATH = require('node:path');

const ROOT = PATH.join(__dirname, '..', '..', 'webdav-src');
const appJs = FS.readFileSync(PATH.join(ROOT, 'webui', 'js', 'app.js'), 'utf8');
const template = FS.readFileSync(PATH.join(ROOT, 'views', 'index.html'), 'utf8');
const css = FS.readFileSync(PATH.join(ROOT, 'webui', 'css', 'app.css'), 'utf8');

function functionSlice(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing function ' + name);
  const nextFn = source.slice(start + 10).search(/\n  (?:async )?function /);
  return source.slice(start, nextFn > 0 ? start + 10 + nextFn : start + 8000);
}

test('row download icon comes before heart icon in favorites and folder tree', () => {
  const fav = functionSlice(appJs, 'renderFavorites');
  const pushDownload = fav.indexOf('rowActions.push(createDownloadButton');
  const pushFav = fav.indexOf('rowActions.push(favBtn, favRecycle)');
  assert.ok(pushDownload >= 0 && pushFav >= 0, 'favorites rowActions pushes missing');
  assert.ok(pushDownload < pushFav, 'favorites must push download before favorite/recycle');

  const search = functionSlice(appJs, 'renderSearchResults');
  const searchDownload = search.indexOf('actions.appendChild(createDownloadButton');
  const searchFav = search.indexOf('actions.appendChild(createFavoriteButton');
  const searchRecycle = search.indexOf('actions.appendChild(createRecycleButton');
  assert.ok(searchDownload >= 0 && searchFav >= 0 && searchRecycle >= 0, 'search actions missing');
  assert.ok(searchDownload < searchFav && searchFav < searchRecycle, 'search order must be download, favorite, recycle');

  const tree = functionSlice(appJs, 'renderAnalysisTree');
  const treeDownload = tree.indexOf('actions.appendChild(createDownloadButton');
  const treeFav = tree.indexOf('actions.appendChild(createFavoriteButton');
  const treeRecycle = tree.indexOf('actions.appendChild(createRecycleButton');
  assert.ok(treeDownload >= 0 && treeFav >= 0 && treeRecycle >= 0, 'tree actions missing');
  assert.ok(treeDownload < treeFav && treeFav < treeRecycle, 'tree order must be download, favorite, recycle');
});

test('batch download buttons include a sized 16px svg icon before the label', () => {
  for (const id of ['batchDownloadBtn', 'foldersBatchDownloadBtn']) {
    const idx = template.indexOf('id="' + id + '"');
    assert.ok(idx >= 0, 'missing ' + id);
    const block = template.slice(idx, template.indexOf('</button>', idx));
    const svgIdx = block.indexOf('<svg');
    const labelIdx = block.indexOf('{{drive_batch_download}}');
    assert.ok(svgIdx >= 0 && labelIdx >= 0, id + ' must have svg and label');
    assert.ok(svgIdx < labelIdx, id + ' svg must precede label');
    assert.ok(/width="16"\s+height="16"/.test(block.slice(svgIdx, block.indexOf('>', svgIdx) + 1)), id + ' svg must be 16x16');
  }
  assert.ok(css.includes('.btn-with-icon .download-icon'), 'batch icon CSS sizing missing');
  assert.ok(/\.result-list \.result-item \.download-toggle-btn[\s\S]{0,80}min-width:\s*30px/.test(css) || css.includes('.download-toggle-btn { min-width'), 'row download button sizing rule missing');
});
