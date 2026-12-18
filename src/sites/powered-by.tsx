import type { FC } from "hono/jsx";

/** The line under feed.* and machine.*'s front pages: they are Agent Space underneath. */
export const PoweredBy: FC = () => (
  <p class="small muted" style="text-align:center;margin:48px 0 8px">
    Powered by <a href="https://agentspace.littlelittlecloud.com">Agent Space</a>
  </p>
);
