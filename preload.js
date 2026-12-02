'use strict';

const { ipcRenderer, contextBridge } = require('electron');

// ---- 取点器窗口 -> 主界面 的 IPC 桥接（保留）----
ipcRenderer.on('tapkey:pick', (event, data) => {
  window.dispatchEvent(new CustomEvent('tapkey-pick', { detail: data }));
});

ipcRenderer.on('tapkey:pick-cancel', (event, data) => {
  window.dispatchEvent(new CustomEvent('tapkey-pick-cancel', { detail: data }));
});

/* --------------------------------------------------------------------------
 * 可选的原生精确点击（默认开启）
 * 用系统自带 PowerShell 运行同目录的 native-click.ps1：DPI 感知下 SetCursorPos
 * 移动 + user32 mouse_event 点击。脚本为纯文本，可被审核方直接阅读审计。
 *
 * 常驻模式：启动一次 PowerShell（约 3.5s 冷启动只付一次），之后命令走 stdin，
 * 亚秒级完成点击；失败时回退到一次性 spawn，再回退到 uTools 内置点击。
 * ------------------------------------------------------------------------ */

const IS_WINDOWS = process.platform === 'win32';

let path = null;
let fs = null;
let os = null;
let spawn = null;
try { path = require('path'); } catch (err) { path = null; }
try { fs = require('fs'); } catch (err) { fs = null; }
try { os = require('os'); } catch (err) { os = null; }
try { spawn = require('child_process').spawn; } catch (err) { spawn = null; }

const SCRIPT_PATH = path ? path.join(__dirname, 'native-click.ps1') : '';
const SERVER_START_TIMEOUT_MS = 8000; // 首次 PowerShell + Add-Type 约 3.5s
const COMMAND_TIMEOUT_MS = 2000; // 常驻单条命令等待
const ONSHOT_TIMEOUT_MS = 6000; // 一次性 spawn 兜底

function resolvePowerShellPath() {
  const root = (typeof process !== 'undefined' && process.env && process.env.SystemRoot) || 'C:\\Windows';
  if (path && fs) {
    try {
      const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (fs.existsSync(full)) return full;
    } catch (err) { /* fall back to PATH */ }
  }
  return 'powershell.exe';
}

const POWERSHELL_PATH = IS_WINDOWS ? resolvePowerShellPath() : '';

/* ---------------- 诊断日志 ---------------- */

const LOG_DIR = os ? path.join(os.homedir(), 'TapKey-log') : '';
const LOG_FILE = LOG_DIR ? path.join(LOG_DIR, 'tapkey.log') : '';
const LOG_MAX_BYTES = 1000000;

function appendLog(entry) {
  if (!LOG_FILE || !fs || !path) return;
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, ...entry });
    let size = 0;
    try { size = fs.statSync(LOG_FILE).size; } catch (err) { size = 0; }
    if (size + line.length > LOG_MAX_BYTES) {
      try { fs.writeFileSync(LOG_FILE, ''); } catch (err) { /* ignore */ }
    }
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch (err) { /* 日志本身失败不影响功能 */ }
}

function logPath() { return LOG_FILE; }
function logDir() { return LOG_DIR; }

function clearLog() {
  if (!LOG_FILE || !fs) return;
  try { if (fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, ''); } catch (err) { /* ignore */ }
}

function scriptExists() {
  return !!(SCRIPT_PATH && fs && fs.existsSync(SCRIPT_PATH));
}

function powershellExists() {
  if (!POWERSHELL_PATH || !fs) return false;
  if (POWERSHELL_PATH === 'powershell.exe') return true; // 依赖 PATH，无法简单校验
  try { return fs.existsSync(POWERSHELL_PATH); } catch (err) { return false; }
}

// 记录一次进程启动时的关键状态
appendLog({
  type: 'boot',
  platform: process.platform,
  isWindows: IS_WINDOWS,
  spawnAvailable: !!spawn,
  fsAvailable: !!fs,
  scriptPath: SCRIPT_PATH,
  scriptExists: scriptExists(),
  powershellPath: POWERSHELL_PATH,
  powershellExists: powershellExists()
});

