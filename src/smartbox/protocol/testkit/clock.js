// A clock for tests: timers that run only when the test advances time, so that time limits of a second pass in
// no time and every run takes the same course.

export class FakeClock {
  constructor() {
    this.time = 0;
    this._next = 1;
    /** @type {Map<number, { at: number, id: number, fn: Function }>} */
    this._timers = new Map();
    this.setTimeout = (fn, ms = 0) => {
      const id = this._next++;
      this._timers.set(id, { at: this.time + Math.max(0, ms), id, fn });
      return id;
    };
    this.clearTimeout = (id) => { this._timers.delete(id); };
    this.now = () => this.time;
  }

  get pending() {
    return this._timers.size;
  }

  /** Lets promise reactions that are ready run. */
  static async flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }

  /** Runs the earliest timer (the one set first among equals). @returns {boolean} false when there is none */
  step() {
    let first = null;
    for (const timer of this._timers.values()) {
      if (!first || timer.at < first.at || (timer.at === first.at && timer.id < first.id)) first = timer;
    }
    if (!first) return false;
    this._timers.delete(first.id);
    this.time = Math.max(this.time, first.at);
    first.fn();
    return true;
  }

  /** Advances time by `ms`, running every timer that falls due, with promise reactions in between. */
  async advance(ms) {
    const until = this.time + ms;
    for (;;) {
      await FakeClock.flush();
      let first = null;
      for (const timer of this._timers.values()) {
        if (timer.at <= until && (!first || timer.at < first.at || (timer.at === first.at && timer.id < first.id))) first = timer;
      }
      if (!first) break;
      this._timers.delete(first.id);
      this.time = Math.max(this.time, first.at);
      first.fn();
    }
    this.time = until;
    await FakeClock.flush();
  }

  /**
   * Runs timers until `promise` settles, and returns its result or throws its error. Throws when the promise is
   * still open and no timer is left.
   * @template T
   * @param {Promise<T>} promise
   * @returns {Promise<T>}
   */
  async settle(promise) {
    let state = null;
    promise.then((value) => { state = { value }; }, (error) => { state = { error }; });
    for (let guard = 0; guard < 1e6; guard++) {
      await FakeClock.flush();
      if (state) break;
      if (!this.step()) throw new Error('the promise is still open and no timer is left');
    }
    if (!state) throw new Error('the promise did not settle');
    if ('error' in state) throw state.error;
    return state.value;
  }

  /** Runs every timer until none is left (bounded, in case timers keep setting timers). */
  async drain(limit = 100000) {
    for (let i = 0; i < limit; i++) {
      await FakeClock.flush();
      if (!this.step()) return;
    }
    throw new Error('timers did not run dry');
  }
}
