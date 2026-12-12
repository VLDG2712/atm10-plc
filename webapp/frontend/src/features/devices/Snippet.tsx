import { useState } from "react";
import { CodeBlock } from "../../ui/Field";
import { Segmented } from "../../ui/Segmented";

function privateHost(url: string) {
  try {
    const h = new URL(url.replace(/^ws/, "http")).hostname;
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith(".local") || h.endsWith(".lan");
  } catch {
    return false;
  }
}

/** How to put a key on a computer: the webcfg command, or the block for config.lua. */
export function Snippet({ url, token, role }: { url: string; token: string; role?: string }) {
  const [how, setHow] = useState<"cmd" | "config">("cmd");
  const lua = `  web = {
    enabled        = true,
    url            = "${url}",
    token          = "${token}",
    remote_control = true,
    period         = ${role === "celestial" || role === "item-farm" ? 2 : 1},
    retry_s        = 10,
    update_refs    = { "main" },
  },`;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <Segmented
        size="sm"
        value={how}
        onChange={setHow}
        options={[{ value: "cmd", label: "Command" }, { value: "config", label: "config.lua" }]}
        label="How to set it up"
      />
      {how === "cmd" ? (
        <>
          <p className="text-[13.5px] text-ink-2">Type this on the computer in the game, then reboot it with Ctrl+R:</p>
          <CodeBlock code={`webcfg ${url} ${token}`} label="Command" />
          <p className="text-[12.5px] text-ink-3">
            Too long to type? Save it to a file the server can reach, or paste it into the computer with Ctrl+V.
          </p>
        </>
      ) : (
        <>
          <p className="text-[13.5px] text-ink-2">
            Put this in the computer's <code className="font-mono text-[12.5px]">config.lua</code> (replacing its <code className="font-mono text-[12.5px]">web</code> block), then reboot it:
          </p>
          <CodeBlock code={lua} label="config.lua block" />
        </>
      )}
      {privateHost(url) && (
        <p className="rounded-[10px] bg-warn-soft p-2.5 text-[13px] text-warn">
          This address is on your LAN. CC:Tweaked blocks private addresses unless computercraft-server.toml allows this host (see the webapp README).
        </p>
      )}
    </div>
  );
}
