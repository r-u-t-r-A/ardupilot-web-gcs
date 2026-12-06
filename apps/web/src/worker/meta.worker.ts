/// <reference lib="webworker" />
/**
 * Fetches, caches and parses ArduPilot parameter documentation off the UI thread
 * (the XML is 2-3 MB). Versioned files are immutable: served from cache when present.
 * The "latest" file is fetched fresh when online, from cache when offline.
 */
import { gunzipToText, parsePdefXml, type MetaSource, type ParamMetaMap } from '@gcs/param-meta';

export type MetaRequest = { sources: MetaSource[] };
export type MetaResponse = { ok: true; meta: ParamMetaMap; label: string } | { ok: false; error: string };

const CACHE = 'gcs-param-meta-v1';

async function load(src: MetaSource): Promise<ParamMetaMap> {
  const cache = 'caches' in self ? await caches.open(CACHE) : undefined;
  let resp = src.immutable ? await cache?.match(src.url) : undefined;
  if (!resp) {
    try {
      resp = await fetch(src.url);
      if (resp.ok) await cache?.put(src.url, resp.clone());
    } catch {
      resp = await cache?.match(src.url); // offline: use whatever we have
    }
  }
  if (!resp?.ok) throw new Error(`${src.url}: ${resp ? resp.status : 'unreachable'}`);
  const buf = await resp.arrayBuffer();
  const text = src.gzip ? await gunzipToText(buf) : new TextDecoder().decode(buf);
  const meta = parsePdefXml(text);
  if (Object.keys(meta).length === 0) throw new Error(`${src.url}: no parameters in file`);
  return meta;
}

self.onmessage = async (ev: MessageEvent<MetaRequest>) => {
  const errors: string[] = [];
  for (const src of ev.data.sources) {
    try {
      const meta = await load(src);
      self.postMessage({ ok: true, meta, label: src.label } satisfies MetaResponse);
      return;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  self.postMessage({ ok: false, error: errors.join('; ') || 'no documentation source for this vehicle' } satisfies MetaResponse);
};
