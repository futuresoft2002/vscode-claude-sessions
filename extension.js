'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { SessionScanner, encodeProjectDir, PROJECTS_DIR } = require('./src/scan');
const { Store } = require('./src/store');

// 공식 Claude Code 확장의 커맨드. 첫 인자가 sessionId 라서 그대로 재사용한다.
const CMD_OPEN = 'claude-vscode.editor.open';
const CMD_NEW = 'claude-vscode.newConversation';

function cfg() {
  const c = vscode.workspace.getConfiguration('claudeSessions');
  return {
    allProjects: c.get('allProjects', false),
    titleSource: c.get('titleSource', 'official'),
    autoRefreshSeconds: c.get('autoRefreshSeconds', 10),
  };
}

function workspaceCwd() {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  if (!folder) return '';
  try {
    return fs.realpathSync(folder.uri.fsPath).normalize('NFC');
  } catch {
    return folder.uri.fsPath;
  }
}

function nonce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

class SessionsViewProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {SessionScanner} scanner
   * @param {Store} store
   */
  constructor(context, scanner, store) {
    this.context = context;
    this.scanner = scanner;
    this.store = store;
    this.view = null;
    this.sessions = [];
    this.watcher = null;
    this.refreshTimer = null;
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    webviewView.webview.html = this.html(webviewView.webview);
    webviewView.webview.onDidReceiveMessage((m) => this.onMessage(m));
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) this.refresh();
    });
    this.installWatcher();
    this.refresh();
  }

  html(webview) {
    const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', f));
    const n = nonce();
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${n}'`,
      `font-src ${webview.cspSource}`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${media('style.css')}">
</head>
<body>
  <div id="toolbar">
    <div id="searchWrap">
      <input id="search" type="text" placeholder="제목 · 세션ID 로 검색" spellcheck="false">
      <button id="clearSearch" class="iconBtn hidden" title="지우기">✕</button>
    </div>
    <button id="deepSearch" class="iconBtn" title="대화 내용까지 검색">⌕</button>
    <button id="newGroup" class="iconBtn" title="새 그룹">＋</button>
    <button id="refresh" class="iconBtn" title="새로고침">⟳</button>
  </div>
  <div id="status" class="hidden"></div>
  <div id="tree" tabindex="0"></div>
  <div id="ctx" class="menu hidden"></div>
  <script nonce="${n}" src="${media('main.js')}"></script>
</body>
</html>`;
  }

  installWatcher() {
    if (this.watcher) this.watcher.dispose();
    const { allProjects } = cfg();
    const cwd = workspaceCwd();
    const base = allProjects ? PROJECTS_DIR : path.join(PROJECTS_DIR, encodeProjectDir(cwd));
    const pattern = new vscode.RelativePattern(base, allProjects ? '**/*.jsonl' : '*.jsonl');
    const w = vscode.workspace.createFileSystemWatcher(pattern);
    const bump = () => this.scheduleRefresh();
    w.onDidCreate(bump);
    w.onDidChange(bump);
    w.onDidDelete(bump);
    this.watcher = w;
    this.context.subscriptions.push(w);
  }

  scheduleRefresh() {
    // 대화가 진행 중이면 transcript 에 계속 append 되므로 넉넉히 몰아서 갱신한다.
    // 이런 백그라운드 갱신은 조용히(진행표시 없이) 처리해 화면이 튀지 않게 한다.
    const seconds = cfg().autoRefreshSeconds;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (seconds <= 0) return; // 자동 갱신 끔 — 툴바 ⟳ 로만
    this.refreshTimer = setTimeout(() => this.refresh({ silent: true }), seconds * 1000);
  }

  async refresh(opts = {}) {
    if (!this.view) return;
    const { allProjects, titleSource } = cfg();
    if (!opts.silent) this.post({ type: 'scanning', value: true });
    try {
      this.sessions = await this.scanner.scan({
        allProjects,
        workspaceCwd: workspaceCwd(),
        titleSource,
        onProgress: (done, total) => {
          if (!opts.silent && total > 12) this.post({ type: 'progress', done, total });
        },
      });
    } catch (e) {
      this.post({ type: 'error', message: String((e && e.message) || e) });
    }
    if (!opts.silent) this.post({ type: 'scanning', value: false });
    this.render(opts.contentHits);
  }

  render(contentHits) {
    if (!this.view) return;
    this.post({
      type: 'state',
      sessions: this.sessions,
      meta: this.store.snapshot(),
      allProjects: cfg().allProjects,
      contentHits: contentHits ? Object.fromEntries(contentHits) : null,
    });
  }

  post(msg) {
    if (this.view) this.view.webview.postMessage(msg);
  }

  async onMessage(m) {
    const s = this.store;
    switch (m.type) {
      case 'ready':
        this.render();
        return;

      case 'open':
        try {
          await vscode.commands.executeCommand(CMD_OPEN, m.id, undefined, vscode.ViewColumn.Active);
        } catch {
          vscode.window.showErrorMessage(
            '세션을 열지 못했습니다. 공식 Claude Code 확장이 설치·활성화되어 있는지 확인하세요.'
          );
        }
        return;

      case 'new':
        try {
          await vscode.commands.executeCommand(CMD_NEW);
        } catch {
          vscode.window.showErrorMessage('새 세션을 시작하지 못했습니다.');
        }
        return;

      case 'refresh':
        await this.refresh();
        return;

      case 'togglePin':
        await s.toggle('pins', m.id);
        this.render();
        return;

      case 'toggleArchive':
        await s.toggle('archive', m.id);
        this.render();
        return;

      case 'rename':
        await s.set('names', m.id, (m.value || '').trim());
        this.render();
        return;

      case 'setColor':
        await s.set('colors', m.id, m.value || '');
        this.render();
        return;

      case 'setEmoji':
        await s.set('emojis', m.id, m.value || '');
        this.render();
        return;

      case 'setGroup':
        if (m.value) await s.addGroup(m.value);
        await s.set('groups', m.id, m.value || '');
        this.render();
        return;

      case 'addGroup':
        await s.addGroup(m.value);
        this.render();
        return;

      case 'renameGroup':
        await s.renameGroup(m.from, m.to);
        this.render();
        return;

      case 'deleteGroup':
        await s.deleteGroup(m.value);
        this.render();
        return;

      case 'reorderGroups':
        await s.setGroupOrder(m.value || []);
        this.render();
        return;

      case 'setCollapsed':
        await s.setCollapsed(m.value || []);
        return;

      case 'copy':
        await vscode.env.clipboard.writeText(m.value || '');
        vscode.window.setStatusBarMessage('복사했습니다', 1500);
        return;

      case 'toggleAllProjects': {
        const c = vscode.workspace.getConfiguration('claudeSessions');
        await c.update('allProjects', !cfg().allProjects, vscode.ConfigurationTarget.Global);
        this.installWatcher();
        await this.refresh();
        return;
      }

      case 'deepSearch': {
        const q = (m.value || '').trim();
        if (!q) {
          this.render(null);
          return;
        }
        this.post({ type: 'scanning', value: true });
        const hits = await this.scanner.searchContent(q, this.sessions);
        this.post({ type: 'scanning', value: false });
        this.render(hits);
        return;
      }

      case 'delete': {
        const session = this.sessions.find((x) => x.sessionId === m.id);
        if (!session) return;
        const label = s.get('names', m.id) || session.title;
        const pick = await vscode.window.showWarningMessage(
          `세션을 삭제할까요?\n\n${label}`,
          { modal: true, detail: '휴지통으로 이동합니다.' },
          '삭제'
        );
        if (pick !== '삭제') return;
        try {
          await vscode.workspace.fs.delete(vscode.Uri.file(session.filePath), { useTrash: true });
          await s.forget(m.id);
        } catch (e) {
          vscode.window.showErrorMessage(`삭제하지 못했습니다: ${(e && e.message) || e}`);
        }
        await this.refresh();
        return;
      }
    }
  }
}

function activate(context) {
  const cacheFile = path.join(context.globalStorageUri.fsPath, 'scan-cache.json');
  const scanner = new SessionScanner(cacheFile);
  const store = new Store(context.globalState);
  const provider = new SessionsViewProvider(context, scanner, store);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('claudeSessions.view', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('claudeSessions')) {
        provider.installWatcher();
        provider.refresh();
      }
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
