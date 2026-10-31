/**
 * Текстовый движок: применяет токены клавиш к строке.
 * Системные токены: space, backspace, enter, lang, clear.
 * Любой другой токен — строка для вставки (буква, знак или слово-макрос).
 */

const SYSTEM = new Set(['space', 'backspace', 'enter', 'lang', 'clear']);

export class TextEngine {
  constructor(text = '') {
    this.text = String(text);
    this.history = []; // для будущего undo/статистики
  }

  setText(text) {
    this.text = String(text);
  }

  /**
   * @param {string[]} tokens
   * @param {{now?: number}} ctx
   * @returns {{changed: boolean, events: Array<{token: string, type: string}>}}
   */
  apply(tokens, ctx = {}) {
    const events = [];
    let changed = false;
    for (const token of tokens || []) {
      if (token === 'lang') {
        events.push({ token, type: 'lang' });
        continue;
      }
      if (token === 'space') {
        this.text += ' ';
        events.push({ token, type: 'insert', text: ' ' });
        changed = true;
        continue;
      }
      if (token === 'enter') {
        this.text += '\n';
        events.push({ token, type: 'insert', text: '\n' });
        changed = true;
        continue;
      }
      if (token === 'backspace') {
        if (this.text.length > 0) {
          this.text = this.text.slice(0, -1);
          events.push({ token, type: 'delete', text: '' });
          changed = true;
        } else {
          events.push({ token, type: 'noop' });
        }
        continue;
      }
      if (token === 'clear') {
        this.text = '';
        events.push({ token, type: 'clear' });
        changed = true;
        continue;
      }
      if (SYSTEM.has(token)) {
        events.push({ token, type: 'unknown' });
        continue;
      }
      // Обычный текст / макрос-слово.
      this.text += token;
      events.push({ token, type: 'insert', text: token, macro: token.length > 1 });
      changed = true;
    }
    if (changed) this.history.push({ at: ctx.now ?? Date.now(), text: this.text });
    return { changed, events };
  }

  /** Статистика для панели: символы, слова, скорость. */
  stats() {
    const chars = this.text.length;
    const words = this.text.trim() ? this.text.trim().split(/\s+/).length : 0;
    return { chars, words };
  }
}
