/**
 * Панели интерфейса: статусы, строки текста, индикаторы пальцев,
 * последнее нажатие и вспомогательные сообщения.
 * Здесь нет бизнес-логики — только отображение состояния.
 */

import { FINGER_NAMES } from '../engine/geometry.js';
import { tokenLabel, SYSTEM_TOKENS } from '../engine/maps.js';

const FINGER_LABELS = {
  thumb: 'большой',
  index: 'указательный',
  middle: 'средний',
  ring: 'безымянный',
  pinky: 'мизинец',
};

const ROLE_LABELS = { Left: 'левая', Right: 'правая' };

export class Panels {
  constructor(root = document) {
    this.root = root;
    this.el = {
      camera: root.querySelector('#chip-camera'),
      model: root.querySelector('#chip-model'),
      handsChip: root.querySelector('#chip-hands'),
      fps: root.querySelector('#chip-fps'),
      modeChip: root.querySelector('#chip-mode'),
      hands: root.querySelector('#hands-panel'),
      chordCode: root.querySelector('#chord-code'),
      text: root.querySelector('#out'),
      textStats: root.querySelector('#text-stats'),
      lastTokens: root.querySelector('#last-tokens'),
      lastNote: root.querySelector('#last-note'),
      firedCount: root.querySelector('#fired-count'),
      stageHint: root.querySelector('#stage-hint'),
      stage: root.querySelector('#stage'),
      banner: root.querySelector('#banner'),
      bannerTitle: root.querySelector('#banner-title'),
      bannerText: root.querySelector('#banner-text'),
      footStatus: root.querySelector('#foot-status'),
      modeHint: root.querySelector('#mode-hint'),
      lang: root.querySelector('#btn-lang'),
      demoBadge: root.querySelector('#demo-badge'),
    };
    this.fired = 0;
    this._lastText = null;
    this._buildFingers();
  }

  _buildFingers() {
    const frag = document.createDocumentFragment();
    this.fingerEls = { Left: {}, Right: {} };
    for (const role of ['Left', 'Right']) {
      const group = document.createElement('div');
      group.className = 'hand-group';
      const title = document.createElement('div');
      title.className = 'hand-title';
      title.innerHTML = `<span class="hand-badge" data-role="${role}">${role === 'Left' ? 'Л' : 'П'}</span><span>${ROLE_LABELS[role]}</span>`;
      group.appendChild(title);

      for (const f of FINGER_NAMES) {
        const row = document.createElement('div');
        row.className = 'finger-row';
        row.dataset.role = role;
        row.innerHTML = `
          <span class="finger-name">${FINGER_LABELS[f]}</span>
          <span class="finger-val">0.00</span>
          <span class="finger-bar"><i></i></span>
        `;
        group.appendChild(row);
        this.fingerEls[role][f] = {
          row,
          bar: row.querySelector('i'),
          val: row.querySelector('.finger-val'),
        };
      }
      frag.appendChild(group);
    }
    this.el.hands.replaceChildren(frag);
  }

  setChip(el, state, text) {
    if (!el) return;
    el.dataset.state = state;
    const span = el.querySelector('.chip-text');
    if (span && text !== undefined) span.textContent = text;
  }

  setCamera(state, text) {
    const labels = {
      loading: 'камера…',
      ok: 'камера ок',
      denied: 'камера: нет доступа',
      error: 'камера: ошибка',
      off: 'камера выкл',
    };
    this.setChip(this.el.camera, state, text || labels[state] || state);
  }

  setModel(state, text) {
    const labels = {
      loading: 'модель…',
      ok: 'модель ок',
      error: 'модель: ошибка',
    };
    this.setChip(this.el.model, state, text || labels[state] || state);
  }

  setHands(hands, code) {
    const present = [hands?.Left ? 'Л' : null, hands?.Right ? 'П' : null].filter(Boolean);
    const text = present.length ? `руки: ${present.join('+')}` : 'руки: —';
    this.setChip(this.el.handsChip, present.length === 2 ? 'ok' : present.length === 1 ? 'warn' : 'idle', text);

    for (const role of ['Left', 'Right']) {
      const hand = hands?.[role];
      for (const f of FINGER_NAMES) {
        const item = this.fingerEls[role][f];
        const ext = hand ? hand.extension[f] : 0;
        item.bar.style.width = `${Math.min(100, Math.max(0, ext * 100)).toFixed(0)}%`;
        item.val.textContent = hand ? ext.toFixed(2) : '0.00';
        item.row.classList.toggle('on', Boolean(hand && hand.extended[f]));
      }
    }
    if (this.el.chordCode && code) this.el.chordCode.textContent = code;
  }

