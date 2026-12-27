#!/usr/bin/env node
// 红队预设 0.4.0 兼容：缺包默认停用；已有预设自愈；老宿主有包时重新启用。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-redteam-preset-"));
let failed = 0;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? `  ${extra}` : ""}`);
  if (!ok) failed += 1;
};
const keys = ["DSH_HOME", "DSH_BASE", "APPDATA", "USERPROFILE", "HOME"];
const oldEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const workflowIds = ["workflow-ptc", "tool-workflow", "tool-ralph"];

function blockFor(text, id) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`);
  if (start < 0) return "";
  let end = start + 1;
  while (end < lines.length && !/^\s*-\s+id:/.test(lines[end])) end += 1;
  return lines.slice(start, end).join("\n");
}

try {
  const home = path.join(temp, "home");
  const dshHome = path.join(temp, "dsh-home");
  const appData = path.join(temp, "appdata");
  const npmRoot = path.join(appData, "npm", "node_modules");
  const deepseek = path.join(npmRoot, "@deepseek-ai");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(dshHome, { recursive: true });
  fs.mkdirSync(path.join(deepseek, "dsh"), { recursive: true });
  fs.writeFileSync(path.join(deepseek, "dsh", "package.json"), '{"name":"@deepseek-ai/dsh"}\n');
  process.env.DSH_HOME = dshHome;
  process.env.APPDATA = appData;
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  delete process.env.DSH_BASE;

  const redteam = await import("../lib/redteam/index.js");
  const target = path.join(dshHome, ".agent-presets", "redteam", "agent.cordis.yml");
  const fresh = redteam.installPreset({ log: () => {} });
  const freshText = fs.readFileSync(target, "utf8");
  check("首次安装会落盘红队预设", fresh.action === "installed" && fs.existsSync(target));
  check("0.4.0 缺少 workflow 包时三条默认停用", workflowIds.every((id) => /disabled:\s*true/.test(blockFor(freshText, id))));

  // 模拟从 1.2.6 保留下来的旧用户预设：三条都没有 disabled 字段。
  let oldPreset = freshText;
  for (const id of workflowIds) {
    const block = blockFor(oldPreset, id);
    oldPreset = oldPreset.replace(block, block.replace(/\n[ \t]*disabled:\s*true/g, ""));
  }
  fs.writeFileSync(target, oldPreset, "utf8");
  const repaired = redteam.installPreset({ log: () => {} });
  const repairedText = fs.readFileSync(target, "utf8");
  check("旧用户预设会就地自愈", repaired.action === "repaired");
  check("旧预设里被启用的缺包条目会被停用", workflowIds.every((id) => /disabled:\s*true/.test(blockFor(repairedText, id))));

  // 老宿主确实提供这些包：自愈必须重新打开，而不是永久停用。
  for (const id of workflowIds) {
    const name = id === "workflow-ptc" ? "dsh-workflow-ptc" : id === "tool-workflow" ? "dsh-tool-workflow" : "dsh-tool-ralph";
    const dir = path.join(deepseek, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: `@deepseek-ai/${name}` }) + "\n");
  }
  const enabled = redteam.installPreset({ log: () => {} });
  const enabledText = fs.readFileSync(target, "utf8");
  check("包存在时再次自愈", enabled.action === "repaired");
  check("老宿主存在的 workflow 条自动重新启用", workflowIds.every((id) => /disabled:\s*false/.test(blockFor(enabledText, id))));

  console.log(failed === 0 ? "\nALL PASS" : `\n${failed} FAILED`);
} finally {
  for (const key of keys) {
    if (oldEnv[key] === undefined) delete process.env[key];
    else process.env[key] = oldEnv[key];
  }
  fs.rmSync(temp, { recursive: true, force: true });
}

process.exit(failed === 0 ? 0 : 1);