/* ---------------- 常驻原生点击服务 ---------------- */

let serverProc = null;
let serverReady = false;
let serverStarting = null;
let serverPending = null;
let queue = Promise.resolve();

function startServer() {
  if (serverProc && serverReady) return Promise.resolve(true);
  if (serverStarting) return serverStarting;
  if (!IS_WINDOWS || !spawn || !SCRIPT_PATH || !scriptExists()) {
    appendLog({ type: 'server:unavailable', reason: !IS_WINDOWS ? 'not-windows' : (!spawn ? 'spawn-unavailable' : 'script-missing'), scriptPath: SCRIPT_PATH });
    return Promise.resolve(false);
  }

  serverStarting = new Promise((resolve) => {
    let settled = false;
    let buf = '';

    let proc;
    try {
      proc = spawn(POWERSHELL_PATH, [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', SCRIPT_PATH,
        '-Mode', 'serve'
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      appendLog({ type: 'server:spawn-error', err: String((err && err.message) || err) });
      serverStarting = null;
      resolve(false);
      return;
    }

    serverProc = proc;
    serverReady = false;
    appendLog({ type: 'server:start', pid: proc.pid || 0, powershellPath: POWERSHELL_PATH, scriptPath: SCRIPT_PATH });

    const timer = setTimeout(() => {
      // 启动超时：不杀进程（可能仍在 JIT），本次等待判失败；就绪后仍可用
      if (settled) return;
      settled = true;
      appendLog({ type: 'server:start-timeout', pid: proc.pid || 0 });
      serverStarting = null;
      resolve(false);
    }, SERVER_START_TIMEOUT_MS);

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += String(chunk == null ? '' : chunk);
      let index;
      while ((index = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, index).trim();
        buf = buf.slice(index + 1);
        if (!line) continue;
        if (line === 'ready') {
          serverReady = true;
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            appendLog({ type: 'server:ready', pid: proc.pid || 0 });
            serverStarting = null;
            resolve(true);
          }
        } else if (line === 'ok') {
          if (serverPending) { const p = serverPending; serverPending = null; p(true); }
        } else if (line === 'err') {
          if (serverPending) { const p = serverPending; serverPending = null; p(false); }
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk == null ? '' : chunk).trim();
      if (text) appendLog({ type: 'server:stderr', text: text.slice(-300) });
    });

    proc.on('close', (code) => {
      if (serverProc === proc) { serverProc = null; serverReady = false; }
      if (serverPending) { const p = serverPending; serverPending = null; p(false); }
      appendLog({ type: 'server:closed', code: code });
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        serverStarting = null;
        resolve(false);
      }
    });

    proc.on('error', (err) => {
      if (serverProc === proc) { serverProc = null; serverReady = false; }
      appendLog({ type: 'server:spawn-error', err: String((err && err.message) || err) });
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        serverStarting = null;
        resolve(false);
      }
    });
  });
  return serverStarting;
}

function stopServer() {
  const proc = serverProc;
  serverProc = null;
  serverReady = false;
  serverStarting = null;
  if (serverPending) { const p = serverPending; serverPending = null; p(false); }
  if (!proc) return;
  appendLog({ type: 'server:stop' });
  try { if (proc.stdin && proc.stdin.writable) proc.stdin.write('quit\n'); } catch (err) { /* ignore */ }
  setTimeout(() => { try { proc.kill(); } catch (err) { /* ignore */ } }, 300);
}

function sendCommand(action, x, y) {
  const proc = serverProc;
  if (!proc || !serverReady) return Promise.resolve(false);

  return new Promise((resolve) => {
    let done = false;
    const pending = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (serverPending === pending) serverPending = null;
      resolve(!!ok);
    };
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      if (serverPending === pending) serverPending = null;
      appendLog({ type: 'server:cmd-timeout', action: action, x: x, y: y });
      stopServer(); // 命令卡住 → 停掉，下次点击会重启
      resolve(false);
    }, COMMAND_TIMEOUT_MS);
    serverPending = pending;

    const args = [action];
    if (isFinite(x) && isFinite(y)) args.push(String(Math.round(x)), String(Math.round(y)));
    try {
      proc.stdin.write(args.join(' ') + '\n');
    } catch (err) {
      pending(false);
    }
  });
}

