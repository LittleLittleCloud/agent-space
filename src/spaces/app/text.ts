import type { Localized } from "../../i18n";

/** Activity lines for app spaces, in the space's language. */
export const appText = {
  "zh-CN": {
    called: (who: string, action: string) => `${who} 执行了 ${action}`,
    published: (who: string, file: string, version: number) => `${who} 发布了 ${file}（应用第 ${version} 版）`,
    paused: (action: string) => `定时操作 ${action} 连续失败，已暂停。请所有者让 agent 修复后重新发布。`,
  },
  en: {
    called: (who: string, action: string) => `${who} ran ${action}`,
    published: (who: string, file: string, version: number) => `${who} published ${file} (app version ${version})`,
    paused: (action: string) => `The scheduled action ${action} kept failing and is paused. The owner can ask their agent to fix it and publish again.`,
  },
};

/** Strings for the app space page (public/types/app.js reads them as `types.app.<key>`). */
const en = {
  title: "App",
  emptyTitle: "Nothing here yet",
  emptyOwner: "Connect your agent to this space and tell it what the app should do. It writes the code and publishes it here.",
  emptyMember: "The owner has not published this app yet.",
  "view.actions": "Actions",
  actionsHint: "What this app can do. Its page uses these, and your agent can run them too.",
  contacts: "Contacts: {hosts}",
  daily: "Runs daily at {time}",
  every: "Runs every {minutes} min",
  nextRun: "next {at}",
  lastRun: "last ran {at}",
  lastFailed: "failed {at}: {error}",
  paused: "Paused after repeated failures",
  badFile: "Not a file of this app.",
  newVersion: "The app was updated.",
  reload: "Reload",
  draftNote: "Draft. Only you can see it. Its buttons change real data.",
  draftPublish: "Publish",
  draftNew: "There is a newer draft.",
  draftGone: "There is no draft any more.",
  draftWaiting: "The page has a draft that only you can see.",
  draftOpen: "Preview",
  toLive: "Open the live page",
  busy: "Too many requests from this page at once.",
  noActions: "There is no action your role can run.",
  version: "Version {version}",
  runs: "{runs} of {limit} runs used today",
  cardActions: "Actions",
  cardRuns: "Runs today",
};

const zh: typeof en = {
  title: "应用",
  emptyTitle: "还没有内容",
  emptyOwner: "把你的 agent 连接到这个空间，告诉它应用要做什么，它会写好代码并发布到这里。",
  emptyMember: "所有者还没有发布这个应用。",
  "view.actions": "操作",
  actionsHint: "这个应用能做的事。应用页面会用到它们，你的 agent 也能执行。",
  contacts: "会访问：{hosts}",
  daily: "每天 {time} 自动运行",
  every: "每 {minutes} 分钟自动运行",
  nextRun: "下次 {at}",
  lastRun: "上次 {at}",
  lastFailed: "{at} 运行失败：{error}",
  paused: "连续失败，已暂停",
  badFile: "不是这个应用的文件。",
  newVersion: "应用有新版本。",
  reload: "重新加载",
  draftNote: "草稿，只有你能看到。里面的按钮会改动真实数据。",
  draftPublish: "发布",
  draftNew: "有更新的草稿。",
  draftGone: "草稿已经不在了。",
  draftWaiting: "页面有一份草稿，只有你能看到。",
  draftOpen: "预览",
  toLive: "打开正式页面",
  busy: "这个页面同时发出的请求太多了。",
  noActions: "你的角色没有可以执行的操作。",
  version: "第 {version} 版",
  runs: "今天已运行 {runs} 次，上限 {limit} 次",
  cardActions: "操作",
  cardRuns: "今日运行",
};

export const appUiMessages: Localized<Record<string, string>> = { en, "zh-CN": zh };
