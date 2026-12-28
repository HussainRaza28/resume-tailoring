/**
 * How the interface talks to the Python backend.
 *
 * In the desktop app, pywebview puts the Python bridge on `window.pywebview.api`.
 * It has one method, `call(command, args)`, which runs the named command and
 * answers `{ ok: value }` or `{ error: { kind, message } }`.
 *
 * Streaming steps pass a channel id. Python pushes events for that id back into
 * the page by calling `window.__tailorEmit(id, event)`.
 *
 * For development and the browser tests, `connectDevBridge` puts the same
 * object in place and sends each call to tests/bridge_server.py, which runs the
 * real backend.
 */

export interface CmdError {
  kind: string;
  message: string;
}

export function isCmdError(e: unknown): e is CmdError {
  return typeof e === "object" && e !== null && "kind" in e && "message" in e;
}

type Reply = { ok: unknown } | { error: CmdError };

declare global {
  interface Window {
    pywebview?: { api: { call: (command: string, args: Record<string, unknown>) => Promise<Reply> } };
    __tailorEmit?: (channel: string, event: unknown) => void;
  }
}

/** Run a backend command. Errors are always thrown as `CmdError`. */
export async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    const api = window.pywebview?.api;
    if (!api) throw { kind: "no_backend", message: "The app's backend is not connected." } satisfies CmdError;
    const reply = await api.call(command, args);
    if ("error" in reply) throw reply.error;
    return reply.ok as T;
  } catch (e) {
    if (isCmdError(e)) throw e;
    throw { kind: "unknown", message: String(e) } satisfies CmdError;
  }
}

// ---------------------------------------------------------------------------
// Event channels for streaming steps
// ---------------------------------------------------------------------------

const listeners = new Map<string, (event: unknown) => void>();
let nextChannel = 1;

window.__tailorEmit = (channel, event) => listeners.get(channel)?.(event);

/** Open a channel for one call's streamed events. Close it when the call is done. */
export function openChannel<E>(onEvent?: (event: E) => void): { id: string; close: () => void } {
  const id = `ch${nextChannel++}`;
  if (onEvent) listeners.set(id, onEvent as (event: unknown) => void);
  return { id, close: () => listeners.delete(id) };
}

/** PDF bytes arrive base64-encoded. */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** What the message of any thrown value is. */
export function errorText(e: unknown): string {
  return isCmdError(e) ? e.message : String(e);
}

/**
 * Stand in for pywebview outside the desktop app. The server answers each call
 * with one JSON object per line: the streamed events, then the reply.
 */
export function connectDevBridge(url: string) {
  window.pywebview = {
    api: {
      call: async (command, args) => {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command, args }) });
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let waiting = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw { kind: "no_backend", message: "The backend closed the connection." } satisfies CmdError;
          waiting += value;
          for (let end = waiting.indexOf("\n"); end !== -1; end = waiting.indexOf("\n")) {
            const line = JSON.parse(waiting.slice(0, end));
            waiting = waiting.slice(end + 1);
            if ("reply" in line) return line.reply;
            window.__tailorEmit?.(line.channel, line.event);
          }
        }
      },
    },
  };
}
