'use strict';
// 사용자가 붙인 메타(핀·이름·색상·이모지·그룹·보관)를 globalState에 저장한다.
// globalState는 로컬 저장소이고 setKeysForSync를 부르지 않으므로 클라우드로 동기화되지 않는다.

const KEYS = {
  pins: 'claudeSessions.pins',
  names: 'claudeSessions.names',
  colors: 'claudeSessions.colors',
  emojis: 'claudeSessions.emojis',
  groups: 'claudeSessions.groups',
  archive: 'claudeSessions.archive',
  groupOrder: 'claudeSessions.groupOrder',
  collapsed: 'claudeSessions.collapsed',
};

class Store {
  constructor(memento) {
    this.memento = memento;
  }

  _get(key, fallback) {
    return this.memento.get(key, fallback);
  }

  async _set(key, value) {
    await this.memento.update(key, value);
  }

  // --- 집합형 (핀, 보관) ---
  list(key) {
    return this._get(KEYS[key], []);
  }

  has(key, id) {
    return this.list(key).includes(id);
  }

  async toggle(key, id) {
    const cur = this.list(key);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    await this._set(KEYS[key], next);
    return next.includes(id);
  }

  async remove(key, id) {
    await this._set(KEYS[key], this.list(key).filter((x) => x !== id));
  }

  // --- 사전형 (이름, 색상, 이모지, 그룹) ---
  map(key) {
    return this._get(KEYS[key], {});
  }

  get(key, id) {
    return this.map(key)[id];
  }

  async set(key, id, value) {
    const next = { ...this.map(key) };
    if (value === undefined || value === null || value === '') delete next[id];
    else next[id] = value;
    await this._set(KEYS[key], next);
  }

  // --- 그룹 순서 ---
  groupOrder() {
    return this._get(KEYS.groupOrder, []);
  }

  async setGroupOrder(names) {
    await this._set(KEYS.groupOrder, names);
  }

  /** 그룹 목록 — 실제 사용 중인 것 + 비어 있어도 유지되는 것 */
  groupNames() {
    const used = new Set(Object.values(this.map('groups')).filter(Boolean));
    const ordered = this.groupOrder().filter((g) => g);
    const out = [];
    for (const g of ordered) if (!out.includes(g)) out.push(g);
    for (const g of [...used].sort((a, b) => a.localeCompare(b, 'ko'))) {
      if (!out.includes(g)) out.push(g);
    }
    return out;
  }

  async addGroup(name) {
    const n = String(name || '').trim();
    if (!n) return false;
    const order = this.groupOrder();
    if (order.includes(n)) return false;
    await this.setGroupOrder([...order, n]);
    return true;
  }

  async renameGroup(from, to) {
    const target = String(to || '').trim();
    if (!target || target === from) return;
    const groups = { ...this.map('groups') };
    for (const [id, g] of Object.entries(groups)) if (g === from) groups[id] = target;
    await this._set(KEYS.groups, groups);
    const order = this.groupOrder().map((g) => (g === from ? target : g));
    await this.setGroupOrder([...new Set(order)]);
  }

  async deleteGroup(name) {
    const groups = { ...this.map('groups') };
    for (const [id, g] of Object.entries(groups)) if (g === name) delete groups[id];
    await this._set(KEYS.groups, groups);
    await this.setGroupOrder(this.groupOrder().filter((g) => g !== name));
  }

  // --- 접힘 상태 ---
  // 보관은 "치워두는" 게 목적이므로 기본값이 접힘이다.
  collapsed() {
    return this._get(KEYS.collapsed, ['archived']);
  }

  async setCollapsed(keys) {
    await this._set(KEYS.collapsed, keys);
  }

  /** 세션이 사라졌을 때 관련 메타를 전부 정리 */
  async forget(id) {
    await this.remove('pins', id);
    await this.remove('archive', id);
    for (const k of ['names', 'colors', 'emojis', 'groups']) await this.set(k, id, undefined);
  }

  /** 웹뷰로 넘길 전체 스냅샷 */
  snapshot() {
    return {
      pins: this.list('pins'),
      archive: this.list('archive'),
      names: this.map('names'),
      colors: this.map('colors'),
      emojis: this.map('emojis'),
      groups: this.map('groups'),
      groupNames: this.groupNames(),
      collapsed: this.collapsed(),
    };
  }
}

module.exports = { Store, KEYS };
