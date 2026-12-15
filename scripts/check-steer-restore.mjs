/**
 * 1.2.5 回归：回收旧版 #85 / #86 的「一律 followup」补丁，恢复原生 steer 插话。
 *
 * 覆盖：
 *  1. 旧 1.2.4 宿主文本 → 替换回上游原文（prompt 按 request.mode 投递、队列 steer 用 agent.steer、steer() 无标记）
 *  2. 已还原 / 原版宿主文本 → 不改动，#85/#86 报 na（naWhenUnmatched），不显示 pending
 *  3. 二次应用幂等
 *  4. 夹具上 patchStatus pending → applyPatches → na，且不阻断 Apply（软成功）
 *
 * 只用临时目录里的夹具，不碰真实安装目录。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

import * as core from "../lib/core.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-purge-steer-"));
let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail += 1;
    failures.push(`${name}: ${e && e.message ? e.message : e}`);
    console.log(`FAIL  ${name}  ${e && e.message ? e.message : e}`);
  }
}

function dir(...parts) {
  const p = path.join(root, ...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function write(fp, text) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.writeFileSync(fp, text, "utf8");
  return fp;
}

const p85 = core.ALL_PATCHES.find((p) => p.id === 85);
const p86 = core.ALL_PATCHES.find((p) => p.id === 86);

const UPSTREAM_PROMPT = [
  "\t\t\t\t\tconst binding = bindPrompt();",
  "\t\t\t\t\tif (request.mode === \"steer\") agent.steer(message);",
  "\t\t\t\t\telse agent.followup(message);",
  "\t\t\t\t\tbinding.commit();",
  "",
].join("\n");

const LEGACY_PROMPT = [
  "\t\t\t\t\tconst binding = bindPrompt();",
  "\t\t\t\t\tagent.followup(message); // [dsh-purge-85] user prompt always next-turn (kill steer→next-step race)",
  "\t\t\t\t\tbinding.commit();",
  "",
].join("\n");

const UPSTREAM_CONTROLLER = [
  "\t\t\tswitch (request.action.kind) {",
  "\t\t\tcase \"edit\":",
  "\t\t\t\tbreak;",
  "\t\t\tcase \"steer\":",
  "\t\t\t\tagent.inbox.remove(request.itemId);",
  "\t\t\t\tagent.steer(message);",
  "\t\t\t\tbreak;",
  "\t\t\tdefault:",
  "\t\t\t\tbreak;",
  "\t\t\t}",
  "",
].join("\n");

const LEGACY_CONTROLLER = UPSTREAM_CONTROLLER.replace(
  "\t\t\t\tagent.steer(message);",
  "\t\t\t\tagent.followup(message); // [dsh-purge-86] queue steer → next-turn",
);

const UPSTREAM_LOOP = [
  "\tfollowup(input) {",
  "\t\tthis.send(input, \"next-turn\", true);",
  "\t}",
  "\tsteer(input) {",
  "\t\tthis.send(input, \"next-step\", true);",
  "\t}",
  "",
].join("\n");

const LEGACY_LOOP_COMMENT = UPSTREAM_LOOP.replace(
  "\t\tthis.send(input, \"next-step\", true);",
  "\t\tthis.send(input, \"next-step\", true); // [dsh-purge-86] steer() stays next-step for send_message",
);

const LEGACY_LOOP_NEXT_TURN = UPSTREAM_LOOP.replace(
  "\t\tthis.send(input, \"next-step\", true);",
  "\t\tthis.send(input, \"next-turn\", true); // [dsh-purge-86] user steer always next-turn",
);

check("#85/#86 已改为回收补丁（optional + naWhenUnmatched，不再残留旧 marker）", () => {
  for (const p of [p85, p86]) {
    assert.ok(p, "缺少补丁定义");
    assert.equal(p.layer_en, "Code");
    assert.equal(p.optional, true, `#${p.id} 应为 optional`);
    assert.equal(p.naWhenUnmatched, true, `#${p.id} 应报 na 而不是 pending`);
    assert.equal(p.skipIfMarked, undefined, `#${p.id} 不该再有 skipIfMarked`);
    assert.equal(p.markers, undefined, `#${p.id} 不该再用旧行为的 marker`);
    assert.ok(!p.replacements.some((r) => String(r.replace).includes("[dsh-purge-85]") || String(r.replace).includes("[dsh-purge-86]")), `#${p.id} 仍在写入旧 marker`);
  }
  assert.ok(!core.PATCH_DISPLAY_GROUPS.followup, "followup 展示组应已改名");
  assert.deepEqual(core.PATCH_DISPLAY_GROUPS.steer_restore, [85, 86]);
});

check("#85 把 prompt 的一律 followup 还原为按 mode 投递", () => {
  const restored = core.applyReplacementsToText(LEGACY_PROMPT, p85, "dsh-api-session-controller/lib/index.js");
  assert.equal(restored.changed, true, "旧 #85 文本没有被回收");
  assert.ok(restored.text.includes("if (request.mode === \"steer\") agent.steer(message);"), "steer 分支没还原");
  assert.ok(restored.text.includes("else agent.followup(message);"), "queue 分支没还原");
  assert.ok(!restored.text.includes("[dsh-purge-85]"), "旧 marker 残留");
  assert.equal(restored.text, UPSTREAM_PROMPT, "还原结果与上游原文不一致");

  const noop = core.applyReplacementsToText(UPSTREAM_PROMPT, p85, "dsh-api-session-controller/lib/index.js");
  assert.equal(noop.changed, false, "原版文本被改动");
  assert.equal(noop.text, UPSTREAM_PROMPT);

  const again = core.applyReplacementsToText(restored.text, p85, "dsh-api-session-controller/lib/index.js");
  assert.equal(again.changed, false, "二次应用不幂等");
});

check("#86 把队列 steer 还原为 agent.steer() 并清掉 agent-loop 标记", () => {
  const restored = core.applyReplacementsToText(LEGACY_CONTROLLER, p86, "dsh-api-session-controller/lib/index.js");
  assert.equal(restored.changed, true, "旧 #86 controller 文本没有被回收");
  assert.equal(restored.text, UPSTREAM_CONTROLLER, "controller 还原结果与上游原文不一致");
  assert.ok(!restored.text.includes("[dsh-purge-86]"), "controller 里旧 marker 残留");

  const loopComment = core.applyReplacementsToText(LEGACY_LOOP_COMMENT, p86, "dsh-agent-loop/lib/index.js");
  assert.equal(loopComment.changed, true, "1.1.71+ 注释标记没清掉");
  assert.equal(loopComment.text, UPSTREAM_LOOP, "agent-loop 还原结果与上游原文不一致");

  const loopNextTurn = core.applyReplacementsToText(LEGACY_LOOP_NEXT_TURN, p86, "dsh-agent-loop/lib/index.js");
  assert.equal(loopNextTurn.changed, true, "1.1.69/1.1.70 next-turn 版本没还原");
  assert.equal(loopNextTurn.text, UPSTREAM_LOOP, "next-turn 版本还原结果与上游原文不一致");

  for (const text of [UPSTREAM_CONTROLLER, UPSTREAM_LOOP]) {
    const noop = core.applyReplacementsToText(text, p86, "fixture.js");
    assert.equal(noop.changed, false, "原版文本被改动");
  }
});

/* ------------------------------------------------ 夹具：patchStatus / applyPatches */

