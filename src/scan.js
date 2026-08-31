'use strict';
// Claude Code transcript 스캐너.
//
// ~/.claude/projects/<인코딩된-cwd>/<sessionId>.jsonl 를 읽어 세션 메타를 뽑는다.
// 제목 우선순위는 공식 확장(anthropic.claude-code)과 동일하게 맞춰서,
// 두 사이드바가 같은 이름을 보여주도록 한다.

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const readline = require('readline');

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

// 사용자 프롬프트로 치지 않는 자동 삽입 블록들 (공식 확장과 동일한 목록)
const SYNTHETIC_PREFIXES = [
  '<system-reminder>',
  '<ide_opened_file>',
  '<ide_selection>',
  '<command-name>',
  '<command-message>',
  '<local-command-stdout>',
  '<local-command-stderr>',
];

const TITLE_MAX = 80;

/** 워크스페이스 경로 -> ~/.claude/projects 아래 디렉토리명 */
function encodeProjectDir(cwd) {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** message.content(문자열 | 블록배열)에서 사람이 읽을 텍스트만 뽑는다 */
function extractText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && typeof b === 'object' && b.type === 'text')
    .map((b) => b.text || '')
    .join(' ');
}

function isSynthetic(text) {
  return SYNTHETIC_PREFIXES.some((p) => text.startsWith(p));
}

/** 프롬프트 텍스트를 한 줄 제목으로 정리 */
function toTitle(text) {
  if (!text) return '';
  // 본문 중간에 끼어든 system-reminder 블록 제거
  const cleaned = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > TITLE_MAX ? cleaned.slice(0, TITLE_MAX - 1) + '…' : cleaned;
}

/**
 * jsonl 한 개를 스트리밍으로 읽어 세션 메타를 만든다.
 * 10MB짜리 transcript도 있어서 통째로 메모리에 올리지 않는다.
 */
async function readSession(filePath, sessionId) {
  const meta = {
    sessionId,
    filePath,
    customTitle: '',
    aiTitle: '',
    summary: '',
    firstPrompt: '',
    lastPrompt: '',
    cwd: '',
    gitBranch: '',
    isSidechain: false,
    messageCount: 0,
    firstTs: '',
    lastTs: '',
  };

  let sawCustomTitle = false;
  let sawAnyTurn = false;

  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  try {
    for await (const line of rl) {
      if (!line) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue; // 쓰는 도중이라 잘린 줄일 수 있다
      }
      const type = rec && rec.type;

      if (type === 'custom-title' && rec.customTitle) {
        meta.customTitle = rec.customTitle;
        sawCustomTitle = true;
        continue;
      }
      if (type === 'ai-title' && rec.aiTitle && !sawCustomTitle) {
        meta.aiTitle = rec.aiTitle; // 마지막 것이 이긴다
        continue;
      }
      if (type === 'summary' && rec.summary) {
        meta.summary = rec.summary;
        continue;
      }
      if (type !== 'user' && type !== 'assistant') continue;

      if (!sawAnyTurn) {
        sawAnyTurn = true;
        meta.isSidechain = rec.isSidechain === true;
        meta.firstTs = rec.timestamp || '';
      }
      if (rec.cwd) meta.cwd = rec.cwd;
      if (rec.gitBranch) meta.gitBranch = rec.gitBranch;
      if (rec.timestamp) meta.lastTs = rec.timestamp;

      if (type !== 'user' || !rec.message || rec.message.role !== 'user') continue;
      if (rec.isMeta) continue;

      const raw = extractText(rec.message.content).trim();
      if (!raw || isSynthetic(raw)) continue;
      const text = toTitle(raw);
      if (!text) continue;

      meta.messageCount += 1;
      if (!meta.firstPrompt) meta.firstPrompt = text;
      meta.lastPrompt = text;
    }
  } finally {
    rl.close();
  }

  return meta;
}

/** 공식 확장과 같은 우선순위로 표시 제목을 고른다 */
function deriveTitle(meta, titleSource) {
  if (titleSource === 'firstPrompt') {
    return meta.firstPrompt || meta.aiTitle || `세션 ${meta.sessionId.slice(0, 8)}`;
  }
  return (
    meta.customTitle ||
    meta.aiTitle ||
    meta.lastPrompt ||
    meta.summary ||
    meta.firstPrompt ||
    `세션 ${meta.sessionId.slice(0, 8)}`
  );
}