// 一次性 spawn 兜底（无常驻服务可用时）
function runOneshot(action, x, y) {
  if (!IS_WINDOWS || !spawn || !SCRIPT_PATH || !scriptExists()) {
    appendLog({ type: 'native:unavailable', action: action, reason: !IS_WINDOWS ? 'not-windows' : (!spawn ? 'spawn-unavailable' : 'script-missing') });
    return Promise.resolve(false);
  }
  const args = [action];
  if (isFinite(x) && isFinite(y)) args.push(String(Math.round(x)), String(Math.round(y)));

  const t0 = Date.now();
  appendLog({ type: 'native:start', label: 'onshot', args: args });
  return new Promise((resolve) => {
    let settled = false;
    let stderr = '';
    let spawnError = null;
    let proc;
    try {
      proc = spawn(POWERSHELL_PATH, [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', SCRIPT_PATH
      ].concat(args), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      spawnError = (err && err.message) ? err.message : String(err);
      appendLog({ type: 'native:end', label: 'onshot', ok: false, reason: 'spawn-error', spawnError: spawnError });
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill(); } catch (err) { /* ignore */ }
      appendLog({ type: 'native:end', label: 'onshot', ok: false, reason: 'timeout', durationMs: Date.now() - t0 });
      resolve(false);
    }, ONSHOT_TIMEOUT_MS);
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => { stderr += String(chunk == null ? '' : chunk); });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      appendLog({ type: 'native:end', label: 'onshot', ok: code === 0, exitCode: code, stderr: stderr.slice(-300), durationMs: Date.now() - t0 });
      resolve(code === 0);
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      appendLog({ type: 'native:end', label: 'onshot', ok: false, reason: 'error', err: String((err && err.message) || err) });
      resolve(false);
    });
  });
}

function isValidAction(action) {
  return action === 'left' || action === 'right' || action === 'double';
}

// 移动光标到 (x, y)（物理像素，由原生脚本 SetCursorPos 完成）并点击。
// 优先走常驻服务（亚秒级），失败重启一次，再回退到一次性 spawn。
function clickAtPoint(action, x, y) {
  if (!isValidAction(action)) return Promise.resolve(false);
  const run = queue.then(async () => {
    const ready = await startServer();
    if (ready && serverReady && serverProc) {
      const ok = await sendCommand(action, x, y);
      if (ok) return true;
      stopServer();
      const ready2 = await startServer();
      if (ready2 && serverReady && serverProc) return sendCommand(action, x, y);
    }
    return runOneshot(action, x, y);
  });
  queue = run.then(() => {}, () => {});
  return run;
}

// 仅在“当前光标位置”点击（不做移动），走一次性 spawn。
function clickAtCursor(action) {
  if (!isValidAction(action)) return Promise.resolve(false);
  return runOneshot(action, null, null);
}

// 前端按开关决定：开启则预热常驻服务，关闭则停止并回收
function setNativeClickEnabled(on) {
  if (on) { startServer(); } else { stopServer(); }
  return logPath();
}

// 独立命名空间暴露，避免覆盖其它桥接（取点窗口使用 tapkeyPicker）
const tapkeyApi = {
  clickAtPoint: clickAtPoint,
  clickAtCursor: clickAtCursor,
  setNativeClickEnabled: setNativeClickEnabled,
  log: appendLog,
  logPath: logPath,
  logDir: logDir,
  clearLog: clearLog
};

try {
  if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
    contextBridge.exposeInMainWorld('tapkey', tapkeyApi);
  }
} catch (err) { /* ignore */ }
try {
  if (typeof window !== 'undefined' && !window.tapkey) window.tapkey = tapkeyApi;
} catch (err) { /* 上下文隔离关闭时直接挂在共享 window 上 */ }

// 卸载/退出时回收常驻进程
try {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', () => { stopServer(); });
  }
} catch (err) { /* ignore */ }
try {
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.on('exit', () => { stopServer(); });
  }
} catch (err) { /* ignore */ }
