import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export const throwError = true;

// 在引擎加载前接收第一次 onShow。只保留入口标记，不缓存启动参数或玩家数据。
const marker = "/* ksgames26:sidebar-entry */";
const capture = `${marker}
if (typeof tt !== "undefined" && typeof tt.onShow === "function" && typeof globalThis !== "undefined") {
    tt.onShow(function (entry) {
        globalThis.__ksgames26Sidebar = !!entry && entry.launch_from === "homepage" && entry.location === "sidebar_card";
    });
}
`;

export async function onAfterBuild(
    options: { dest: string; buildBundleOnly?: boolean },
    result?: { dest: string },
) {
    if (options.buildBundleOnly) return;
    const dest = result?.dest || options.dest;
    if (!dest || !isAbsolute(dest)) throw new Error("缺少小游戏构建目录");
    const path = join(dest, "game.js");
    const source = await readFile(path, "utf8");
    if (source.includes(marker)) return;
    const directive = source.match(/^\s*["']use strict["'];?/)?.[0] ?? "";
    await writeFile(path, directive + "\n" + capture + source.slice(directive.length), "utf8");
}
