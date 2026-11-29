'use strict';

const { ipcRenderer } = require('electron');

// 部分受限环境可能禁用 Node 内置模块，这里做容错，避免影响取点 IPC 桥接。
let path = null;
let fs = null;
let spawn = null;
try { path = require('path'); } catch (err) { path = null; }
try { fs = require('fs'); } catch (err) { fs = null; }
try { spawn = require('child_process').spawn; } catch (err) { spawn = null; }

// 取点器窗口 -> 主界面：取点成功结果
ipcRenderer.on('tapkey:pick', (event, data) => {
  window.dispatchEvent(new CustomEvent('tapkey-pick', { detail: data }));
});

// 取点器窗口 -> 主界面：取消取点
ipcRenderer.on('tapkey:pick-cancel', (event, data) => {
  window.dispatchEvent(new CustomEvent('tapkey-pick-cancel', { detail: data }));
});

/* --------------------------------------------------------------------------
 * Windows 原生点击（native-click.ps1）
 * uTools 的模拟点击存在落点偏移，这里在光标已就位后用 user32 mouse_event
 * 在当前位置点击；原生不可用时返回 false，由页面回退到 uTools 点击。
 * ------------------------------------------------------------------------ */

const HAS_SPAWN = typeof spawn === 'function';
const IS_WINDOWS = process.platform === 'win32';
const START_TIMEOUT_MS = 8000;
const CLICK_WAIT_MS = 5000;
const FAIL_RETRY_MS = 15000;
const COMMAND_TIMEOUT_MS = 800;
const SCRIPT_PATH = path ? path.join(__dirname, 'native-click.ps1') : '';
const EXE_PATH = path ? path.join(__dirname, 'native-click.exe') : '';
const EXE_TIMEOUT_MS = 1500;

function resolvePowerShellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  if (path && fs) {
    try {
      const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (fs.existsSync(full)) return full;
    } catch (err) { /* 回退到 PATH 中的 powershell.exe */ }
  }
  return 'powershell.exe';
}

const POWERSHELL_PATH = resolvePowerShellPath();

let child = null;
let childReady = false;
let starting = null;
let pendingResolve = null;
let disposed = false;
let queue = Promise.resolve();

const runtime = {
  state: 'not-started',
  reason: '',
  lastError: '',
  readyAt: 0,
  failedAt: 0,
  pid: 0
};

function truncate(text, max) {
  const str = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return str.length > max ? str.slice(0, max) : str;
}

function updateState(nextState, reason, detail) {
  const changed = runtime.state !== nextState || runtime.reason !== (reason || '');
  runtime.state = nextState;
  runtime.reason = reason || '';
  if (detail !== undefined) runtime.lastError = truncate(detail, 300);
  if (nextState === 'ready') {
    runtime.readyAt = Date.now();
    runtime.failedAt = 0;
  } else if (nextState === 'failed') {
    runtime.failedAt = Date.now();
  } else if (nextState === 'not-started') {
    runtime.pid = 0;
  }
  if (changed) {
    console.log(
      '[native-click] state=' + runtime.state +
      ' reason=' + (runtime.reason || '-') +
      (runtime.lastError ? ' error=' + runtime.lastError : '') +
      (runtime.pid ? ' pid=' + runtime.pid : '')
    );
  }
}

function isChildAlive() {
  return !!child && child.exitCode === null && !child.killed;
}

function resolvePending(value) {
  if (!pendingResolve) return;
  const resolveCommand = pendingResolve;
  pendingResolve = null;
  resolveCommand(value);
}

function terminateChild(graceful) {
  const proc = child;
  child = null;
  childReady = false;

  resolvePending(false);
  if (!proc) return;

  if (graceful) {
    try {
      if (proc.stdin && proc.stdin.writable) proc.stdin.write('quit\n');
    } catch (err) { /* ignore */ }
    setTimeout(() => {
      try { proc.kill(); } catch (err) { /* ignore */ }
    }, 200);
  } else {
    try { proc.kill(); } catch (err) { /* ignore */ }
  }
}

function scriptMissing() {
  if (!SCRIPT_PATH) return true;
  if (!fs) return false;
  try { return !fs.existsSync(SCRIPT_PATH); } catch (err) { return true; }
}

function hasExe() {
  if (!IS_WINDOWS || !fs || !EXE_PATH) return false;
  try { return fs.existsSync(EXE_PATH); } catch (err) { return false; }
}

