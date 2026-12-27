// Media types by file extension, for serving archive entries. Same table as the native app's
// EPUBCore/Parsing/MediaTypes.swift.

const byExtension: Record<string, string> = {
  xhtml: "application/xhtml+xml",
  xht: "application/xhtml+xml",
  html: "application/xhtml+xml",
  htm: "application/xhtml+xml",
  xml: "application/xml",
  opf: "application/oebps-package+xml",
  ncx: "application/x-dtbncx+xml",
  css: "text/css",
  js: "text/javascript",
  svg: "image/svg+xml",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  smil: "application/smil+xml",
  txt: "text/plain",
};

export function guessMediaType(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  return byExtension[ext] ?? "application/octet-stream";
}

export function isMarkup(mediaType: string): boolean {
  return mediaType === "application/xhtml+xml" || mediaType === "text/html" || mediaType === "image/svg+xml";
}
