/*
 * Discord+ Refined Dark — the one piece of Discord+ that runs in Discord's main process.
 * SPDX-License-Identifier: CC-BY-NC-4.0
 *
 * Vencord loads a plugin's native.ts into Discord's main process. Discord+ uses it for exactly one thing: the
 * "Restart & update" button starts the Discord+ launcher (installed by INSTALL.bat in %LOCALAPPDATA%\DiscordPlus)
 * in update mode, which closes Discord, installs the new release and opens Discord again. It takes no input from
 * the page: the launcher path is fixed and the Discord install is the one running this code.
 */
import { spawn } from "child_process";
import type { IpcMainInvokeEvent } from "electron";
import { existsSync, readFileSync } from "fs";
import { basename, dirname, join } from "path";

const FLAVORS = ["Discord", "DiscordPTB", "DiscordCanary"];

/** "ok", or why it can't: "unsupported" (not Windows / unknown Discord), "no-launcher" (not installed with INSTALL.bat). */
export function restartAndUpdate(_: IpcMainInvokeEvent): "ok" | "unsupported" | "no-launcher" {
    if (process.platform !== "win32" || !process.env.LOCALAPPDATA || !process.env.WINDIR) return "unsupported";
    // ...\<Flavor>\app-1.0.x\<Flavor>.exe
    const flavor = basename(process.execPath, ".exe");
    const root = dirname(dirname(process.execPath));
    if (!FLAVORS.includes(flavor) || !existsSync(join(root, "Update.exe"))) return "unsupported";

    const dir = join(process.env.LOCALAPPDATA, "DiscordPlus");
    const vbs = join(dir, "DiscordPlus.vbs");
    const launcher = join(dir, "launcher.ps1");
    // A launcher from before v1.24 has no update mode.
    try {
        if (!existsSync(vbs) || !readFileSync(launcher, "utf8").includes('"update"')) return "no-launcher";
    } catch {
        return "no-launcher";
    }

    spawn(join(process.env.WINDIR, "System32", "wscript.exe"), [vbs, "-Flavor", flavor, "-Root", root, "-Mode", "update"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
    }).unref();
    return "ok";
}
