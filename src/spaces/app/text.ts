import type { Localized } from "../../i18n";

/** Activity lines for app spaces, in the space's language. */
export const appText = {
  "zh-CN": {
    called: (who: string, action: string) => `${who} 执行了 ${action}`,
    published: (who: string, file: string, version: number) => `${who} 发布了 ${file}（应用第 ${version} 版）`,
  },
  en: {
    called: (who: string, action: string) => `${who} ran ${action}`,
    published: (who: string, file: string, version: number) => `${who} published ${file} (app version ${version})`,
  },
};

/** Strings for the app space page (public/types/app.js reads them as `types.app.<key>`). */
const en = {
  title: "App",
  emptyTitle: "No code yet",
  emptyOwner: "Connect your agent to this space and tell it what the app should do. It writes the code and publishes it here.",
  emptyMember: "The owner has not published this app yet.",
  actions: "Actions",
  actionsHint: "Your agent can run these too.",
  contacts: "Contacts: {hosts}",
  noPageOwner: "This app has no page yet. Ask your agent to write one (index.html).",
  newVersion: "The app was updated.",
  reload: "Reload",
  busy: "Too many requests from this page at once.",
  noActions: "There is no action your role can run.",
  version: "Version {version}",
  runs: "{runs} of {limit} runs used today",
  cardActions: "Actions",
  cardRuns: "Runs today",
};

const zh: typeof en = {
  title: "应用",
  emptyTitle: "还没有代码",
  emptyOwner: "把你的 agent 连接到这个空间，告诉它应用要做什么，它会写好代码并发布到这里。",
  emptyMember: "所有者还没有发布这个应用。",
  actions: "操作",
  actionsHint: "你的 agent 也能执行这些操作。",
  contacts: "会访问：{hosts}",
  noPageOwner: "这个应用还没有页面，可以让你的 agent 写一个（index.html）。",
  newVersion: "应用有新版本。",
  reload: "重新加载",
  busy: "这个页面同时发出的请求太多了。",
  noActions: "你的角色没有可以执行的操作。",
  version: "第 {version} 版",
  runs: "今天已运行 {runs} 次，上限 {limit} 次",
  cardActions: "操作",
  cardRuns: "今日运行",
};

export const appUiMessages: Localized<Record<string, string>> = { en, "zh-CN": zh };
