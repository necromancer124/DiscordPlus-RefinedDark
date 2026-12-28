/*
 * Discord+ Refined Dark — Vencord userplugin, v1.25
 * SPDX-License-Identifier: CC-BY-NC-4.0
 *
 * "Just Discord, but substantially better." See MASTER_PROMPT.md / DESIGN.md in the project root.
 *
 * Safety rules this plugin follows:
 * - One webpack patch only, and optional: the Open chat button in the profile popout (setting "Add an Open chat
 *   button…"), at the spot Vencord's own ReviewDB plugin uses. Otherwise it reads Discord's stores and calls the
 *   same action creators Discord's own buttons use (open DM, profile, mute, deafen, disconnect, navigation). Menu
 *   items in Discord's own user menus go through Vencord's context menu API (Edit Friend Nickname, nicknames.tsx).
 * - No tokens, no message sending, no data export. Requests: one read-only "your notes" request to Discord through
 *   Discord's own REST client after start (notes.ts, setting "Show your notes on friend cards"), and the optional
 *   update check against GitHub's public releases API (updates.ts, setting "Check for updates"). Changes to your
 *   account only happen when you ask: a friend nickname you save, a status you pick, and opening a chat with
 *   someone you have no DM with yet (all the way Discord's own buttons do it).
 * - One main-process helper (native.ts), for one thing only: "Restart & update" starts the Discord+ launcher at its
 *   fixed install path in update mode. It takes no input from the page.
 * - Every change to Discord's DOM is a `dp-*` class; stop() removes all of them.
 *
 * APIs were checked against Vencord source at commit 32c9063 (2026-10-14).
 */
import { plugins } from "@api/PluginManager";
import ErrorBoundary from "@components/ErrorBoundary";
import { openPluginModal } from "@components/settings";
import definePlugin from "@utils/types";
import { createRoot } from "@webpack/common";
import type { Root } from "react-dom/client";

import { App } from "./components/App";
import { ProfileChatButton } from "./components/ProfileChat";
import { clearLiveMessages, recordLiveMessage, refreshAll } from "./data";
import { cleanupDom } from "./layout";
import { go, ROUTES } from "./discordApi";
import { nicknameMenuPatch } from "./nicknames";
import { onNoteUpdate, startNotes, stopNotes } from "./notes";
import { onVoiceChannelSelect, startRejoin, stopRejoin } from "./rejoin";
import { settings } from "./settings";
import { checkForUpdateNow } from "./updates";
import { VERSION } from "./version";
// `?managed`: Vencord injects this CSS on start and removes it on stop.
import managedStyle from "./style.css?managed";

const ROOT_ID = "vc-discordplus-root";
let root: Root | null = null;

const SafeApp = ErrorBoundary.wrap(App, {
    noop: true,
    onError: ({ error }) => console.error("[Discord+] crashed; native Discord UI restored", error)
});

export default definePlugin({
    name: "DiscordPlus",
    description: "Discord+ Refined Dark: a premium, native-feeling Discord. Friends grid home, top navigation, movable user dock, floating call manager and the Refined Dark theme.",
    // Replace with your own name / Discord user ID if you publish this.
    authors: [{ name: "Discord+", id: 0n }],
    enabledByDefault: true,
    settings,
    managedStyle,

    // New messages update Discord+ Home / Messages live (previews, order, flash).
    flux: {
        MESSAGE_CREATE({ message, optimistic }: { message: any; optimistic?: boolean; }) {
            if (!optimistic) recordLiveMessage(message);
        },
        // Discord finished (re)connecting or replaced all presences: re-read friends and statuses.
        CONNECTION_OPEN() { setTimeout(refreshAll, 500); },
        PRESENCES_REPLACE() { setTimeout(refreshAll, 100); },
        // Remembers your call, for the rejoin offer after a restart (rejoin.ts).
        VOICE_CHANNEL_SELECT({ channelId }: { channelId?: string | null; }) { onVoiceChannelSelect(channelId); },
        // You edited a note: keep the friend cards' copy current (notes.ts).
        USER_NOTE_UPDATE({ id, note }: { id?: string; note?: string | null; }) { onNoteUpdate(id, note); }
    },

    // "Open chat" in the profile popout, after the widgets (the same spot as Vencord's ReviewDB plugin).
    patches: [
        {
            find: '"UserProfilePopout");',
            predicate: () => settings.store.profileChatButton,
            replacement: {
                match: /user:\i,widgets:.{0,100}?\}\),/,
                replace: "$&$self.renderProfileChat(arguments[0]),"
            }
        }
    ],
    renderProfileChat: (props: any) => <ProfileChatButton user={props?.user} onClose={props?.onClose} />,

    // "Edit Friend Nickname": right-click a friend anywhere, or the ⋯ menu on their profile.
    contextMenus: {
        "user-context": nicknameMenuPatch,
        "user-profile-actions": nicknameMenuPatch,
        "user-profile-overflow-menu": nicknameMenuPatch
    },

    toolboxActions: {
        "Discord+ home": () => go(ROUTES.friends),
        "Check for Discord+ updates": () => { checkForUpdateNow(); },
        "Discord+ self-check": () => { if (plugins.DiscordPlus) openPluginModal(plugins.DiscordPlus); },
        "Reset Discord+ window positions": () => {
            settings.store.dockPlacement = null;
            settings.store.callPlacement = null;
            stopRoot();
            startRoot();
        }
    },

    start() {
        startRejoin();
        startNotes();
        startRoot();
        console.log(`[Discord+] v${VERSION} started`);
    },

    stop() {
        stopRejoin();
        stopNotes();
        stopRoot();
        cleanupDom();
        clearLiveMessages();
    }
});

function startRoot() {
    if (root) return;
    let container = document.getElementById(ROOT_ID);
    if (!container) {
        container = document.createElement("div");
        container.id = ROOT_ID;
        // Inside #app-mount we share Discord's stacking context, so its modals, popouts and
        // context menus (z-index ~1000) always stay above Discord+ (z-index 80-90).
        (document.getElementById("app-mount") ?? document.body).appendChild(container);
    }
    const r: Root = createRoot(container);
    r.render(<SafeApp />);
    root = r;
}

function stopRoot() {
    root?.unmount();
    root = null;
    document.getElementById(ROOT_ID)?.remove();
}