/**
 * mtime+size 를 키로 파싱 결과를 캐시한다.
 * 첫 스캔만 비싸고 이후는 stat 만으로 끝난다.
 */
class SessionScanner {
  constructor(cacheFile) {
    this.cacheFile = cacheFile;
    this.cache = new Map(); // filePath -> {mtimeMs, size, meta}
    this.loaded = false;
  }

  async loadCache() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fsp.readFile(this.cacheFile, 'utf8');
      for (const [k, v] of Object.entries(JSON.parse(raw))) this.cache.set(k, v);
    } catch {
      /* 캐시 없음 — 정상 */
    }
  }

  async saveCache() {
    try {
      await fsp.mkdir(path.dirname(this.cacheFile), { recursive: true });
      await fsp.writeFile(this.cacheFile, JSON.stringify(Object.fromEntries(this.cache)), 'utf8');
    } catch {
      /* 캐시 저장 실패는 치명적이지 않다 */
    }
  }

  /** 스캔 대상 디렉토리 목록 */
  async listProjectDirs({ allProjects, workspaceCwd }) {
    if (!allProjects) {
      if (!workspaceCwd) return [];
      const dir = path.join(PROJECTS_DIR, encodeProjectDir(workspaceCwd));
      try {
        await fsp.access(dir);
        return [dir];
      } catch {
        return [];
      }
    }
    try {
      const entries = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => path.join(PROJECTS_DIR, e.name));
    } catch {
      return [];
    }
  }

  /**
   * @param {{allProjects:boolean, workspaceCwd:string, titleSource:string, onProgress?:(done:number,total:number)=>void}} opts
   */
  async scan(opts) {
    await this.loadCache();
    const dirs = await this.listProjectDirs(opts);

    // 1) 대상 파일 수집 + stat
    const targets = [];
    for (const dir of dirs) {
      let names;
      try {
        names = await fsp.readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue;
        const filePath = path.join(dir, name);
        try {
          const st = await fsp.stat(filePath);
          targets.push({ filePath, sessionId: name.slice(0, -6), mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          /* 스캔 중 삭제됨 */
        }
      }
    }

    // 2) 캐시가 안 맞는 것만 다시 파싱
    const stale = targets.filter((t) => {
      const c = this.cache.get(t.filePath);
      return !c || c.mtimeMs !== t.mtimeMs || c.size !== t.size;
    });

    let done = 0;
    for (const t of stale) {
      try {
        const meta = await readSession(t.filePath, t.sessionId);
        this.cache.set(t.filePath, { mtimeMs: t.mtimeMs, size: t.size, meta });
      } catch {
        /* 읽기 실패한 파일은 건너뛴다 */
      }
      done += 1;
      if (opts.onProgress) opts.onProgress(done, stale.length);
    }
    if (stale.length) await this.saveCache();

    // 3) 캐시에서 결과 조립
    const alive = new Set(targets.map((t) => t.filePath));
    for (const key of this.cache.keys()) if (!alive.has(key)) this.cache.delete(key);

    const sessions = [];
    for (const t of targets) {
      const c = this.cache.get(t.filePath);
      if (!c) continue;
      const meta = c.meta;
      if (meta.isSidechain) continue; // 서브에이전트 세션은 목록에서 제외
      sessions.push({
        sessionId: meta.sessionId,
        filePath: meta.filePath,
        title: deriveTitle(meta, opts.titleSource),
        firstPrompt: meta.firstPrompt,
        aiTitle: meta.aiTitle || meta.customTitle,
        cwd: meta.cwd,
        gitBranch: meta.gitBranch,
        messageCount: meta.messageCount,
        mtimeMs: t.mtimeMs,
        size: t.size,
      });
    }
    sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return sessions;
  }

  /** 전문 검색 — 파일 본문을 직접 훑는다 */
  async searchContent(query, sessions, limit = 400) {
    const needle = query.toLowerCase();
    const hits = new Map(); // sessionId -> 발췌
    for (const s of sessions) {
      if (hits.size >= limit) break;
      let text;
      try {
        text = await fsp.readFile(s.filePath, 'utf8');
      } catch {
        continue;
      }
      const idx = text.toLowerCase().indexOf(needle);
      if (idx === -1) continue;
      const from = Math.max(0, idx - 60);
      const excerpt = text
        .slice(from, idx + needle.length + 80)
        .replace(/\\n/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      hits.set(s.sessionId, excerpt);
    }
    return hits;
  }
}

module.exports = { SessionScanner, encodeProjectDir, PROJECTS_DIR };
