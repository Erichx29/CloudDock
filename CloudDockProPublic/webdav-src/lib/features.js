/* Feature capabilities for 4.2.x.
 * As of 4.2.3 all features are always enabled and the UI switch module is removed.
 * The persisted features.json file is intentionally ignored so older overrides
 * cannot disable recycle bin, favorites, read-only accounts or storage analysis.
 */
const FS = require('fs');
const PATH = require('path');

const FEATURES_FILE = PATH.join(__dirname, '..', 'features.json');
const DEFAULTS = {
    recycleBin: true,
    favorite: true,
    readonlyAccounts: true,
    storageAnalysis: true
};

let activeFile = FEATURES_FILE;
let active = Object.assign({}, DEFAULTS);

function initFeatures(filePath) {
    activeFile = filePath || FEATURES_FILE;
    active = Object.assign({}, DEFAULTS);
    return Object.assign({}, active);
}

function getFeatures() {
    return Object.assign({}, DEFAULTS);
}

function isEnabled(name) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, name)) return false;
    return true;
}

function saveFeatures() {
    const dir = PATH.dirname(activeFile);
    if (!FS.existsSync(dir)) FS.mkdirSync(dir, { recursive: true });
    const tmp = activeFile + '.tmp';
    FS.writeFileSync(tmp, JSON.stringify(DEFAULTS, null, 2), 'utf8');
    FS.renameSync(tmp, activeFile);
}

function setFeature(name, enabled) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, name)) {
        throw new Error('未知功能开关: ' + name);
    }
    active = Object.assign({}, DEFAULTS);
    saveFeatures();
    return getFeatures();
}

function updateFeatures(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('功能开关参数无效');
    }
    const keys = Object.keys(patch);
    for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) {
            throw new Error('未知功能开关: ' + key);
        }
    }
    active = Object.assign({}, DEFAULTS);
    saveFeatures();
    return getFeatures();
}

function featureDefaults() {
    return Object.assign({}, DEFAULTS);
}

module.exports = {
    FEATURES_FILE,
    initFeatures,
    getFeatures,
    isEnabled,
    setFeature,
    updateFeatures,
    featureDefaults
};
