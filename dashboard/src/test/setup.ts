import "@testing-library/jest-dom";

// jsdom no tiene scrollIntoView
if (!Element.prototype.scrollIntoView) {
  (Element.prototype as unknown as Record<string, unknown>).scrollIntoView = () => {};
}

// recharts necesita ResizeObserver en jsdom
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

interface MockEventSource {
  dispatch: (type: string, data: unknown) => void;
}

const eventSourceInstances: MockEventSource[] = [];
(globalThis as unknown as { __eventSources: MockEventSource[] }).__eventSources =
  eventSourceInstances;

globalThis.EventSource = class {
  url: string;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private listeners: Record<string, ((e: MessageEvent) => void)[]> = {};
  constructor(url: string) {
    this.url = url;
    eventSourceInstances.push(this);
    setTimeout(() => this.onopen?.(new Event("open")), 0);
  }
  addEventListener(type: string, cb: (e: MessageEvent) => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), cb];
  }
  removeEventListener() {}
  close() {}
  dispatch(type: string, data: unknown) {
    const ev = new MessageEvent(type, { data: JSON.stringify(data) });
    (this.listeners[type] ?? []).forEach((cb) => cb(ev));
    if (type === "event") this.onmessage?.(ev);
  }
} as unknown as typeof EventSource;

// Node 26 can expose a jsdom without localStorage; provide an in-memory
// implementation so language persistence and other UI state can be tested.
if (typeof window !== "undefined" && !window.localStorage) {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    value: {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, String(value)),
    },
    configurable: true,
  });
}
