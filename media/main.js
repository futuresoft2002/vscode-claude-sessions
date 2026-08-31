'use strict';
(function () {
  const vscode = acquireVsCodeApi();

  // 임의 HEX를 쓸 수 있는 게 웹뷰로 만든 이유. 밝은/어두운 테마 양쪽에서 읽히는 값들.
  const COLORS = [
    { hex: '#e5534b', name: '빨강' },
    { hex: '#e0823d', name: '주황' },
    { hex: '#d9b03a', name: '노랑' },
    { hex: '#57ab5a', name: '초록' },
    { hex: '#46a6b8', name: '청록' },
    { hex: '#4d8ee8', name: '파랑' },
    { hex: '#9b7fe0', name: '보라' },
    { hex: '#d16ba5', name: '분홍' },
    { hex: '#a97142', name: '갈색' },
    { hex: '#8b949e', name: '회색' },
  ];

  const EMOJIS = ['🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '🟤', '⚫', '⚪', '⭐', '🔥', '✅', '❗', '📌'];

  const DATE_BUCKETS = [
    { key: 'today', label: '오늘' },
    { key: 'yesterday', label: '어제' },
    { key: 'prev7', label: '지난 7일' },
    { key: 'prev30', label: '지난 30일' },
    { key: 'older', label: '이전' },
  ];

  const el = {
    search: document.getElementById('search'),
    clearSearch: document.getElementById('clearSearch'),
    deepSearch: document.getElementById('deepSearch'),
    newGroup: document.getElementById('newGroup'),
    refresh: document.getElementById('refresh'),
    status: document.getElementById('status'),
    tree: document.getElementById('tree'),
    ctx: document.getElementById('ctx'),
  };

  let state = {
    sessions: [],
    meta: { pins: [], archive: [], names: {}, colors: {}, emojis: {}, groups: {}, groupNames: [], collapsed: [] },
    contentHits: null,
    allProjects: false,
  };
  let query = '';
  let deepMode = false;
  let selectedId = null;
  let renamingId = null;
  let flatRows = []; // 키보드 이동용

  const post = (m) => vscode.postMessage(m);

  // ---------------------------------------------------------------- 유틸

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function relTime(ms) {
    const d = Math.max(0, Date.now() - ms);
    if (d < 60e3) return '방금';
    if (d < 3600e3) return Math.floor(d / 60e3) + '분';
    if (d < 864e5) return Math.floor(d / 3600e3) + '시간';
    if (d < 6048e5) return Math.floor(d / 864e5) + '일';
    if (d < 2592e6) return Math.floor(d / 6048e5) + '주';
    if (d < 31536e6) return Math.floor(d / 2592e6) + '개월';
    return Math.floor(d / 31536e6) + '년';
  }

  function bucketOf(ms) {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= startOfToday) return 'today';
    if (ms >= startOfToday - 864e5) return 'yesterday';
    if (ms >= startOfToday - 7 * 864e5) return 'prev7';
    if (ms >= startOfToday - 30 * 864e5) return 'prev30';
    return 'older';
  }

  function displayName(s) {
    return state.meta.names[s.sessionId] || s.title || s.sessionId.slice(0, 8);
  }

  function highlight(text, q) {
    if (!q) return esc(text);
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    if (i === -1) return esc(text);
    return (
      esc(text.slice(0, i)) +
      '<mark>' +
      esc(text.slice(i, i + q.length)) +
      '</mark>' +
      highlight(text.slice(i + q.length), q)
    );
  }

  const isCollapsed = (key) => state.meta.collapsed.indexOf(key) !== -1;

  function toggleCollapsed(key) {
    const cur = state.meta.collapsed.slice();
    const i = cur.indexOf(key);
    if (i === -1) cur.push(key);
    else cur.splice(i, 1);
    state.meta.collapsed = cur;
    post({ type: 'setCollapsed', value: cur });
    render();
  }

  // ---------------------------------------------------------------- 섹션 구성

  function buildSections() {
    const { pins, archive, groups, groupNames } = state.meta;
    const pinSet = new Set(pins);
    const archiveSet = new Set(archive);

    let list = state.sessions.slice();

    if (state.contentHits) {
      list = list.filter((s) => Object.prototype.hasOwnProperty.call(state.contentHits, s.sessionId));
    } else if (query) {
      const q = query.toLowerCase();
      list = list.filter(
        (s) => displayName(s).toLowerCase().indexOf(q) !== -1 || s.sessionId.toLowerCase().indexOf(q) !== -1
      );
    }

    const sections = [];
    const live = list.filter((s) => !archiveSet.has(s.sessionId));

    const pinned = live.filter((s) => pinSet.has(s.sessionId));
    if (pinned.length) sections.push({ key: 'pinned', label: '고정', icon: '📌', items: pinned, drop: 'pin' });

    const rest = live.filter((s) => !pinSet.has(s.sessionId));

    for (const g of groupNames) {
      const items = rest.filter((s) => groups[s.sessionId] === g);
      sections.push({ key: 'group:' + g, label: g, icon: '📁', items, drop: 'group', group: g, removable: true });
    }

    const ungrouped = rest.filter((s) => !groups[s.sessionId]);
    if (groupNames.length) {
      if (ungrouped.length) {
        sections.push({ key: 'ungrouped', label: '그룹 없음', icon: '', items: ungrouped, drop: 'clear' });
      }
    } else {
      for (const b of DATE_BUCKETS) {
        const items = ungrouped.filter((s) => bucketOf(s.mtimeMs) === b.key);
        if (items.length) sections.push({ key: b.key, label: b.label, icon: '', items, drop: 'clear' });
      }
    }

    const archived = list.filter((s) => archiveSet.has(s.sessionId));
    if (archived.length) {
      sections.push({ key: 'archived', label: '보관', icon: '🗄', items: archived, drop: 'archive' });
    }

    return sections;
  }

  // ---------------------------------------------------------------- 렌더

  let lastSignature = null;

  /** 화면에 실제로 반영되는 값만 모아 지문을 만든다. 같으면 아예 다시 그리지 않는다. */
  function signature(sections) {
    const parts = [];
    for (const sec of sections) {
      parts.push('#' + sec.key + ':' + (isCollapsed(sec.key) ? 'c' : 'o') + ':' + sec.items.length);
      if (isCollapsed(sec.key)) continue;
      for (const s of sec.items) {
        const id = s.sessionId;
        parts.push(
          [
            id,
            displayName(s),
            relTime(s.mtimeMs), // 표시되는 값이 바뀔 때만 달라진다
            state.meta.colors[id] || '',
            state.meta.emojis[id] || '',
            selectedId === id ? 's' : '',
            state.contentHits ? state.contentHits[id] || '' : '',
          ].join('')
        );
      }
    }
    return parts.join('');
  }

  function render(force) {
    // 이름을 인라인 편집하는 중에 다시 그리면 입력이 날아간다
    if (renamingId) return;

    const sections = buildSections();

    if (!state.sessions.length) {
      el.tree.replaceChildren(
        html(
          '<div class="empty">이 워크스페이스에 Claude Code 세션이 없습니다.<br>빈 곳을 우클릭해 <b>모든 프로젝트 보기</b>를 켜보세요.</div>'
        )
      );
      lastSignature = null;
      return;
    }
    if (!sections.length) {
      el.tree.replaceChildren(html('<div class="empty">검색 결과가 없습니다.</div>'));
      lastSignature = null;
      return;
    }

    const sig = signature(sections);
    if (!force && sig === lastSignature) return; // 바뀐 게 없다 — 깜박일 이유가 없다
    lastSignature = sig;

    const frag = document.createDocumentFragment();
    flatRows = [];
    for (const sec of sections) {
      const collapsed = isCollapsed(sec.key);
      frag.appendChild(groupRow(sec, collapsed));
      if (collapsed) continue;
      for (const s of sec.items) frag.appendChild(sessionRow(s, sec));
    }

    // replaceChildren 은 한 번에 교체된다. innerHTML='' 후 append 하면
    // 그 사이에 빈 트리가 한 프레임 그려져서 그게 깜박임으로 보인다.
    const scroll = el.tree.scrollTop;
    el.tree.replaceChildren(frag);
    el.tree.scrollTop = scroll;
  }

  function html(markup) {
    const d = document.createElement('div');
    d.innerHTML = markup;
    return d.firstElementChild;
  }

  function groupRow(sec, collapsed) {
    const row = document.createElement('div');
    row.className = 'row group';
    row.dataset.key = sec.key;
    if (sec.group) row.dataset.group = sec.group;
    row.dataset.drop = sec.drop;

    row.innerHTML =
      '<span class="twisty">' +
      (collapsed ? '▶' : '▼') +
      '</span>' +
      (sec.icon ? '<span class="groupIcon">' + sec.icon + '</span>' : '') +
      '<span class="label">' +
      esc(sec.label) +
      '</span><span class="count">' +
      sec.items.length +
      '</span>';

    row.addEventListener('click', () => toggleCollapsed(sec.key));
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openGroupMenu(e, sec);
    });
    attachDropTarget(row, sec);
    flatRows.push({ kind: 'group', key: sec.key });
    return row;
  }

  function sessionRow(s, sec) {
    const id = s.sessionId;
    const row = document.createElement('div');
    row.className = 'row session' + (selectedId === id ? ' selected' : '');
    row.dataset.id = id;
    row.draggable = true;

    const color = state.meta.colors[id];
    const emoji = state.meta.emojis[id];
    const pinned = state.meta.pins.indexOf(id) !== -1;
    const name = displayName(s);

    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = emoji || '';

    const label = document.createElement('span');
    label.className = 'label';
    label.innerHTML = highlight(name, state.contentHits ? '' : query);
    if (color) label.style.color = color;

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = relTime(s.mtimeMs);

    if (pinned && sec.key !== 'pinned') {
      const p = document.createElement('span');
      p.className = 'pinMark';
      p.textContent = '📌';
      row.appendChild(p);
    }
    row.appendChild(tag);
    row.appendChild(label);
    row.appendChild(time);

    const tip = [name, id];
    if (s.gitBranch) tip.push('브랜치: ' + s.gitBranch);
    if (state.allProjects && s.cwd) tip.push(s.cwd);
    tip.push(s.messageCount + '개 메시지');
    row.title = tip.join('\n');

    row.addEventListener('click', () => {
      if (renamingId === id) return;
      selectedId = id;
      post({ type: 'open', id });
      render();
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectedId = id;
      openSessionMenu(e, s);
    });
    row.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', id);
      e.dataTransfer.effectAllowed = 'move';
    });

    flatRows.push({ kind: 'session', id });

    if (state.contentHits && state.contentHits[id]) {
      const wrap = document.createDocumentFragment();
      wrap.appendChild(row);
      const ex = document.createElement('div');
      ex.className = 'excerpt';
      ex.innerHTML = highlight(state.contentHits[id], query);
      wrap.appendChild(ex);
      return wrap;
    }
    return row;
  }

  function attachDropTarget(row, sec) {
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('dragover');
    });
    row.addEventListener('dragleave', () => row.classList.remove('dragover'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('dragover');
      const id = e.dataTransfer.getData('text/plain');
      if (!id) return;
      if (sec.drop === 'group') post({ type: 'setGroup', id, value: sec.group });
      else if (sec.drop === 'clear') post({ type: 'setGroup', id, value: '' });
      else if (sec.drop === 'pin') {
        if (state.meta.pins.indexOf(id) === -1) post({ type: 'togglePin', id });
      } else if (sec.drop === 'archive') {
        if (state.meta.archive.indexOf(id) === -1) post({ type: 'toggleArchive', id });
      }
    });
  }

  // ---------------------------------------------------------------- 인라인 이름변경

  function startRename(id) {
    const row = el.tree.querySelector('.row.session[data-id="' + CSS.escape(id) + '"]');
    if (!row) return;
    const label = row.querySelector('.label');
    const session = state.sessions.find((s) => s.sessionId === id);
    const original = displayName(session);

    renamingId = id;
    label.textContent = original;
    label.contentEditable = 'true';
    label.focus();

    const range = document.createRange();
    range.selectNodeContents(label);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      renamingId = null;
      const next = (label.textContent || '').trim();
      label.contentEditable = 'false';
      // 원래 제목과 같으면 사용자지정 이름을 지운다
      post({ type: 'rename', id, value: next === (session.title || '') ? '' : next });
    };
    const cancel = () => {
      if (done) return;
      done = true;
      renamingId = null;
      label.contentEditable = 'false';
      render();
    };

    label.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        label.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    });
    label.addEventListener('blur', commit);
    label.addEventListener('click', (e) => e.stopPropagation());
  }

  // ---------------------------------------------------------------- 컨텍스트 메뉴

  function closeMenu() {
    el.ctx.classList.add('hidden');
    el.ctx.innerHTML = '';
  }

  function showMenu(e, build) {
    el.ctx.innerHTML = '';
    build(el.ctx);
    el.ctx.classList.remove('hidden');

    // 커서 위치에 띄우되 화면 밖으로 나가지 않게 보정
    const r = el.ctx.getBoundingClientRect();
    let x = e.clientX;
    let y = e.clientY;
    if (x + r.width > window.innerWidth - 4) x = Math.max(4, window.innerWidth - r.width - 4);
    if (y + r.height > window.innerHeight - 4) y = Math.max(4, window.innerHeight - r.height - 4);
    el.ctx.style.left = x + 'px';
    el.ctx.style.top = y + 'px';
  }

  function item(parent, key, text, onClick, cls) {
    const d = document.createElement('div');
    d.className = 'menuItem' + (cls ? ' ' + cls : '');
    d.innerHTML = '<span class="k">' + key + '</span><span>' + esc(text) + '</span>';
    d.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onClick(ev);
    });
    parent.appendChild(d);
    return d;
  }

  function sep(parent) {
    const d = document.createElement('div');
    d.className = 'menuSep';
    parent.appendChild(d);
  }

  function labelRow(parent, text) {
    const d = document.createElement('div');
    d.className = 'menuLabel';
    d.textContent = text;
    parent.appendChild(d);
  }

  function openSessionMenu(e, s) {
    const id = s.sessionId;
    const pinned = state.meta.pins.indexOf(id) !== -1;
    const archived = state.meta.archive.indexOf(id) !== -1;

    showMenu(e, (menu) => {
      item(menu, pinned ? '☆' : '★', pinned ? '고정 해제' : '상단 고정', () => {
        closeMenu();
        post({ type: 'togglePin', id });
      });
      item(menu, '✎', '이름 바꾸기', () => {
        closeMenu();
        setTimeout(() => startRename(id), 0);
      });

      sep(menu);
      labelRow(menu, '색상');
      const sw = document.createElement('div');
      sw.className = 'swatches';
      const cur = state.meta.colors[id] || '';
      const none = document.createElement('div');
      none.className = 'swatch none' + (cur ? '' : ' active');
      none.title = '없음';
      none.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        post({ type: 'setColor', id, value: '' });
      });
      sw.appendChild(none);
      for (const c of COLORS) {
        const d = document.createElement('div');
        d.className = 'swatch' + (cur === c.hex ? ' active' : '');
        d.style.background = c.hex;
        d.title = c.name;
        d.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeMenu();
          post({ type: 'setColor', id, value: c.hex });
        });
        sw.appendChild(d);
      }
      menu.appendChild(sw);

      labelRow(menu, '이모지 태그');
      const em = document.createElement('div');
      em.className = 'emojis';
      const curEmoji = state.meta.emojis[id] || '';
      const clear = document.createElement('div');
      clear.className = 'emoji' + (curEmoji ? '' : ' active');
      clear.textContent = '∅';
      clear.title = '없음';
      clear.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMenu();
        post({ type: 'setEmoji', id, value: '' });
      });
      em.appendChild(clear);
      for (const g of EMOJIS) {
        const d = document.createElement('div');
        d.className = 'emoji' + (curEmoji === g ? ' active' : '');
        d.textContent = g;
        d.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeMenu();
          post({ type: 'setEmoji', id, value: g });
        });
        em.appendChild(d);
      }
      menu.appendChild(em);

      sep(menu);
      const curGroup = state.meta.groups[id] || '';
      labelRow(menu, '그룹');
      for (const g of state.meta.groupNames) {
        item(menu, curGroup === g ? '●' : '○', g, () => {
          closeMenu();
          post({ type: 'setGroup', id, value: g });
        });
      }
      if (curGroup) {
        item(menu, '✕', '그룹에서 빼기', () => {
          closeMenu();
          post({ type: 'setGroup', id, value: '' });
        });
      }
      item(menu, '＋', '새 그룹에 넣기…', (ev) => {
        promptInMenu(ev, menu, '새 그룹 이름', (name) => {
          closeMenu();
          post({ type: 'setGroup', id, value: name });
        });
      });

      sep(menu);
      item(menu, '🗄', archived ? '보관 해제' : '보관', () => {
        closeMenu();
        post({ type: 'toggleArchive', id });
      });
      item(menu, '⧉', '세션 ID 복사', () => {
        closeMenu();
        post({ type: 'copy', value: id });
      });
      item(menu, '⧉', '파일 경로 복사', () => {
        closeMenu();
        post({ type: 'copy', value: s.filePath });
      });
      sep(menu);
      item(
        menu,
        '🗑',
        '삭제',
        () => {
          closeMenu();
          post({ type: 'delete', id });
        },
        'danger'
      );
    });
  }

  function openGroupMenu(e, sec) {
    showMenu(e, (menu) => {
      item(menu, isCollapsed(sec.key) ? '▶' : '▼', isCollapsed(sec.key) ? '펼치기' : '접기', () => {
        closeMenu();
        toggleCollapsed(sec.key);
      });
      if (sec.removable) {
        sep(menu);
        item(menu, '✎', '그룹 이름 바꾸기…', (ev) => {
          promptInMenu(
            ev,
            menu,
            '새 이름',
            (name) => {
              closeMenu();
              post({ type: 'renameGroup', from: sec.group, to: name });
            },
            sec.group
          );
        });
        item(
          menu,
          '🗑',
          '그룹 없애기',
          () => {
            closeMenu();
            post({ type: 'deleteGroup', value: sec.group });
          },
          'danger'
        );
      }
      sep(menu);
      item(menu, '＋', '새 그룹 만들기…', (ev) => {
        promptInMenu(ev, menu, '새 그룹 이름', (name) => {
          closeMenu();
          post({ type: 'addGroup', value: name });
        });
      });
    });
  }

  function openEmptyMenu(e) {
    showMenu(e, (menu) => {
      item(menu, '＋', '새 그룹 만들기…', (ev) => {
        promptInMenu(ev, menu, '새 그룹 이름', (name) => {
          closeMenu();
          post({ type: 'addGroup', value: name });
        });
      });
      item(menu, '💬', '새 세션 시작', () => {
        closeMenu();
        post({ type: 'new' });
      });
      sep(menu);
      item(menu, state.allProjects ? '●' : '○', '모든 프로젝트 보기', () => {
        closeMenu();
        post({ type: 'toggleAllProjects' });
      });
      item(menu, '⟳', '새로고침', () => {
        closeMenu();
        post({ type: 'refresh' });
      });
    });
  }

  /** 메뉴 안에서 바로 텍스트를 입력받는다 — 상단 InputBox로 튀지 않게 */
  function promptInMenu(ev, menu, placeholder, onDone, initial) {
    ev.stopPropagation();
    menu.innerHTML = '';
    labelRow(menu, placeholder);
    const input = document.createElement('input');
    input.className = 'menuInput';
    input.type = 'text';
    input.value = initial || '';
    input.placeholder = placeholder;
    input.spellcheck = false;
    menu.appendChild(input);
    input.addEventListener('click', (e2) => e2.stopPropagation());
    input.addEventListener('keydown', (e2) => {
      e2.stopPropagation();
      if (e2.key === 'Enter') {
        const v = input.value.trim();
        if (v) onDone(v);
        else closeMenu();
      } else if (e2.key === 'Escape') {
        closeMenu();
      }
    });
    input.focus();
    input.select();
  }

  // ---------------------------------------------------------------- 이벤트

  document.addEventListener('click', closeMenu);
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('#tree') && !e.target.closest('#toolbar')) return;
    if (e.target.closest('.row')) return; // 행에서 이미 처리됨
    if (e.target.closest('#toolbar')) return;
    e.preventDefault();
    openEmptyMenu(e);
  });
  window.addEventListener('blur', closeMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });

  el.search.addEventListener('input', () => {
    query = el.search.value;
    el.clearSearch.classList.toggle('hidden', !query);
    if (deepMode) {
      // 전문검색 모드에서는 타이핑을 멈춘 뒤에 훑는다
      clearTimeout(el.search._t);
      el.search._t = setTimeout(() => post({ type: 'deepSearch', value: query }), 400);
    } else {
      render();
    }
  });

  el.clearSearch.addEventListener('click', () => {
    el.search.value = '';
    query = '';
    el.clearSearch.classList.add('hidden');
    state.contentHits = null;
    render();
    el.search.focus();
  });

  el.deepSearch.addEventListener('click', () => {
    deepMode = !deepMode;
    el.deepSearch.classList.toggle('on', deepMode);
    el.search.placeholder = deepMode ? '대화 내용 전문 검색' : '제목 · 세션ID 로 검색';
    if (deepMode && query) post({ type: 'deepSearch', value: query });
    else {
      state.contentHits = null;
      render();
    }
    el.search.focus();
  });

  el.newGroup.addEventListener('click', (e) => {
    e.stopPropagation();
    showMenu(e, (menu) => {
      promptInMenu(e, menu, '새 그룹 이름', (name) => {
        closeMenu();
        post({ type: 'addGroup', value: name });
      });
    });
  });

  el.refresh.addEventListener('click', () => post({ type: 'refresh' }));

  window.addEventListener('message', (event) => {
    const m = event.data;
    if (m.type === 'state') {
      state.sessions = m.sessions || [];
      state.meta = m.meta || state.meta;
      state.allProjects = !!m.allProjects;
      state.contentHits = m.contentHits || null;
      render();
    } else if (m.type === 'scanning') {
      el.status.classList.toggle('hidden', !m.value);
      if (m.value) el.status.textContent = '읽는 중…';
    } else if (m.type === 'progress') {
      el.status.classList.remove('hidden');
      el.status.textContent = '세션 분석 중… ' + m.done + '/' + m.total;
    } else if (m.type === 'error') {
      el.status.classList.remove('hidden');
      el.status.textContent = '오류: ' + m.message;
    }
  });

  post({ type: 'ready' });
})();
