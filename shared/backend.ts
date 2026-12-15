export const BACKEND_ORIGIN = "https://web-cenj.pages.dev";

// EdgeOne Edge Functions 限制请求体大小，且不支持 PROPFIND 等 WebDAV 方法。
export function storageOrigin(origin: string): string {
  const { hostname } = new URL(origin);
  return /\.edgeone\.(dev|cool|run)$/.test(hostname) ? BACKEND_ORIGIN : origin;
}