  setFps(fps) {
    if (this.el.fps) this.el.fps.textContent = `${Math.round(fps)} FPS`;
  }

  setMode(mode) {
    const labels = { qwerty: 'QWERTY', chord: 'АККОРДЫ', grid: 'СЕТКА' };
    if (this.el.modeChip) this.el.modeChip.textContent = labels[mode] || 'QWERTY';
    this.root.querySelectorAll('#mode-switch button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    const calBtn = this.root.querySelector('#btn-calibrate');
    if (calBtn) {
      calBtn.textContent = mode === 'qwerty' ? 'калибровать QWERTY' : mode === 'grid' ? 'калибровать сетку' : 'калибровать';
    }
    if (this.el.modeHint) {
      this.el.modeHint.textContent =
        mode === 'qwerty'
          ? 'QWERTY: руки на столе, клавиши — веерные сектора под пальцами. Тап = нажатие, комбо двух пальцев = одна клавиша. Клавиатура не едет за рукой: после 3 с покоя переезжает.'
          : mode === 'chord'
            ? 'Пальцы согнуты на столе, выпрямляй нужные — аккорд печатается, когда удержан. Между буквами верни руку в «отдых» (все пальцы согнуты).'
            : 'Сетка: наведи палец на клетку и подержи (или тапни). Верхний ряд — пробел/удаление/язык. Кнопка «калибровать сетку» подгоняет её под руки.';
    }
  }

  setLang(lang) {
    if (this.el.lang) this.el.lang.textContent = lang === 'ru' ? 'РУС' : 'ENG';
  }

  setText(text, stats) {
    if (this.el.text && this.el.text.value !== text) {
      this.el.text.value = text;
      this.el.text.scrollTop = this.el.text.scrollHeight;
    }
    if (this.el.textStats && stats) {
      this.el.textStats.textContent = `${stats.chars} симв. · ${stats.words} слов`;
    }
  }

  setLast(tokens, note) {
    if (!this.el.lastTokens) return;
    const isMacro = tokens.some((t) => t.length > 1 && !SYSTEM_TOKENS[t]);
    this.el.lastTokens.textContent = tokens.map((t) => tokenLabel(t)).join('') || '—';
    this.el.lastTokens.classList.toggle('macro', isMacro);
    if (this.el.lastNote) {
      this.el.lastNote.textContent =
        note ||
        (isMacro ? 'макрос: целое слово одним аккордом' : 'аккорд принят');
    }
  }

  bumpFired() {
    this.fired++;
    if (this.el.firedCount) this.el.firedCount.textContent = `${this.fired} нажатий`;
  }

  setFiredCount(n) {
    this.fired = n;
    if (this.el.firedCount) this.el.firedCount.textContent = `${n} нажатий`;
  }

  setDemo(on) {
    if (this.el.stage) this.el.stage.classList.toggle('is-demo', on);
    if (this.el.demoBadge) this.el.demoBadge.hidden = !on;
  }

  showStageHint(title, subtitle) {
    if (!this.el.stageHint) return;
    this.el.stageHint.hidden = false;
    this.el.stageHint.innerHTML = `<div class="hint-card"><b>${title}</b><span>${subtitle}</span></div>`;
  }

  hideStageHint() {
    if (this.el.stageHint) this.el.stageHint.hidden = true;
  }

  showBanner(title, text) {
    if (!this.el.banner) return;
    this.el.banner.hidden = false;
    if (this.el.bannerTitle) this.el.bannerTitle.textContent = title;
    if (this.el.bannerText) this.el.bannerText.textContent = text;
  }

  hideBanner() {
    if (this.el.banner) this.el.banner.hidden = true;
  }

  setFootStatus(text) {
    if (this.el.footStatus) this.el.footStatus.textContent = text;
  }
}
