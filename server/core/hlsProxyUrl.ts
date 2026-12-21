// ==========================================
// SHARED LOCAL HLS PROXY URL HELPER
// Builds relative `/api/anivault/proxy/hls` URLs for upstream manifests
// requiring custom Referer headers or preferred audio track selection.
// ==========================================

export function buildLocalHlsProxyUrl(
  rawM3u8Url: string,
  referer: string = '',
  preferLang?: string
): string {
  const params = new URLSearchParams({
    url: rawM3u8Url,
  });
  if (referer) params.set('ref', referer);
  if (preferLang) params.set('preferLang', preferLang);
  return `/api/anivault/proxy/hls?${params.toString()}`;
}
