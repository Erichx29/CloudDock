/**
 * 4.1.0 起管理页由服务端按语言/主题渲染并使用 CSS 变量，默认关闭旧版 DOM 注入。
 * 保留一个版本开关：设为 true 可回滚到 4.0.1 的深色覆盖与翻译注入方案。
 */
export const USE_LEGACY_WEB_INJECTION: boolean = false;

/** 注入管理页（gui.js 生成的亮色 HTML）的深色覆盖样式，按应用主题动态挂载/移除 */
export const DARK_WEB_CSS: string = [
  'html,body{background:#101114 !important;color:#E6E8EB !important}',
  'h1,h2,h3,h4,label,td,th,p,span,strong,div{color:#E6E8EB !important}',
  '.info-card,.add-card,table,body>div{background:#1B1C1E !important;color:#E6E8EB !important;box-shadow:none !important}',
  'th{background:#25272A !important}',
  'th,td{border-bottom-color:#33363A !important}',
  'input{background:#25272A !important;color:#E6E8EB !important;border-color:#3A3D42 !important}',
  '.help-text{color:#A9B0BA !important}',
  '.err{color:#FF6B6B !important}',
  '.status.error,.status-stopped{background:#4A1F22 !important;color:#FFB4B4 !important}',
  '.status.success,.status-running{background:#1E3D28 !important;color:#9BE6B0 !important}',
  'a{color:#7AA9FF !important}'
].join('\n');

/** 管理页（gui.js 硬编码中文 HTML）英文化字典：中文整句 → 英文 */
const WEB_I18N_DICT: string = '{"管理后台登录":"Admin Login","密码":"Password","登录":"Log in","密码错误":"Incorrect password","云坞Pro 管理":"CloudDock Pro Admin","云坞Pro":"CloudDock Pro","WebDAV服务状态：":"WebDAV service status:","加载中...":"Loading...","启动服务":"Start service","停止服务":"Stop service","退出登录":"Log out","用户列表":"Users","用户名":"Username","华为账号":"Huawei account","存储用量":"Storage usage","操作":"Actions","添加用户":"Add user","WebDAV 用户名":"WebDAV username","WebDAV 密码":"WebDAV password","华为授权码 (code)":"Huawei authorization code","点击下方按钮获取授权码，授权成功后复制地址栏中的 code= 后面的参数":"Click the button below to get an authorization code, then copy the value after code= in the address bar","获取授权码":"Get code","配置文件（users.json）":"Configuration (users.json)","导出内容包含华为账号 token，请妥善保管；导入会写入本机配置并立即激活账号服务。":"Exported data contains Huawei account tokens. Keep it safe. Importing writes local config and activates the accounts immediately.","导出配置":"Export config","复制配置":"Copy config","导入并生效":"Import and apply","本地配置文件":"Local config file","选择本地 users.json 文件":"Choose local users.json","暂无用户":"No users","未知":"Unknown","删除":"Delete","刷新Token":"Refresh token","运行中":"Running","已停止":"Stopped","请完整填写用户名、密码和授权码":"Please fill in username, password and authorization code","用户添加成功！":"User added!","请求失败":"Request failed","WebDAV服务启动成功":"WebDAV service started","WebDAV服务已停止":"WebDAV service stopped","配置已复制到剪贴板":"Config copied to clipboard","没有可复制的内容，请先点击「导出配置」":"Nothing to copy. Click Export config first.","复制失败，请手动长按文本复制":"Copy failed. Select the text and copy manually.","请先粘贴或选择 users.json 内容":"Paste or choose users.json content first","已读取配置；当前环境无法直接保存文件，请点击「复制配置」保存":"Config loaded. Saving is unavailable here. Click Copy config to save it.","当前环境无法打开本地文件选择，请手动粘贴配置内容":"File picker unavailable. Paste the config manually.","配置必须是 JSON 数组":"Config must be a JSON array","配置项格式错误":"Invalid config entry","配置项缺少 username":"Config entry missing username","缺少 password":"Missing password","缺少有效 token":"Missing valid token","应用上下文未就绪":"App context not ready","已取消保存":"Save canceled","已取消选择":"Selection canceled"}';

