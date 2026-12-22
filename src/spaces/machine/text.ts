import type { Locale } from "../../i18n";

const clip = (command: string, max = 80) => {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const durationText = (ms: number, locale: Locale) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return locale === "zh-CN" ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${Math.max(1, Math.round(ms / 1000))} s`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (locale === "zh-CN") return h ? `${h} 小时 ${m} 分钟` : `${m} 分钟`;
  return h ? `${h} h ${m} min` : `${m} min`;
};

const POWER = {
  "zh-CN": { reboot: "重启", shutdown: "关机", sleep: "睡眠", lock: "锁屏" },
  en: { reboot: "restart", shutdown: "shut down", sleep: "put to sleep", lock: "lock" },
} as const;

export type PowerAction = keyof (typeof POWER)["en"];

/** Activity lines for machine spaces, in the space's language (they are shared and pushed). */
export const machineText = {
  "zh-CN": {
    exec: (who: string, machine: string, command: string) => `${who} 在 ${machine} 上执行：${clip(command)}`,
    kill: (who: string, machine: string, jobId: string) => `${who} 结束了 ${machine} 上的任务 ${jobId}`,
    power: (who: string, machine: string, action: PowerAction) => `${who} 让 ${machine} ${POWER["zh-CN"][action]}`,
    finished: (machine: string, command: string, exitCode: number | null, ms: number) =>
      `${machine} 上的任务结束：${clip(command, 60)}（退出码 ${exitCode ?? "—"}，用时 ${durationText(ms, "zh-CN")}）`,
    killed: (machine: string, command: string) => `${machine} 上的任务已被结束：${clip(command, 60)}`,
    lost: (machine: string, command: string) => `${machine} 上的任务因主机重启或容器重建而中断：${clip(command, 60)}`,
    added: (who: string, machine: string) => `${who} 添加了机器 ${machine}`,
    paired: (machine: string, host: string) => `机器 ${machine} 已连接到 ${host}`,
    removed: (who: string, machine: string) => `${who} 移除了机器 ${machine}`,
    desktopOpened: (who: string, machine: string) => `${who} 打开了 ${machine} 的远程桌面`,
    desktopClosed: (who: string, machine: string, ms: number) => `${who} 关闭了 ${machine} 的远程桌面（看了 ${durationText(ms, "zh-CN")}）`,
    desktopTakeover: (who: string, machine: string) => `${who} 接管了 ${machine} 的桌面键鼠`,
    desktopHandoff: (who: string, machine: string, reason: string) => `${who} 需要有人在 ${machine} 的远程桌面上接手：${clip(reason)}`,
    browserHandoffReason: "在浏览器里完成这一步（登录、验证码等），完成后告诉 agent",
    desktopShared: (who: string, machine: string) => `${who} 分享了 ${machine} 的远程桌面链接`,
    desktopHandback: (who: string, machine: string) => `${who} 交还了 ${machine} 的桌面键鼠`,
  },
  en: {
    exec: (who: string, machine: string, command: string) => `${who} ran on ${machine}: ${clip(command)}`,
    kill: (who: string, machine: string, jobId: string) => `${who} stopped job ${jobId} on ${machine}`,
    power: (who: string, machine: string, action: PowerAction) => `${who} asked ${machine} to ${POWER.en[action]}`,
    finished: (machine: string, command: string, exitCode: number | null, ms: number) =>
      `Job finished on ${machine}: ${clip(command, 60)} (exit code ${exitCode ?? "—"}, took ${durationText(ms, "en")})`,
    killed: (machine: string, command: string) => `Job stopped on ${machine}: ${clip(command, 60)}`,
    lost: (machine: string, command: string) => `Job on ${machine} was cut off by a restart: ${clip(command, 60)}`,
    added: (who: string, machine: string) => `${who} added the machine ${machine}`,
    paired: (machine: string, host: string) => `Machine ${machine} is now connected to ${host}`,
    removed: (who: string, machine: string) => `${who} removed the machine ${machine}`,
    desktopOpened: (who: string, machine: string) => `${who} opened the remote desktop of ${machine}`,
    desktopClosed: (who: string, machine: string, ms: number) => `${who} closed the remote desktop of ${machine} (open for ${durationText(ms, "en")})`,
    desktopTakeover: (who: string, machine: string) => `${who} took over the mouse and keyboard of ${machine}`,
    desktopHandoff: (who: string, machine: string, reason: string) => `${who} needs a person on the remote desktop of ${machine}: ${clip(reason)}`,
    browserHandoffReason: "finish this step in the browser (sign-in, captcha…), then tell the agent",
    desktopShared: (who: string, machine: string) => `${who} shared the remote desktop of ${machine}`,
    desktopHandback: (who: string, machine: string) => `${who} handed back the mouse and keyboard of ${machine}`,
  },
} satisfies Record<Locale, unknown>;
