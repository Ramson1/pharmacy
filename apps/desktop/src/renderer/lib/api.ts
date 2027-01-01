import type { RpcMethod, RpcParams, RpcResult, RpcResponse } from '../../shared/rpc';

interface Bridge {
  rpc: (method: string, params?: unknown) => Promise<RpcResponse>;
  onEvent: (listener: (name: string, payload: unknown) => void) => () => void;
  notify: (title: string, body: string) => Promise<void>;
  platform: string;
}

declare global {
  interface Window {
    vitarx: Bridge;
  }
}

/** Typed call into the main process. Throws Error(message) when main rejects. */
export async function rpc<M extends RpcMethod>(method: M, ...args: RpcParams<M> extends undefined ? [] : [RpcParams<M>]): Promise<RpcResult<M>> {
  const params = args[0];
  const res = await window.vitarx.rpc(method, params);
  if (!res.ok) throw new Error(res.error || 'Something went wrong.');
  return res.data as RpcResult<M>;
}

export function onEvent(listener: (name: string, payload: unknown) => void): () => void {
  return window.vitarx.onEvent(listener);
}

export const api = { rpc, onEvent };