function startProcess() {
  if (starting) return starting;
  if (disposed) return Promise.resolve(false);

  if (!HAS_SPAWN) {
    updateState('failed', 'no-spawn', '无法加载 child_process');
    return Promise.resolve(false);
  }
  if (!IS_WINDOWS) {
    updateState('failed', 'spawn-error', '仅支持 Windows 平台');
    return Promise.resolve(false);
  }
  if (scriptMissing()) {
    updateState('failed', 'script-missing', '找不到 ' + (SCRIPT_PATH || 'native-click.ps1'));
    return Promise.resolve(false);
  }

  const startPromise = new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    let startTimer = null;
    let proc = null;

    const settleStart = (ok) => {
      if (settled) return;
      settled = true;
      if (startTimer) clearTimeout(startTimer);
      resolve(!!ok);
    };

    try {
      proc = spawn(POWERSHELL_PATH, [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden',
        '-File', SCRIPT_PATH
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      updateState('failed', 'spawn-error', err && err.message ? err.message : String(err));
      resolve(false);
      return;
    }

    child = proc;
    childReady = false;
    runtime.pid = proc.pid || 0;
    updateState('starting', '', '');

    startTimer = setTimeout(() => {
      // 启动超时只让本次等待失败，不终止进程；之后 ready 仍然生效。
      if (child === proc) updateState('failed', 'start-timeout');
      settleStart(false);
    }, START_TIMEOUT_MS);

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;

        if (line === 'ready') {
          if (child === proc) {
            childReady = true;
            runtime.pid = proc.pid || runtime.pid;
            updateState('ready', '', '');
          }
          settleStart(child === proc);
        } else if (line === 'ok' || line === 'err') {
          if (child === proc && pendingResolve) {
            resolvePending(line === 'ok');
          }
        }
      }
    });

    // 保存 stderr 摘要，便于在设置区看到具体失败原因
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk == null ? '' : chunk).trim();
      if (!text) return;
      runtime.lastError = truncate(text, 300);
      console.error('[native-click] stderr: ' + text);
    });

    proc.on('error', (err) => {
      const wasCurrent = child === proc;
      if (wasCurrent) {
        child = null;
        childReady = false;
      }
      resolvePending(false);
      if (wasCurrent) {
        runtime.pid = 0;
        updateState('failed', 'spawn-error', err && err.message ? err.message : String(err));
      }
      settleStart(false);
    });

    proc.on('exit', (code, signal) => {
      const wasCurrent = child === proc;
      if (wasCurrent) {
        child = null;
        childReady = false;
        runtime.pid = 0;
      }
      resolvePending(false);
      if (wasCurrent && !proc.__tapkeyStopping) {
        updateState(
          'failed',
          'exited',
          '辅助进程已退出（code=' + (code == null ? 'null' : code) +
            (signal ? ', signal=' + signal : '') + '）'
        );
      }
      settleStart(false);
    });
  });

  starting = startPromise;
  const clearStarting = () => {
    if (starting === startPromise) starting = null;
  };
  startPromise.then(clearStarting, clearStarting);
  return startPromise;
}

function ensureStarted() {
  if (disposed) return Promise.resolve(false);
  if (!HAS_SPAWN || !IS_WINDOWS) return Promise.resolve(false);
  if (isChildAlive() && childReady) return Promise.resolve(true);

  if (runtime.state === 'failed') {
    const elapsed = Date.now() - (runtime.failedAt || 0);
    if (elapsed < FAIL_RETRY_MS) return Promise.resolve(false);
    // 超过重试间隔：清理残留进程后重新启动
    if (isChildAlive()) terminateChild(false);
    updateState('not-started', '', '');
  }

  return startProcess().then((ok) => !!ok && isChildAlive() && childReady);
}

function waitForReady(timeoutMs) {
  if (isChildAlive() && childReady) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(!!value);
    };

    timer = setTimeout(() => finish(false), timeoutMs);
    ensureStarted().then(
      (ok) => finish(!!ok && isChildAlive() && childReady),
      () => finish(false)
    );
  });
}

function sendCommand(action) {
  return new Promise((resolve) => {
    if (!isChildAlive() || !childReady) {
      resolve(false);
      return;
    }

    const proc = child;
    let settled = false;
    let timer = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pendingResolve === finish) pendingResolve = null;
      resolve(value);
    };

    pendingResolve = finish;
    timer = setTimeout(() => {
      // 命令超时：终止进程，下次点击可重新启动
      updateState('not-started', '', '');
      if (child === proc) terminateChild(false);
      finish(false);
    }, COMMAND_TIMEOUT_MS);

    try {
      proc.stdin.write(action + '\n');
    } catch (err) {
      updateState('not-started', '', '');
      if (child === proc) terminateChild(false);
      finish(false);
    }
  });
}

function performNativeClick(action) {
  return waitForReady(CLICK_WAIT_MS).then((ready) => (ready ? sendCommand(action) : false));
}

