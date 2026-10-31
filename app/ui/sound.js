/**
 * Звук нажатий: короткие синтезированные щелчки через Web Audio API
 * (без внешних файлов и сети). Нужен, чтобы на слух понимать,
 * сработала клавиша или нет.
 *
 * Пресеты: typewriter (печатная машинка), mechanical (механическая
 * клавиатура), soft (мягкий клик). Отдельный низкий звук — «мимо»
 * (тап распознан, но клавиша не найдена / клавиатура не на месте).
 */

export class ClickSound {
  constructor() {
    this.ctx = null;
    this.noise = null;
    this.enabled = true;
    this.volume = 0.6;
    this.preset = 'typewriter';
    this.missEnabled = true;
    this.lastAt = 0;
  }

  #ensureCtx() {
    if (this.ctx) return this.ctx;
    const Ctx = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
    if (!Ctx) return null;
    try {
      this.ctx = new Ctx();
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  /** Вызывать из пользовательского жеста (клик/кнопка) — политика autoplay. */
  resume() {
    const ctx = this.#ensureCtx();
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
    return Boolean(ctx);
  }

  setEnabled(value) {
    this.enabled = Boolean(value);
    if (this.enabled) this.resume();
  }

  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value) || 0));
  }

  setPreset(name) {
    this.preset = ['typewriter', 'mechanical', 'soft'].includes(name) ? name : 'typewriter';
  }

  setMissEnabled(value) {
    this.missEnabled = Boolean(value);
  }

  #noiseBuffer(ctx) {
    if (this.noise && this.noise.sampleRate === ctx.sampleRate) return this.noise;
    const length = Math.max(64, Math.floor(ctx.sampleRate * 0.08));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }

  #click(ctx, { when = 0, dur = 0.03, gain = 0.5, hp = 1400 }) {
    const src = ctx.createBufferSource();
    src.buffer = this.#noiseBuffer(ctx);
    const bq = ctx.createBiquadFilter();
    bq.type = 'highpass';
    bq.frequency.value = hp;
    const g = ctx.createGain();
    const t = ctx.currentTime + when;
    g.gain.setValueAtTime(Math.max(0.0001, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bq);
    bq.connect(g);
    g.connect(ctx.destination);
    src.start(t);
    src.stop(t + dur + 0.01);
  }

  #tone(ctx, { when = 0, freq = 150, dur = 0.05, gain = 0.25, type = 'sine' }) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const g = ctx.createGain();
    const t = ctx.currentTime + when;
    g.gain.setValueAtTime(Math.max(0.0001, gain), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.01);
  }

  /**
   * @param {'key'|'combo'|'miss'} kind
   * @returns {boolean} удалось ли проиграть
   */
  play(kind = 'key') {
    if (!this.enabled) return false;
    if (kind === 'miss' && !this.missEnabled) return false;
    const ctx = this.#ensureCtx();
    if (!ctx) return false;
    const now = ctx.currentTime;
    if (now - this.lastAt < 0.018) return false; // защита от очереди звуков
    this.lastAt = now;
    const v = this.volume;
    if (kind === 'miss') {
      this.#tone(ctx, { freq: 85, dur: 0.1, gain: 0.4 * v, type: 'sine' });
      return true;
    }
    if (kind === 'combo') {
      this.#click(ctx, { dur: 0.025, gain: 0.5 * v, hp: 2600 });
      this.#click(ctx, { when: 0.045, dur: 0.03, gain: 0.35 * v, hp: 1800 });
      return true;
    }
    if (this.preset === 'mechanical') {
      this.#click(ctx, { dur: 0.018, gain: 0.55 * v, hp: 2600 });
      this.#click(ctx, { when: 0.02, dur: 0.012, gain: 0.3 * v, hp: 3800 });
    } else if (this.preset === 'soft') {
      this.#click(ctx, { dur: 0.035, gain: 0.28 * v, hp: 700 });
      this.#tone(ctx, { freq: 180, dur: 0.03, gain: 0.12 * v, type: 'sine' });
    } else {
      this.#click(ctx, { dur: 0.04, gain: 0.5 * v, hp: 1400 });
      this.#tone(ctx, { freq: 150, dur: 0.06, gain: 0.3 * v, type: 'triangle' });
    }
    return true;
  }

  test() {
    this.resume();
    return this.play('key');
  }
}
