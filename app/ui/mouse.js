/** WebSocket-мост к локальному серверу мыши (scripts/mouse_server.py). */

export class MouseBridge {
  constructor(url = 'ws://127.0.0.1:8767') {
    this.url = url;
    this.ws = null;
    this.want = false;
    this.status = 'выкл';
    this.onStatus = null;
    this.retryTimer = 0;
  }

  #set(status) {
    this.status = status;
    if (this.onStatus) this.onStatus(status);
  }

  connect() {
    this.want = true;
    this.#open();
  }

  #open() {
    if (!this.want) return;
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      this.#set('нет сервера');
      this.#retry();
      return;
    }
    this.ws.onopen = () => this.#set('подключено');
    this.ws.onclose = () => {
      this.#set('нет сервера');
      this.#retry();
    };
    this.ws.onerror = () => this.#set('нет сервера');
  }

  #retry() {
    if (!this.want || this.connected) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.want && !this.connected) this.#open();
    }, 2000);
  }

  get connected() {
    return Boolean(this.ws) && this.ws.readyState === 1;
  }

  send(payload) {
    if (this.connected) this.ws.send(JSON.stringify(payload));
  }

  close() {
    this.want = false;
    clearTimeout(this.retryTimer);
    this.#set('выкл');
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
    }
    this.ws = null;
  }
}