/** 管理页英文替换规则（动态拼接文案），[正则源, 替换串] */
const WEB_I18N_RULES: string = '[["^已删除用户 (.+)（文件仍在华为云盘）$","Deleted user $1 (file remains on Huawei Cloud Drive)"],["^用户 (.+) Token 刷新成功$","Token refreshed for user $1"],["^已读取当前配置（([0-9]+) 字符），正在打开保存对话框…$","Loaded current config ($1 chars), opening save dialog..."],["^已读取本地文件内容（([0-9]+) 字符），可点击「导入并生效」$","Loaded local file ($1 chars). Click Import and apply to continue."],["^导入成功，共 ([0-9]+) 个账号，服务已生效（服务启动警告: (.+)）$","Import successful: $1 account(s), service active (service start warning: $2)"],["^导入成功，共 ([0-9]+) 个账号，服务已生效$","Import successful: $1 account(s), service active"],["^启动失败: (.*)$","Start failed: $1"],["^停止失败: (.*)$","Stop failed: $1"],["^删除失败: (.*)$","Delete failed: $1"],["^刷新失败: (.*)$","Refresh failed: $1"],["^导入失败: (.*)$","Import failed: $1"],["^保存失败: (.*)$","Save failed: $1"],["^选择文件失败: (.*)$","File selection failed: $1"],["^读取配置失败: (.*)$","Read config failed: $1"],["^配置文件已保存到本地: (.*)$","Config saved to: $1"],["^网络错误: (.*)$","Network error: $1"],["^失败: (.*)$","Failed: $1"],["^用户名重复: (.*)$","Duplicate username: $1"]]';

/** 管理页英文子串替换（拼接在任意文本里的中文后缀/说明） */
const WEB_I18N_SUBS: string = '[["（可改用文本框粘贴配置内容）"," (you can paste the config in the text box instead)"]]';

/** 注入管理页的翻译脚本模板（幂等：可重复注入以切换语言；原始中文保存在节点 __xyOrig 中便于回切） */
const WEB_I18N_TEMPLATE: string = `(function(){
var LANG=__LANG__;
var DICT=__DICT__;
var RULES=__RULES__;
var SUBS=__SUBS__;
var W=window.__xyI18n||(window.__xyI18n={obs:null});
function applyRules(t){for(var i=0;i<RULES.length;i++){var re=new RegExp(RULES[i][0]);if(re.test(t)){return t.replace(re,RULES[i][1]);}}return null;}
function tr(s){
  if(s===null||s===undefined){return s;}
  if(LANG!=='en'){return s;}
  var raw=String(s);var t=raw.trim();
  if(t===''){return s;}
  var out=null;
  if(Object.prototype.hasOwnProperty.call(DICT,t)){out=DICT[t];}
  if(out===null||out===undefined){out=applyRules(t);}
  if(out===null||out===undefined){
    var m=t;
    for(var k=0;k<SUBS.length;k++){m=m.split(SUBS[k][0]).join(SUBS[k][1]);}
    if(m===t){return s;}
    out=m;
  }
  return raw.replace(t,out);
}
window.__xyTr=tr;
var ATTRS=['placeholder','title','aria-label','alt'];
function walk(node){
  if(!node){return;}
  if(node.nodeType===3){
    if(node.__xyOrig===undefined){node.__xyOrig=node.nodeValue;}
    var o=tr(node.__xyOrig);
    if(o!==null&&node.nodeValue!==o){node.nodeValue=o;}
    return;
  }
  if(node.nodeType!==1){return;}
  if(node.tagName==='SCRIPT'||node.tagName==='STYLE'){return;}
  for(var a=0;a<ATTRS.length;a++){
    var name=ATTRS[a];
    if(node.hasAttribute&&node.hasAttribute(name)){
      var key='__xy_'+name;
      if(node[key]===undefined){node[key]=node.getAttribute(name);}
      var v=tr(node[key]);
      if(v!==null&&node.getAttribute(name)!==v){node.setAttribute(name,v);}
    }
  }
  for(var c=node.firstChild;c;c=c.nextSibling){walk(c);}
}
try{
  if(!window.__xyAlertWrapped){
    var _al=window.alert;
    window.alert=function(m){_al.call(window,window.__xyTr(String(m)));};
    window.__xyAlertWrapped=true;
  }
}catch(e){}
try{walk(document.documentElement);}catch(e){}
if(window.MutationObserver){
  if(W.obs){try{W.obs.disconnect();}catch(e){}}
  W.obs=new MutationObserver(function(muts){
    for(var i=0;i<muts.length;i++){
      var m=muts[i];
      if(m.type==='childList'){
        for(var j=0;j<m.addedNodes.length;j++){walk(m.addedNodes[j]);}
      }else if(m.type==='characterData'){
        var n=m.target;
        if(n&&n.nodeType===3){
          var exp=tr(n.__xyOrig);
          if(n.nodeValue!==exp){
            n.__xyOrig=n.nodeValue;
            var o=tr(n.nodeValue);
            if(o!==null&&n.nodeValue!==o){n.nodeValue=o;}
          }
        }
      }
    }
  });
  W.obs.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
}
})();`;

/** 按目标语言构造管理页翻译注入脚本 */
export function buildWebI18nJs(lang: string): string {
  return WEB_I18N_TEMPLATE
    .replace('__LANG__', "'" + lang + "'")
    .replace('__DICT__', WEB_I18N_DICT)
    .replace('__RULES__', WEB_I18N_RULES)
    .replace('__SUBS__', WEB_I18N_SUBS);
}
