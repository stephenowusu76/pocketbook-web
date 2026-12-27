import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SHA256, sha256OfBlob } from "../../src/engine/sha256";

const reference = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

describe("SHA256", () => {
  it("matches the standard test vectors", () => {
    const hex = (text: string) => new SHA256().update(new TextEncoder().encode(text)).digest();
    expect(hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("matches Node's SHA-256 at every length around the block boundaries", () => {
    for (let length = 0; length <= 200; length++) {
      const data = randomBytes(length);
      expect(new SHA256().update(data).digest(), String(length)).toBe(reference(data));
    }
  });

  it("gives the same answer however the input is split", () => {
    const data = randomBytes(10_000);
    for (const piece of [1, 7, 63, 64, 65, 1000, 4096]) {
      const hash = new SHA256();
      for (let at = 0; at < data.length; at += piece) hash.update(data.subarray(at, at + piece));
      expect(hash.digest(), String(piece)).toBe(reference(data));
    }
  });

  it("hashes a Blob in slices", async () => {
    const data = randomBytes(3 * 1024 * 1024 + 17);
    expect(await sha256OfBlob(new Blob([data]))).toBe(reference(data));
    expect(await sha256OfBlob(new Blob([data]), 1000)).toBe(reference(data));
  });
});
