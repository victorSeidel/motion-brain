export const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export const tabStorage = {
  getItem(key: string) {
    try {
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      /* Reconnect after refresh is unavailable without tab storage. */
    }
  },
  removeItem(key: string) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      /* Optional browser storage. */
    }
  },
};
export function message(text: string) {
  const el = $("notice");
  if (el) el.textContent = text;
}
export function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function api(path: string, body?: unknown, token?: string) {
  const r = await fetch("/api/v1" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const result = await r.json();
  if (!r.ok) throw new Error(result.error?.message ?? `HTTP ${r.status}`);
  return result.data;
}
export function action(id: string, fn: () => unknown) {
  $(id).addEventListener("click", () => {
    try {
      Promise.resolve(fn()).catch((e) => message(e.message));
    } catch (e) {
      message((e as Error).message);
    }
  });
}
