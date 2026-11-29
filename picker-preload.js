'use strict';

const { ipcRenderer } = require('electron');

// 主界面创建取点窗口后，通过 webContents.send 发送截图与显示器信息
ipcRenderer.on('tapkey:pick-init', (event, data) => {
  window.__TAPKEY_PICK_INIT__ = data;
  window.dispatchEvent(new CustomEvent('tapkey-picker-init', { detail: data }));
});

// 页面通过 window.services 回传取点结果，避免依赖自定义窗口页面中的 utools 全局对象
window.services = {
  pick: (data) => {
    utools.sendToParent('tapkey:pick', data);
  },
  cancel: (data) => {
    utools.sendToParent('tapkey:pick-cancel', data);
  }
};
