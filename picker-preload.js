'use strict';

const { ipcRenderer } = require('electron');

// 主界面创建取点窗口后，通过 webContents.send 发送截图与显示器信息
ipcRenderer.on('tapkey:pick-init', (event, data) => {
  window.__TAPKEY_PICK_INIT__ = data;
  window.dispatchEvent(new CustomEvent('tapkey-picker-init', { detail: data }));
});

// 取点窗口回传结果：用独立命名空间 tapkeyPicker，避免覆盖全局 window.services
const pickerApi = {
  pick: (data) => {
    utools.sendToParent('tapkey:pick', data);
  },
  cancel: (data) => {
    utools.sendToParent('tapkey:pick-cancel', data);
  }
};

try {
  const { contextBridge } = require('electron');
  if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
    contextBridge.exposeInMainWorld('tapkeyPicker', pickerApi);
  } else {
    window.tapkeyPicker = pickerApi;
  }
} catch (err) {
  window.tapkeyPicker = pickerApi;
}
