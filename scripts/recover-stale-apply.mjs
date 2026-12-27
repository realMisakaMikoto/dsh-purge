#!/usr/bin/env node
// 只结算旧进程遗留的 apply await-restart 占位锁；不切换版本、不改宿主文件、不重启。
import os from "node:os";
import path from "node:path";
import { latestOperation, reconcileStale } from "../lib/update-transaction.js";

const home = path.resolve(process.env.DSH_HOME || path.join(os.homedir(), ".dsh"));
const before = latestOperation(home);
const beforePhase = before?.phase || null;
const beforeKind = before?.kind || null;
const after = reconcileStale(home, { releaseApply: true });
const changed = Boolean(before && after && before.id === after.id
  && beforeKind === "apply" && beforePhase === "awaiting_restart"
  && after.phase === "failed");
console.log(JSON.stringify({
  home,
  changed,
  id: after?.id || before?.id || null,
  kind: beforeKind || after?.kind || null,
  before: beforePhase,
  after: after?.phase || null,
  error: after?.error || "",
}, null, 2));
