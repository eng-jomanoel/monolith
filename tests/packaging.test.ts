import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(import.meta.dirname, "..", file), "utf8");
const desktop = JSON.parse(read("src-tauri/tauri.conf.json"));
const android = read("mobile/android/app/build.gradle");

it("ships matching product versions in both apps and their lockfiles", () => {
  const version = JSON.parse(read("package.json")).version;
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(desktop.version).toBe(version);
  expect(android.match(/versionName\s+"([^"]+)"/)?.[1]).toBe(version);
  for (const prefix of ["", "mobile/"]) {
    const lock = JSON.parse(read(prefix + "package-lock.json"));
    expect(JSON.parse(read(prefix + "package.json")).version).toBe(version);
    expect(lock.version).toBe(version);
    expect(lock.packages[""].version).toBe(version);
  }
  for (const file of ["Cargo.toml", "Cargo.lock"]) {
    const crate = read("src-tauri/" + file);
    expect(crate.match(/name = "ufpi-study-tracker"\s+version = "([^"]+)"/)?.[1]).toBe(version);
  }
  if (process.env.GITHUB_REF_TYPE === "tag") {
    expect(process.env.GITHUB_REF_NAME).toMatch(new RegExp("^v" + version.replaceAll(".", "\\.") + "(-[0-9A-Za-z.-]+)?$"));
  }
});

it("preserves the previous install identities, database name and Android upgrade floor", () => {
  expect(desktop.identifier).toBe("br.ufpi.study-tracker");
  expect(desktop.productName).toBe("UFPI 2027.1 Study Tracker");
  expect(desktop.plugins.sql.preload).toContain("sqlite:study_tracker.db");
  expect(android).toContain('applicationId "br.ufpi.monolith.a36"');
  expect(Number(android.match(/versionCode\s+(\d+)/)?.[1])).toBeGreaterThan(4);
});

it("keeps preview storage and camera authority separate from existing installs", () => {
  expect(android).toMatch(/preview\s*\{[^}]*applicationIdSuffix "\.preview"/);
  expect(read("mobile/android/app/src/preview/res/values/strings.xml")).toContain("Monolith A36 Preview");
  expect(read("mobile/android/app/src/main/AndroidManifest.xml")).toContain('\x24{applicationId}.fileprovider');
  expect(read("mobile/android/app/src/main/java/br/ufpi/monolith/a36/MainActivity.java"))
    .toContain('getPackageName() + ".fileprovider"');
});
