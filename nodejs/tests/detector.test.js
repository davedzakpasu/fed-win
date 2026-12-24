/**
 * @file tests/detector.test.js
 * Tests for the Node.js File Encoding Detector implementation.
 *
 * Run with:
 *   npm test
 */

// vitest globals (describe, it, expect, beforeAll, afterAll) are auto-injected
import { spawnSync } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, relative } from "path";
import { fileURLToPath } from "url";

import { detectFile } from "../lib/detector.js";
import { exportCsv, exportJson } from "../lib/exporter.js";
import { collectFiles } from "../lib/scanner.js";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

let tmpDir;

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "fed-test-"));
});

afterAll(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// detectFile tests
// ---------------------------------------------------------------------------

describe("detectFile", () => {
  it("detects UTF-8", async () => {
    const f = join(tmpDir, "utf8.txt");
    await writeFile(f, "Hello world — こんにちは", "utf-8");
    const r = await detectFile(f);
    expect(r.error).toBeNull();
    expect(r.encoding).toMatch(/UTF/i);
    expect(r.sizeBytes).toBeGreaterThan(0);
  });

  it("detects ASCII", async () => {
    const f = join(tmpDir, "ascii.txt");
    await writeFile(f, Buffer.from("Plain ASCII only."));
    const r = await detectFile(f);
    expect(r.error).toBeNull();
    expect(r.encoding).toBe("ASCII");
  });

  it("detects ASCII in source files and leaves ISO-2022-JP alone", async () => {
    const f = join(tmpDir, "ascii.json");
    const lines = Array.from({ length: 60 }, (_, i) => `"the-option-${i}": "a description of the thing"`);
    await writeFile(f, `{${lines.join(",\n")}}`);
    expect((await detectFile(f)).encoding).toBe("ASCII");

    await writeFile(f, Buffer.from("1b2442244224241b2842", "hex"));
    expect((await detectFile(f)).encoding).toBe("ISO-2022-JP");
  });

  it("handles empty files", async () => {
    const f = join(tmpDir, "empty.txt");
    await writeFile(f, Buffer.alloc(0));
    const r = await detectFile(f);
    expect(r.error).toBeNull();
    expect(r.encoding).toBe("EMPTY");
    expect(r.sizeBytes).toBe(0);
  });

  it("handles non-existent files gracefully", async () => {
    const r = await detectFile(join(tmpDir, "ghost.txt"));
    expect(r.error).not.toBeNull();
    expect(r.encoding).toBeNull();
  });

  it("detects ISO-8859-1", async () => {
    const f = join(tmpDir, "latin1.txt");
    await writeFile(f, Buffer.from("Le café est très bon, déjà vu, élève à Noël", "latin1"));
    const r = await detectFile(f);
    expect(r.error).toBeNull();
    expect(r.encoding).toBe("ISO-8859-1");
  });

  it.each(["é", "€", "😀"])("detects UTF-8 when %s is split at the 64 KB limit", async (char) => {
    const encoded = Buffer.from(char, "utf-8");
    for (let inside = 1; inside < encoded.length; inside++) {
      const f = join(tmpDir, `split_${encoded.length}_${inside}.txt`);
      await writeFile(f, Buffer.concat([Buffer.alloc(65_536 - inside, "a"), encoded, Buffer.from(" tail")]));
      const r = await detectFile(f);
      expect(r.encoding).toBe("UTF-8");
      expect(r.confidence).toBeGreaterThanOrEqual(0.8);
    }
  });

  const utf16be = (text) => Buffer.from(text, "utf16le").swap16();

  it.each(["Hi", "Déjà vu, line one\r\n\tline two", "x".repeat(70_000)])(
    "detects UTF-16 without a BOM (%#)",
    async (text) => {
      const f = join(tmpDir, "utf16.txt");
      await writeFile(f, Buffer.from(text, "utf16le"));
      expect((await detectFile(f)).encoding).toBe("UTF-16LE");
      await writeFile(f, utf16be(text));
      expect((await detectFile(f)).encoding).toBe("UTF-16BE");
    },
  );

  it.each(["LE", "BE"])("detects UTF-32%s without a BOM", async (order) => {
    const chars = [..."Déjà vu, line one\n😀"];
    const data = Buffer.alloc(chars.length * 4);
    chars.forEach((c, i) => data[`writeUInt32${order}`](c.codePointAt(0), i * 4));
    const f = join(tmpDir, "utf32.txt");
    await writeFile(f, data);
    expect((await detectFile(f)).encoding).toBe(`UTF-32${order}`);
  });

  it("detects UTF-16 with a BOM", async () => {
    const f = join(tmpDir, "utf16bom.txt");
    await writeFile(f, Buffer.from("\ufeffHello world", "utf16le"));
    expect((await detectFile(f)).encoding).toBe("UTF-16LE");
    await writeFile(f, utf16be("\ufeffHello world"));
    expect((await detectFile(f)).encoding).toBe("UTF-16BE");
  });

  it.each([
    ["ASCII text", "Hello world"],
    ["accents", "Déjà vu"],
    ["a character across the sample limit", "a".repeat(65_532) + "é tail"],
    ["nothing else", ""],
  ])("reports UTF-8 with a BOM and %s as UTF-8-BOM", async (_name, text) => {
    const f = join(tmpDir, "utf8bom.txt");
    await writeFile(f, "\ufeff" + text);
    expect(await detectFile(f)).toMatchObject({ encoding: "UTF-8-BOM", confidence: 1 });
    await writeFile(f, text + "é");
    expect((await detectFile(f)).encoding).toBe("UTF-8");
  });

  it("does not report invalid UTF-8 after a BOM as UTF-8-BOM", async () => {
    const f = join(tmpDir, "badbom.txt");
    await writeFile(f, Buffer.from("efbbbf636166e920626f6e", "hex"));
    expect((await detectFile(f)).encoding).not.toBe("UTF-8-BOM");
  });

  it.each([
    ["all byte values", Buffer.from(Array.from({ length: 2048 }, (_, i) => i % 256))],
    ["a PNG header", Buffer.from("89504e470d0a1a0a0000000d4948445200000100", "hex")],
    ["small 16-bit integers", Buffer.from(Array.from({ length: 398 }, (_, i) => (i % 2 ? 0 : (i / 2 + 1) % 32)))],
    ["only zeros", Buffer.alloc(100)],
  ])("reports %s as UNKNOWN", async (_name, data) => {
    const f = join(tmpDir, "data.bin");
    await writeFile(f, data);
    const r = await detectFile(f);
    expect(r).toMatchObject({ encoding: "UNKNOWN", confidence: null, error: null });
  });

  it("returns confidence between 0 and 1", async () => {
    const f = join(tmpDir, "conf_check.txt");
    await writeFile(f, "Some content to check confidence.", "utf-8");
    const r = await detectFile(f);
    if (r.confidence !== null) {
      expect(r.confidence).toBeGreaterThanOrEqual(0);
      expect(r.confidence).toBeLessThanOrEqual(1);
    }
  });
});

// ---------------------------------------------------------------------------
// collectFiles tests
// ---------------------------------------------------------------------------

describe("collectFiles", () => {
  let scanRoot;

  beforeAll(async () => {
    scanRoot = join(tmpDir, "scan");
    await mkdir(scanRoot, { recursive: true });
    await writeFile(join(scanRoot, "a.txt"), "a");
    await writeFile(join(scanRoot, "b.csv"), "b");
    await mkdir(join(scanRoot, "sub"), { recursive: true });
    await writeFile(join(scanRoot, "sub", "c.txt"), "c");
    await writeFile(join(scanRoot, ".hidden"), "h");
    await mkdir(join(scanRoot, "node_modules"), { recursive: true });
    await writeFile(join(scanRoot, "node_modules", "pkg.js"), "pkg");
  });

  it("does flat scan by default", async () => {
    const files = await collectFiles(scanRoot);
    const names = files.map((f) => relative(scanRoot, f));
    expect(names).toContain("a.txt");
    expect(names).toContain("b.csv");
    expect(names).not.toContain(join("sub", "c.txt"));
  });

  it("scans recursively when enabled", async () => {
    const files = await collectFiles(scanRoot, { recursive: true });
    const names = files.map((f) => relative(scanRoot, f));
    expect(names).toContain("a.txt");
    // sub/c.txt or sub\c.txt depending on OS
    expect(names.some((n) => n.includes("c.txt"))).toBe(true);
  });

  it("excludes hidden files by default", async () => {
    const files = await collectFiles(scanRoot);
    const names = files.map((f) => relative(scanRoot, f));
    expect(names).not.toContain(".hidden");
  });

  it("includes hidden files when enabled", async () => {
    const files = await collectFiles(scanRoot, { includeHidden: true });
    const names = files.map((f) => relative(scanRoot, f));
    expect(names).toContain(".hidden");
  });

  it("filters by extension", async () => {
    const files = await collectFiles(scanRoot, { extensions: [".txt"] });
    expect(files.every((f) => f.endsWith(".txt"))).toBe(true);
  });

  it("excludes node_modules", async () => {
    const files = await collectFiles(scanRoot, { recursive: true });
    expect(files.every((f) => !f.includes("node_modules"))).toBe(true);
  });

  it("includes default exclusions when hidden files are enabled", async () => {
    const root = join(tmpDir, "excluded");
    const names = [join(".git", "config"), "Thumbs.db", "mod.pyc", join("node_modules", "pkg.js")];
    for (const name of names) {
      await mkdir(join(root, name, ".."), { recursive: true });
      await writeFile(join(root, name), "x");
    }

    expect(await collectFiles(root, { recursive: true })).toEqual([]);
    const files = await collectFiles(root, { recursive: true, includeHidden: true });
    expect(files.map((f) => relative(root, f)).sort()).toEqual(names.sort());
  });
});

// ---------------------------------------------------------------------------
// CLI option validation tests
// ---------------------------------------------------------------------------

describe("CLI numeric options", () => {
  const cli = fileURLToPath(new URL("../bin/detect.js", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, tmpDir, ...args], { encoding: "utf-8" });

  it.each([
    ["--concurrency", "foo"],
    ["--concurrency", "0"],
    ["--min-size", "10abc"],
    ["--max-size", "-5"],
  ])("rejects %s %s with exit code 1", (flag, value) => {
    const r = run(`${flag}=${value}`);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Must be a whole number");
  });

  it("accepts valid numbers", () => {
    expect(run("--concurrency", "2", "--min-size", "0", "--max-size", "1000").status).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// exporter tests
// ---------------------------------------------------------------------------

describe("exportCsv", () => {
  it("writes a CSV with correct headers and data", async () => {
    const outPath = join(tmpDir, "out.csv");
    const results = [
      {
        path: join(tmpDir, "a.txt"),
        encoding: "UTF-8",
        confidence: 0.99,
        sizeBytes: 100,
        error: null,
      },
      {
        path: join(tmpDir, "b.txt"),
        encoding: "ISO-8859-1",
        confidence: 0.87,
        sizeBytes: 200,
        error: null,
      },
      {
        path: join(tmpDir, "c.bin"),
        encoding: null,
        confidence: null,
        sizeBytes: 0,
        error: "Permission denied",
      },
    ];
    await exportCsv(results, outPath, tmpDir);

    const { readFile } = await import("fs/promises");
    const content = await readFile(outPath, "utf-8");
    expect(content).toContain("path,encoding,confidence,size_bytes,error");
    expect(content).toContain("UTF-8");
    expect(content).toContain("Permission denied");
  });
});

describe("exportJson", () => {
  it("writes valid JSON with correct fields", async () => {
    const outPath = join(tmpDir, "out.json");
    const results = [
      {
        path: join(tmpDir, "a.txt"),
        encoding: "UTF-8",
        confidence: 0.99,
        sizeBytes: 100,
        error: null,
      },
    ];
    await exportJson(results, outPath, tmpDir);

    const { readFile } = await import("fs/promises");
    const data = JSON.parse(await readFile(outPath, "utf-8"));
    expect(Array.isArray(data)).toBe(true);
    expect(data[0].encoding).toBe("UTF-8");
    expect(data[0].confidence).toBe(0.99);
    expect(data[0].error).toBeNull();
  });
});