const fixture = dir("legacy-host");
const controllerFp = write(path.join(fixture, "dsh-api-session-controller", "lib", "index.js"), LEGACY_PROMPT + LEGACY_CONTROLLER);
const loopFp = write(path.join(fixture, "dsh-agent-loop", "lib", "index.js"), LEGACY_LOOP_COMMENT);

{
  const before = await core.patchStatus(fixture, [p85, p86], "desktop");
  check("旧宿主夹具：#85/#86 均为 pending（点应用即可回收）", () => {
    assert.equal(before[85], "pending");
    assert.equal(before[86], "pending");
  });

  const report = await core.applyPatches(fixture, [p85, p86]);
  check("applyPatches 回收旧 #85/#86 后文件恢复上游原文", () => {
    assert.equal(fs.readFileSync(controllerFp, "utf8"), UPSTREAM_PROMPT + (UPSTREAM_CONTROLLER));
    assert.equal(fs.readFileSync(loopFp, "utf8"), UPSTREAM_LOOP);
    assert.ok(!report.some((r) => r.status === "pattern_not_found" || r.status === "missing_file"), JSON.stringify(report));
  });

  const after = await core.patchStatus(fixture, [p85, p86], "desktop");
  check("回收完成后 #85/#86 报 na，不残留在待应用列表", () => {
    assert.equal(after[85], "na");
    assert.equal(after[86], "na");
    assert.equal(core.isPatchResultSoftOk({ patch_id: 85, status: after[85] }, p85), true);
    assert.equal(core.isPatchResultSoftOk({ patch_id: 86, status: after[86] }, p86), true);
  });
}

{
  const fresh = dir("fresh-host");
  write(path.join(fresh, "dsh-api-session-controller", "lib", "index.js"), UPSTREAM_PROMPT + UPSTREAM_CONTROLLER);
  write(path.join(fresh, "dsh-agent-loop", "lib", "index.js"), UPSTREAM_LOOP);
  const status = await core.patchStatus(fresh, [p85, p86], "desktop");
  check("原版/已还原宿主：#85/#86 直接报 na（不产生新的 followup 强制补丁）", () => {
    assert.equal(status[85], "na");
    assert.equal(status[86], "na");
  });
}

/* --------------------------------------------------------------- 收尾 */

console.log("");
console.log("────────────────────────────────────────");
console.log(`PASS ${pass}  FAIL ${fail}`);
if (fail > 0) console.log("失败项:\n  - " + failures.join("\n  - "));
try {
  fs.rmSync(root, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(fail === 0 ? 0 : 1);
