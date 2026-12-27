const COMPLETE_SECTION_DROP_OLD = "transformed.sections : [completeSection]";
const COMPLETE_SECTION_DROP_NEW = /\bpresentation\.sections\s*=\s*\[completeSection\]\s*;/;

/** 系统提示词源码的清洗诊断。core 的门禁与 desktop 的启动自愈共用这一份规则。 */
export function promptCleanReportFromText(text) {
  const body = String(text || "");
  const identityMarked = body.includes("[dsh-purge] identity stripped");
  const injectMarked = body.includes("[dsh-purge] complete prompt keeps waterfall inject")
    || body.includes("[dsh-purge] complete prompt keeps inject");
  const isPromptModule = body.includes("system-prompt/assemble");
  const identityLeft = body.includes("You are an AI agent powered by DeepSeek Harness.");
  // 0.4.0 起 complete 收尾从对象字面量改成命令式赋值；未命中标记时也必须认出它。
  const dropsInject = body.includes(COMPLETE_SECTION_DROP_OLD)
    || COMPLETE_SECTION_DROP_NEW.test(body);
  const ok = identityMarked && injectMarked ? true : isPromptModule ? !identityLeft && !dropsInject : false;
  let reason = "ok";
  if (!ok) {
    if (!isPromptModule) reason = "not_system_prompt_module";
    else if (dropsInject) reason = "complete_prompt_drops_inject";
    else if (identityLeft) reason = "identity_line_left";
    else reason = "marker_missing";
  }
  return {
    ok,
    reason,
    bytes: body.length,
    identityMarked,
    injectMarked,
    identityLeft,
    dropsInject,
    isPromptModule,
  };
}

/** 重启前看系统提示词文件：标记写上了，或者当前原文里已经没有那两处拦截。 */
export function hostPromptKeepsInject(text) {
  return promptCleanReportFromText(text).ok;
}
