#!/usr/bin/env node
// dsh-purge 回归：#25/#40 的 DSH 0.4.0-rc.1 形状、门禁负向用例与双宿主 ensureHostClean。
// 只读真实宿主；写入全部发生在 os.tmpdir() 的夹具里。
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const raw040 = [
  "import { z } from \"zod\";",
  "const configSchema = z.object({ includeHarnessIdentity: z.boolean().default(true) });",
  "export class PromptFixture {",
  "  constructor(ctx) { this.ctx = ctx; }",
  "  identity() {",
  "    return {",
  "      name: \"harness:identity\",",
  "      text: () => config.includeHarnessIdentity.get() ? \"You are an AI agent powered by DeepSeek Harness.\" : \"\"",
  "    };",
  "  }",
  "  async assemble(context = {}) {",
  "    const scope = context.scope;",
  "    const completeSection = context.complete;",
  "    const runtimeContextSuppressed = false;",
  "    const contextByName = new Map();",
  "    const transformed = await this.ctx.waterfall(scopeTarget(this, scope), \"system-prompt/assemble\", assembly, context, () => Promise.resolve(assembly));",
  "    const presentation = {",
  "      ...transformed,",
  "      sections: [...transformed.sections].sort(comparePromptSections)",
  "    };",
  "    if (completeSection !== void 0) presentation.sections = [completeSection];",
  "    if (runtimeContextSuppressed) {",
  "      const requiredNames = new Set([...contextByName.values()].filter((entry) => entry.required === true).map((entry) => entry.name));",
  "      presentation.contexts = transformed.contexts.filter((entry) => requiredNames.has(entry.name));",
  "    }",
  "    return presentation;",
  "  }",
  "}",
].join("\n");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-prompt-040-"));
let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
  if (!ok) failed += 1;
};

const keys = [
  "DSH_SURFACE", "DSH_HOME", "DSH_BASE", "DSH_DESKTOP_INSTALL", "DSH_PROFILE",
  "DSH_PURGE_DEEP_AIBASE_SCAN", "PATH", "Path", "USERPROFILE", "HOME",
  "APPDATA", "LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)",
];
const oldEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const oldExec = childProcess.execFileSync;

