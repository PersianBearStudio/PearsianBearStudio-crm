/**
 * Minimal typed pub/sub store (ARCHITECTURE.md §5).
 *
 * get/set/subscribe only - no framework, no re-render loop. Page scripts
 * subscribe and patch their own region; they never re-render the world.
 */
export interface Store<T> {
  get(): T;
  set(next: T | ((current: T) => T)): void;
  subscribe(listener: (state: T) => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<(state: T) => void>();

  return {
    get(): T {
      return state;
    },
    set(next: T | ((current: T) => T)): void {
      state = typeof next === 'function' ? (next as (current: T) => T)(state) : next;
      for (const listener of listeners) listener(state);
    },
    subscribe(listener: (state: T) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
