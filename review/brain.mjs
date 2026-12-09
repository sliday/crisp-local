import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import cp from "node:child_process";
import {audioManifest,audioMarkdown,storeAudio,verifiedAudio,restoreAudio,SLUG} from "./media.mjs";
import {
  sha,
  load,
  sourceMetaHash,
  write,
  stage,
  requestID,
} from "./review.mjs";
const read = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
let root = path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "Crisp Private Brain",
  ),
  database = path.join(root, "db");
// Import is append-only: immutable request id plus slug, never force or supply a revision.
export function verifyHandoff(dir) {
  const m = read(dir, "handoff.json"),
    { meta } = load(dir),
    page = fs.readFileSync(path.join(dir, "gbrain.md"), "utf8"),
    slug = `meetings/crisp/${new Date(meta.createdAt).toISOString().slice(0, 10)}-${sha(meta.id).slice(0, 24)}`;
  if (
    m.version !== 1 ||
    m.contentOrigin !== "tool_output" ||
    m.slug !== slug ||
    m.sha256 !== sha(page) ||
    sourceMetaHash(meta) !== m.inputs?.session ||
    sha(fs.readFileSync(path.join(dir, "transcript.json"))) !==
      m.inputs?.transcript ||
    m.requestId !== requestID(slug, m.sha256)
  )
    throw Error("Stale or corrupt handoff. Run review/process again.");
  const audio=audioManifest(dir,meta);
  if(JSON.stringify(m.audio)!==JSON.stringify(audio)||!page.includes(audioMarkdown(slug,audio)))throw Error('Missing, changed or unstaged audio. Re-run review/process; no attachment will be silently dropped.');
  return { m, page };
}
function rejectLink(p) {
  if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink())
    throw Error("Refusing symlinked private brain path");
}
function configOK() {
  for (const p of [
    root,
    path.join(root, ".gbrain"),
    path.join(root, ".gbrain", "config.json"),
    database, path.join(root,"objects"), path.join(root,"audio-index"), path.join(root,"audio-dedup"),
  ])
    rejectLink(p);
  const c = read(root, ".gbrain/config.json");
  if (
    c.engine !== "pglite" ||
    c.database_path !== database ||
    c.embedding_disabled !== true ||
    (c.storage!==undefined && (!c.storage || c.storage.backend!=="local" || c.storage.localPath!==path.join(root,"objects") || c.storage.bucket!=="crisp-private" || Object.keys(c.storage).sort().join(",")!=="backend,bucket,localPath")) ||
    Object.keys(c).some(
      (k) =>
        ![
          "storage",
          "engine",
          "database_path",
          "embedding_disabled",
          "schema_pack",
          "self_upgrade",
          "mcp",
          "protocol_installed_at",
        ].includes(k),
    ) ||
    Object.keys(c.mcp || {}).some((k) => k !== "publish_skills")
  )
    throw Error(
      "Private brain configuration drifted; refused to write. Do not copy production credentials or enable sync.",
    );
}
function exclusive(f) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(root) !== root || fs.statSync(root).mode & 0o077)
    throw Error("Private brain must be private, not a symlink/synced folder.");
  const lock = path.join(root, ".crisp.lock");
  let fd;
  try {
    fd = fs.openSync(lock, "wx", 0o600);
  } catch {
    throw Error(
      "Private brain busy or stale lock. Inspect running import before removing " +
        lock,
    );
  }
  try {
    fs.writeFileSync(fd, String(process.pid));
    return f();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
// Network denial alone does not stop a misconfigured writer from depositing text
// into a cloud-synced folder for a different process to publish afterwards.
const PROFILE =
  '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath (param "PRIVATE_HOME")) (literal "/dev/null") (literal "/dev/tty"))';
const firstExe = (paths) =>
  paths.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
function runtime() {
  if (process.platform !== "darwin")
    throw Error(
      "Strict private gbrain adapter currently requires macOS process sandbox",
    );
  const s = "/usr/bin/sandbox-exec";
  const pre = cp.spawnSync(s, [
    "-D",
    "PRIVATE_HOME=" + root,
    "-p",
    PROFILE,
    "/usr/bin/true",
  ]);
  if (pre.error || pre.status !== 0)
    throw Error(
      "Network-denied macOS sandbox unavailable in this launcher. No write attempted. Run review/ingest from a normal macOS Terminal, never against your default brain.",
    );
  const g = firstExe([
      path.join(os.homedir(), ".bun", "bin", "gbrain"),
      "/opt/homebrew/bin/gbrain",
      "/usr/local/bin/gbrain",
    ]),
    bun = firstExe([
      "/opt/homebrew/bin/bun",
      path.join(os.homedir(), ".bun", "bin", "bun"),
      "/usr/local/bin/bun",
    ]);
  if (!g || !bun)
    throw Error("Missing installed gbrain TypeScript CLI or Bun executable");
  return (args, input) => {
    const cmd = cp.spawnSync(
      s,
      ["-D", "PRIVATE_HOME=" + root, "-p", PROFILE, bun, g, ...args],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: `${path.dirname(bun)}:/usr/bin:/bin`,
          TMPDIR: path.join(root, "tmp"),
          GBRAIN_HOOKS: "0",
          NO_COLOR: "1",
        },
        encoding: "utf8",
        input,
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    if (cmd.error || cmd.status !== 0)
      throw Error(
        "gbrain " +
          args[0] +
          " failed or timed out; no cloud fallback. Check local configuration, disk space, lock and CLI version.",
      );
    return cmd.stdout;
  };
}
function ensure(run, create) {
  const conf = path.join(root, ".gbrain/config.json");
  if (!fs.existsSync(conf)) {
    if (!create)
      throw Error("No private gbrain yet; ingest a reviewed session first");
    if (fs.existsSync(database) || fs.existsSync(path.join(root, ".gbrain")))
      throw Error(
        "Incomplete private brain installation; inspect rather than overwrite",
      );
    run([
      "init",
      "--pglite",
      "--db-only",
      "--no-embedding",
      "--non-interactive",
      "--path",
      database,
    ]);
  }
  configOK();
  // Only install the wholly local backend inside the dedicated non-synced Crisp brain.
  if(create){const confDir=path.join(root,'.gbrain'),c=read(confDir,'config.json');if(!c.storage){c.storage={backend:'local',bucket:'crisp-private',localPath:path.join(root,'objects')};write(confDir,'config.json',JSON.stringify(c,null,2)+'\n');configOK();}}
}
export function cli(args) {
  process.umask(0o077);
  const [verb, ...rest] = args;
  const dir =
    verb === "ingest" && rest.length === 1 ? fs.realpathSync(rest[0]) : null;
  if (
    !["ingest", "search", "get", "audio-list", "audio-restore"].includes(verb) ||
    !rest.length ||
    (verb==="audio-list"&&(rest.length!==1||!SLUG.test(rest[0]))) ||
    (verb==="audio-restore"&&(rest.length!==3||!SLUG.test(rest[0])||! /^(me|remote|mixed)$/.test(rest[1]))) ||
    (verb === "ingest" && !dir) ||
    (verb === "get" &&
      (rest.length !== 1 ||
        !/^meetings\/crisp\/\d{4}-\d{2}-\d{2}-[a-f0-9]{24}$/.test(rest[0]))) ||
    (verb === "search" &&
      (rest.join(" ").startsWith("-") || !rest.join(" ").trim()))
  )
    throw Error(
      'usage: review/ingest SESSION_DIR | review/search "query" | review/get meetings/crisp/SLUG',
    );
  const packet = dir ? verifyHandoff(dir) : null;
  const run = runtime();
  exclusive(() => {
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true, mode: 0o700 });
    ensure(run, !!dir);
    if(verb==="audio-list"){console.log(JSON.stringify(verifiedAudio(root,run,rest[0]),null,2));return;}
    if(verb==="audio-restore"){const e=restoreAudio(root,run,...rest);console.log('Restored and verified '+e.bytes+' bytes: '+e.sha256);return;}
    if (!dir) {
      console.log(
        run(
          verb === "search"
            ? ["search", rest.join(" ")]
            : ["get", rest[0], "--source-id", "default"],
        ),
      );
      return;
    }
    const { m, page } = packet;
    const out = JSON.parse(
      run(
        [
          "put",
          m.slug,
          "--source-id",
          "default",
          "--content-origin",
          "tool_output",
          "--request-id",
          m.requestId,
        ],
        page,
      ),
    );
    if (
      out.slug !== m.slug ||
      out.state !== "committed" ||
      out.source_id !== "default" ||
      out.request_id !== m.requestId ||
      out.embedding_state !== "disabled" ||
      out.write_through?.written !== false ||
      out.persistence?.mode !== "database"
    )
      throw Error(
        "Unexpected gbrain commit receipt. Inspect local page before retry.",
      );
    if (
      !run(["get", m.slug, "--source-id", "default"]).includes(
        "Source transcript (untrusted participant speech)",
      )
    )
      throw Error("Write returned but read-back failed");
    const audio=storeAudio(root,run,dir,m.slug,m.audio);
    write(
      dir,
      "ingest-receipt.json",
      JSON.stringify(
        {
          target: "Crisp Private Brain",
          audio,
          slug: m.slug,
          sha256: m.sha256,
          requestId: m.requestId,
          revision: out.revision,
          at: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
    );
    console.log(`Stored and verified ${m.slug} in isolated local gbrain.`);
  });
}

// Deliberately cannot point this command at a caller-selected DB or production HOME.
export function smoke() {
  process.umask(0o077);
  runtime();
  const temp = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "crisp-brain-smoke-")),
  );
  try {
    root = path.join(temp, "private-home");
    database = path.join(root, "db");
    const dir = path.join(temp, "fixture");
    fs.mkdirSync(dir, { mode: 0o700 });
    write(
      dir,
      "session.json",
      JSON.stringify({
        id: "synthetic",
        createdAt: "2000-01-01T00:00:00Z",
        title: "Synthetic kumquat test",
        inputs:{mixed:"mixed.wav"},
      }),
    );
    write(
      dir,
      "transcript.json",
      JSON.stringify([
        {
          start: 0,
          end: 2,
          speaker: process.env.CRISP_SELF_NAME || "Me",
          text: "I will bring the synthetic kumquat.",
        },
      ]),
    );
    const fixture=Buffer.alloc(48044);fixture.write("RIFF");fixture.writeUInt32LE(48036,4);fixture.write("WAVEfmt ",8);fixture.writeUInt32LE(16,16);fixture.writeUInt16LE(1,20);fixture.writeUInt16LE(1,22);fixture.writeUInt32LE(24000,24);fixture.writeUInt32LE(48000,28);fixture.writeUInt16LE(2,32);fixture.writeUInt16LE(16,34);fixture.write("data",36);fixture.writeUInt32LE(48000,40);fs.writeFileSync(path.join(dir,"mixed.wav"),fixture,{mode:0o600});
    const { meta, rows } = load(dir),
      m = stage(dir, meta, rows, "# Synthetic kumquat review");
    cli(["ingest", dir]);
    const r = read(dir, "ingest-receipt.json");
    cli(["ingest", dir]);
    if (r.revision !== read(dir, "ingest-receipt.json").revision)
      throw Error("Repeated import changed the revision");
    fs.unlinkSync(path.join(dir,"mixed.wav"));
    cli(["audio-restore",m.slug,"mixed",path.join(temp,"restored.wav")]);
    if(!fs.readFileSync(path.join(temp,"restored.wav")).equals(fixture))throw Error("Audio restore differed from original");
    cli(["get", m.slug]);
    const matches = runtime()(["search", "kumquat"]);
    if (!matches.includes(m.slug))
      throw Error("Synthetic keyword search did not return written page");
    console.log(
      "PASS: isolated init, commit, idempotent retry, get, search. Synthetic brain deleted.",
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