// 每次点击启动一次小 exe：启动快（约 100~300ms），失败时由调用方回退到 PowerShell。
// 传入 x/y 时由 exe 内部先 SetCursorPos 再点击，页面不再需要移动后等待。
function clickViaExe(action, x, y) {
  return new Promise((resolve) => {
    if (!HAS_SPAWN || !EXE_PATH) {
      resolve(false);
      return;
    }

    const args = [action];
    if (isFinite(x) && isFinite(y)) {
      args.push(String(Math.round(x)), String(Math.round(y)));
    }

    let settled = false;
    let timer = null;
    let proc = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(!!value);
    };

    try {
      proc = spawn(EXE_PATH, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      finish(false);
      return;
    }

    timer = setTimeout(() => {
      try { proc.kill(); } catch (err) { /* ignore */ }
      finish(false);
    }, EXE_TIMEOUT_MS);

    if (proc.stderr) {
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk == null ? '' : chunk).trim();
        if (text) runtime.lastError = truncate(text, 300);
      });
    }

    proc.on('close', (code) => {
      finish(code === 0);
    });

    proc.on('error', (err) => {
      if (err && err.message) runtime.lastError = truncate(err.message, 300);
      finish(false);
    });
  });
}

function clickByBestChannel(action) {
  if (!hasExe()) return performNativeClick(action);
  return clickViaExe(action).then((ok) => (ok ? true : performNativeClick(action)));
}

function clickAtCursor(action) {
  if (disposed || !IS_WINDOWS) return Promise.resolve(false);
  if (action !== 'left' && action !== 'right' && action !== 'double') {
    return Promise.resolve(false);
  }

  // 串行执行，避免多条命令的输出错配；exe 优先，失败时回退到 PowerShell
  const run = queue.then(() => clickByBestChannel(action));
  queue = run.then(
    () => { /* ignore */ },
    () => { /* ignore */ }
  );
  return run;
}

// 由 exe 在内部完成「移动到 x/y + 点击」；exe 不可用时返回 false，
// 由页面先移动指针再调用 clickAtCursor 回退，避免点击落点错误。
function clickAtPoint(action, x, y) {
  if (disposed || !IS_WINDOWS) return Promise.resolve(false);
  if (action !== 'left' && action !== 'right' && action !== 'double') {
    return Promise.resolve(false);
  }
  if (!hasExe()) return Promise.resolve(false);

  const run = queue.then(() => clickViaExe(action, x, y));
  queue = run.then(
    () => { /* ignore */ },
    () => { /* ignore */ }
  );
  return run;
}

function nativeClickStatus() {
  return {
    platform: process.platform,
    hasSpawn: HAS_SPAWN,
    mode: hasExe() ? 'fast' : (HAS_SPAWN && IS_WINDOWS ? 'powershell' : 'none'),
    exePath: EXE_PATH,
    state: runtime.state,
    reason: runtime.reason,
    lastError: runtime.lastError,
    scriptPath: SCRIPT_PATH,
    pid: runtime.pid,
    readyAt: runtime.readyAt
  };
}

function resetNativeClick() {
  disposed = false;
  starting = null;
  terminateChild(true);
  runtime.pid = 0;
  updateState('not-started', '', '');
  try {
    // 重置时重启 PowerShell 回退通道（exe 通道不受影响）
    startProcess().then(
      () => { /* ignore */ },
      () => { /* ignore */ }
    );
  } catch (err) {
    updateState('failed', 'spawn-error', err && err.message ? err.message : String(err));
  }
  return nativeClickStatus();
}

function shutdown(graceful) {
  disposed = true;
  terminateChild(graceful);
}

const servicesApi = {
  clickAtPoint: clickAtPoint,
  clickAtCursor: clickAtCursor,
  nativeClickStatus: nativeClickStatus,
  resetNativeClick: resetNativeClick
};

// uTools 文档推荐直接挂到 window.services；若运行环境开启了上下文隔离，
// 再尝试用 contextBridge 暴露一份，保证页面能访问到。
window.services = Object.assign(window.services || {}, servicesApi);
try {
  const electron = require('electron');
  if (electron.contextBridge && typeof electron.contextBridge.exposeInMainWorld === 'function') {
    electron.contextBridge.exposeInMainWorld('services', servicesApi);
  }
} catch (err) { /* 上下文隔离关闭或已暴露，忽略 */ }

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('beforeunload', () => {
    shutdown(true);
  });
}

try {
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.on('exit', () => {
      shutdown(false);
    });
  }
} catch (err) { /* ignore */ }

// exe 优先，回退到 PowerShell 时才在首次点击中按需启动 PowerShell，避免常驻进程开销
