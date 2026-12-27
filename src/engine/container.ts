// Reads META-INF/: finds the package document and refuses DRM-protected books. Port of the native
// app's EPUBCore/Parsing/Container.swift.

import { EPUBError } from "./errors";
import { normalizePath } from "./href";
import { parseXMLBytes } from "./xml";
import type { ZipArchive } from "./zip";

const CONTAINER_PATH = "META-INF/container.xml";

/**
 * Path of the package document (.opf) inside the archive. Uses META-INF/container.xml as the spec
 * requires; if that's missing or broken, falls back to the first .opf file in the archive, since
 * many readers tolerate that.
 */
export async function findPackagePath(archive: ZipArchive): Promise<string> {
  if (archive.has(CONTAINER_PATH)) {
    const root = parseXMLBytes(await archive.read(CONTAINER_PATH), CONTAINER_PATH);
    const rootfiles = root.descendants("rootfile");
    const preferred = rootfiles.find((r) => r.attr("media-type") === "application/oebps-package+xml") ?? rootfiles[0];
    const fullPath = preferred?.attr("full-path");
    const path = fullPath !== undefined ? normalizePath(fullPath) : null;
    if (path && archive.has(path)) return path;
  }
  const opf = archive.entries.find((entry) => entry.path.toLowerCase().endsWith(".opf"));
  if (opf) return opf.path;
  throw new EPUBError("missingPackageDocument");
}

/** Font obfuscation algorithms. These "encrypt" embedded fonts with a key derived from the book's
 *  identifier: licensing hygiene, not DRM, and the book is still readable. */
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

/** Throws `drmProtected` if the book uses real encryption (Adobe ADEPT, Apple FairPlay, …). */
export async function ensureNotDRMProtected(archive: ZipArchive): Promise<void> {
  // Apple FairPlay books carry sinf.xml; Adobe ADEPT books carry rights.xml + encryption.xml.
  if (archive.has("META-INF/sinf.xml")) throw new EPUBError("drmProtected");

  const encryptionPath = "META-INF/encryption.xml";
  if (!archive.has(encryptionPath)) return;
  let methods;
  try {
    methods = parseXMLBytes(await archive.read(encryptionPath), encryptionPath).descendants("EncryptionMethod");
  } catch {
    // Unreadable encryption manifest: assume the worst.
    throw new EPUBError("drmProtected");
  }
  for (const method of methods) {
    if (!FONT_OBFUSCATION.has(method.attr("Algorithm") ?? "")) throw new EPUBError("drmProtected");
  }
}