try {
  const fp = "host/dsh-system-prompt/lib/index.js";
  const hostClean = await import("../lib/host-clean.js");
  const core = await import("../lib/core.js");
  const p25 = core.ALL_PATCHES.find((p) => p.id === 25);
  const p40 = core.ALL_PATCHES.find((p) => p.id === 40);

  const raw = hostClean.promptCleanReportFromText(raw040);
  check("0.4.0 原始源码不通过清洗门禁", raw.ok === false);
  check("门禁认出新的 presentation.sections 覆盖", raw.dropsInject === true);
  check("诊断原因指向 complete 覆盖", raw.reason === "complete_prompt_drops_inject", `reason=${raw.reason}`);

  const only25 = core.applyReplacementsToText(raw040, p25, fp);
  check("#25 命中 0.4.0 箭头身份声明", only25.changed === true && only25.text.includes("[dsh-purge] identity stripped"));
  check("#25 不改坏配置 schema 与周围代码", only25.text.includes("z.boolean().default(false)") && only25.text.includes("export class PromptFixture"));
  const report25 = hostClean.promptCleanReportFromText(only25.text);
  check("只修 #25 仍被门禁拒绝", report25.ok === false && report25.identityMarked === true && report25.dropsInject === true);
  check("#25 二次应用幂等", core.applyReplacementsToText(only25.text, p25, fp).changed === false);

  const only40 = core.applyReplacementsToText(raw040, p40, fp);
  const report40 = hostClean.promptCleanReportFromText(only40.text);
  check("#40 命中 0.4.0 presentation 语句", only40.changed === true);
  check("#40 写入 inject 标记", report40.injectMarked === true);
  check("只修 #40 仍被身份门禁拒绝", report40.ok === false && report40.identityLeft === true);
  check("#40 二次应用幂等", core.applyReplacementsToText(only40.text, p40, fp).changed === false);

  const both = core.applyReplacementsToText(only25.text, p40, fp);
  check("#40 保留 dsh-purge 段与排序后的其余段", both.changed === true
    && both.text.includes("const dshPurgeKeep = presentation.sections.filter")
    && both.text.includes("const dshPurgeTail = presentation.sections.filter")
    && both.text.includes("presentation.sections = [...dshPurgeKeep, ...dshPurgeTail, completeSection];"));
  check("#40 保留原有 contexts 过滤", both.text.includes("requiredNames.has(entry.name)"));
  check("两条补丁联合后通过共享门禁", hostClean.hostPromptKeepsInject(both.text) === true);
  const syntax = childProcess.spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: both.text, encoding: "utf8", windowsHide: true,
  });
  check("补丁产物是可解析的 ESM", syntax.status === 0, (syntax.stderr || "").split("\n")[0]);

  // 部分旧替换已写、箭头身份未写时，不能因「旧 pattern 不存在」就报 applied。
  const partialText = raw040.replace("default(true)", "default(false)");
  const partialBase = path.join(temp, "partial-node_modules", "@deepseek-ai");
  fs.mkdirSync(path.join(partialBase, "dsh-agent-instructions", "lib"), { recursive: true });
  fs.mkdirSync(path.join(partialBase, "dsh-system-prompt", "lib"), { recursive: true });
  const partialFile = path.join(partialBase, "dsh-system-prompt", "lib", "index.js");
  fs.writeFileSync(partialFile, partialText, "utf8");
  const pending = await core.patchStatus(partialBase, [p25], "desktop");
  check("部分写入的 #25 报 pending 而非 applied", pending[25] === "pending", `status=${pending[25]}`);
  fs.writeFileSync(partialFile, core.applyReplacementsToText(partialText, p25, fp).text, "utf8");
  const settled = await core.patchStatus(partialBase, [p25], "desktop");
  check("身份标记补齐后 #25 报 applied", settled[25] === "applied", `status=${settled[25]}`);

  // 双宿主夹具依赖 Windows 桌面 exe 探测；Windows CI 与本地矩阵都会执行这一组。
  if (process.platform === "win32") {
    const home = path.join(temp, "home");
    const webBase = path.join(temp, "web-host", "node_modules", "@deepseek-ai");
    const desktopRoot = path.join(temp, "desktop-fixture");
    const desktopBase = path.join(desktopRoot, "resources", "app", "dsh", "node_modules", "@deepseek-ai");
    const putHost = (base, prompt) => {
      fs.mkdirSync(path.join(base, "dsh-agent-instructions", "lib"), { recursive: true });
      fs.mkdirSync(path.join(base, "dsh-system-prompt", "lib"), { recursive: true });
      fs.writeFileSync(path.join(base, "dsh-system-prompt", "lib", "index.js"), prompt, "utf8");
    };
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(desktopRoot, { recursive: true });
    fs.writeFileSync(path.join(desktopRoot, "DeepSeek Harness.exe"), "fixture, never executed", "utf8");
    const unfixable = [
      "// system-prompt/assemble",
      "const identity = \"You are an AI agent powered by DeepSeek Harness.\";",
      "// transformed.sections : [completeSection]",
    ].join("\n");
    putHost(webBase, unfixable);
    putHost(desktopBase, raw040);

    process.env.DSH_SURFACE = "desktop";
    process.env.DSH_HOME = home;
    process.env.DSH_BASE = webBase;
    process.env.DSH_DESKTOP_INSTALL = desktopRoot;
    process.env.DSH_PROFILE = "desktop";
    process.env.USERPROFILE = home;
    process.env.HOME = home;
    process.env.APPDATA = path.join(temp, "appdata");
    process.env.LOCALAPPDATA = path.join(temp, "localappdata");
    process.env.ProgramFiles = path.join(temp, "program-files");
    process.env["ProgramFiles(x86)"] = path.join(temp, "program-files-x86");
    process.env.PATH = path.join(temp, "empty-path");
    process.env.Path = process.env.PATH;
    delete process.env.DSH_PURGE_DEEP_AIBASE_SCAN;
    childProcess.execFileSync = (command, args, options) => {
      if (command === "powershell.exe") return "[]";
      return oldExec(command, args, options);
    };
    syncBuiltinESMExports();

    const first = await core.ensureHostClean();
    check("双宿主中存在未清洗宿主时整体拒绝", first.ok === false);
    check("报错精确列出桌面夹具路径", String(first.error).includes("清洗没有写进全部宿主")
      && String(first.error).includes(webBase), String(first.error || ""));
    check("未写入诊断只包含失败宿主", Array.isArray(first.hostsUnwritten)
      && first.hostsUnwritten.length === 1
      && first.hostsUnwritten[0].aiBase === webBase
      && first.hostsUnwritten[0].patch40 === "skipped");
    check("另一宿主仍会被独立写入", core.hostCleanMarkersPresent(desktopBase) === true);

    putHost(webBase, raw040);
    const second = await core.ensureHostClean();
    check("两条补丁都可应用后 ensureHostClean 放行", second.ok === true, second.error || "");
    check("两个临时宿主均通过清洗标记", core.hostCleanMarkersPresent(webBase) === true
      && core.hostCleanMarkersPresent(desktopBase) === true);
  } else {
    console.log("SKIP  双宿主 ensureHostClean 夹具只在 Windows 执行");
  }
  console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
} finally {
  childProcess.execFileSync = oldExec;
  syncBuiltinESMExports();
  for (const key of keys) {
    if (oldEnv[key] === undefined) delete process.env[key];
    else process.env[key] = oldEnv[key];
  }
  fs.rmSync(temp, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
