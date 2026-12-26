/*
 * Discord+ Refined Dark — thin, failure-tolerant wrappers around Discord internals.
 * SPDX-License-Identifier: CC-BY-NC-4.0
 *
 * Everything that touches a Discord module goes through here, so a Discord update that breaks
 * one lookup only disables that one control instead of crashing the whole plugin.
 *
 * NOTE: never name a file `native.ts` (or `native/index.ts`) in this folder. Vencord loads those into
 * Discord's main process and registers every export as an IPC handler; a non-function export crashes
 * Discord on startup ("Expected handler to be a function").
 */
import { openUserProfile } from "@utils/discord";
import type { StatusSettings } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { Alerts, ApplicationStreamingStore, ChannelStore, NavigationRouter, RestAPI, SelfPresenceStore, SettingsRouter, showToast, UserSettingsActionCreators } from "@webpack/common";

import { cls, findNativeAddFriendTab, PIP_SELECTOR } from "./layout";

const log = (what: string, error: unknown) => console.warn(`[Discord+] ${what} failed`, error);

export function safe<T>(fn: () => T, fallback: T): T {
    try {
        return fn();
    } catch {
        return fallback;
    }
}

// Discord's own voice action creators (same functions its mute/deafen/disconnect buttons call).
const MediaActions: { toggleSelfMute(): void; toggleSelfDeaf(): void; } = findByPropsLazy("toggleSelfMute", "toggleSelfDeaf");
const VoiceActions: { selectVoiceChannel(channelId: string | null): void; } = findByPropsLazy("selectVoiceChannel", "selectChannel");

export interface SpeakingStoreLike {
    isSpeaking(userId: string): boolean;
    addChangeListener(cb: () => void): void;
    removeChangeListener(cb: () => void): void;
}
export const SpeakingStore: SpeakingStoreLike = findStoreLazy("SpeakingStore");

/** Discord routes used by the header. Unverified ones fall back to the native page if Discord renames them. */
export const ROUTES = {
    friends: "/channels/@me",
    requests: "/message-requests",
    nitro: "/store",
    shop: "/shop",
    family: "/family-center",
    quests: "/quest-home"
} as const;

export function go(path: string) {
    try {
        NavigationRouter.transitionTo(path);
    } catch (e) {
        log(`navigate to ${path}`, e);
    }
}

export const openChannel = (channelId: string) => go(`/channels/@me/${channelId}`);
export const openCallPage = (guildId: string | null | undefined, channelId: string) => go(`/channels/${guildId ?? "@me"}/${channelId}`);

const ChannelActions: { openPrivateChannel?(options: { recipientIds: string[]; }): Promise<unknown>; } = findByPropsLazy("openPrivateChannel");

/**
 * Open the DM with a user. An existing DM is opened directly. Otherwise Discord's openPrivateChannel creates it,
 * the same request its own Message button sends, but only in the current form that takes `{ recipientIds }`:
 * an older form took a bare user id, and passing an object to that one created an empty group DM. Without it,
 * the native profile opens and its Message button creates the DM.
 */
export function openDm(userId: string) {
    const dmId = safe(() => ChannelStore.getDMFromUserId(userId), undefined);
    if (dmId) return openChannel(dmId);
    const open = safe(() => ChannelActions.openPrivateChannel, undefined);
    if (typeof open === "function" && String(open).includes("recipientIds")) {
        open.call(ChannelActions, { recipientIds: [userId] }).catch(e => {
            log("open DM", e);
            openProfile(userId);
        });
        return;
    }
    openProfile(userId);
}

// Friend requests: the same action creators Discord's own Accept / Ignore / Cancel buttons call.
// removeRelationship(userId, context) is positional (Vencord's RelationshipNotifier patches it);
// addRelationship takes an options object in current Discord.
const RelationshipActions: {
    addRelationship(options: { userId: string; context?: unknown; type?: number; }): Promise<unknown> | void;
    removeRelationship(userId: string, context?: unknown): Promise<unknown> | void;
    ignoreUser?(userId: string, location?: unknown, name?: string): Promise<unknown> | void;
    unignoreUser?(userId: string, location?: unknown, name?: string): Promise<unknown> | void;
} = findByPropsLazy("addRelationship", "removeRelationship");
const FRIENDS_CONTEXT = { location: "Friends" };

async function relationshipAction(what: string, userId: string, run: () => Promise<unknown> | void) {
    try {
        await run();
    } catch (e) {
        log(what, e);
        safe(() => showToast({ text: `Couldn't ${what}. Opening their profile instead.`, variant: "critical" }), undefined);
        openProfile(userId);
    }
}

export const acceptFriendRequest = (userId: string) =>
    relationshipAction("accept the friend request", userId, () => RelationshipActions.addRelationship({ userId, context: FRIENDS_CONTEXT }));

/** Ignore an incoming request, or cancel one you sent. */
export const removeFriendRequest = (userId: string) =>
    relationshipAction("remove the friend request", userId, () => RelationshipActions.removeRelationship(userId, FRIENDS_CONTEXT));

/** Ask first with Discord's own alert dialog (plain confirm() if that isn't available). */
function confirmThen(title: string, body: string, confirmText: string, run: () => void) {
    try {
        Alerts.show({ title, body, confirmText, cancelText: "Cancel", onConfirm: run });
    } catch (e) {
        log("confirm dialog", e);
        if (window.confirm(`${title}\n\n${body}`)) run();
    }
}

const BLOCKED = 2; // RelationshipType.BLOCKED

export const removeFriend = (userId: string, name: string) =>
    confirmThen(`Remove '${name}'`, `Are you sure you want to remove ${name} from your friends?`, "Remove Friend",
        () => relationshipAction("remove the friend", userId, () => RelationshipActions.removeRelationship(userId, FRIENDS_CONTEXT)));

export const blockUser = (userId: string, name: string) =>
    confirmThen(`Block '${name}'`, `${name} won't be able to message you, and they're removed from your friends.`, "Block",
        () => relationshipAction("block the user", userId, () => RelationshipActions.addRelationship({ userId, context: FRIENDS_CONTEXT, type: BLOCKED })));

export const unblockUser = (userId: string) =>
    relationshipAction("unblock the user", userId, () => RelationshipActions.removeRelationship(userId, FRIENDS_CONTEXT));

/**
 * Discord's own Add Friend page (username search, suggestions, captcha): once the native Friends page shows,
 * press its "Add Friend" tab. Matched by its class first, then by its English label.
 */
export function openNativeAddFriend() {
    let tries = 0;
    const attempt = () => {
        const tab = findNativeAddFriendTab();
        if (tab) tab.click();
        else if (++tries < 20) setTimeout(attempt, 100);
        else log("open Add Friend", new Error("Add Friend tab not found"));
    };
    setTimeout(attempt, 50);
}

// Discord's "Ignore" (2025) lives next to add/removeRelationship: ignoreUser(userId, location, name), where the
// name goes into Discord's own "ignored" toast. If this Discord version doesn't have it, the failure path opens
// their profile, where Discord's own Ignore option is.
const ignoreCall = (fnName: "ignoreUser" | "unignoreUser", userId: string, name: string) => () => {
    const fn = RelationshipActions[fnName];
    if (typeof fn !== "function") throw new Error(`${fnName} not found`);
    return fn.call(RelationshipActions, userId, "Friends", name);
};

export const ignoreUser = (userId: string, name: string) =>
    relationshipAction("ignore the user", userId, ignoreCall("ignoreUser", userId, name));
export const unignoreUser = (userId: string, name: string) =>
    relationshipAction("unignore the user", userId, ignoreCall("unignoreUser", userId, name));

/**
 * Discord's friend nickname (null removes it): Discord's own updateRelationship when this version has it,
 * otherwise the request it sends (PATCH the relationship's nickname). Discord's store updates from the reply.
 */
export async function setFriendNickname(userId: string, nickname: string | null) {
    const update = (RelationshipActions as { updateRelationship?(userId: string, nickname: string | null): unknown; }).updateRelationship;
    if (typeof update === "function") {
        await update.call(RelationshipActions, userId, nickname);
        return;
    }
    await RestAPI.patch({ url: `/users/@me/relationships/${userId}`, body: { nickname } });
}

// Streaming: watching uses Discord's stream action creator when present; navigation always follows.
const StreamActions: {
    watchStream?(stream: unknown, options?: unknown): void;
    closeStream?(streamKey: string): void;
    stopStream?(streamKey: string): void;
} = findByPropsLazy("watchStream");

/** Discord's stream key: `guild:<guild>:<channel>:<owner>` for server streams, `call:<channel>:<owner>` in DM calls. */
export function streamKeyFor(ownerId: string, guildId: string | null | undefined, channelId: string) {
    return guildId ? `guild:${guildId}:${channelId}:${ownerId}` : `call:${channelId}:${ownerId}`;
}

const STOP_WATCHING = /stop watching|close stream|leave stream/i;

/**
 * Stop watching a stream, like Discord's own "Stop Watching": first its button on the stream window,
 * then the stream action creators. Returns false if neither was available.
 */
export function stopWatching(ownerId: string, guildId: string | null | undefined, channelId: string): boolean {
    const pip = document.querySelector(PIP_SELECTOR);
    const button = [...pip?.querySelectorAll<HTMLElement>("[aria-label]") ?? []]
        .find(b => STOP_WATCHING.test(b.getAttribute("aria-label") ?? ""));
    if (button) {
        button.click();
        return true;
    }
    const key = streamKeyFor(ownerId, guildId, channelId);
    for (const action of ["closeStream", "stopStream"] as const) {
        try {
            const fn = StreamActions[action];
            if (typeof fn === "function") {
                fn(key);
                return true;
            }
        } catch (e) {
            log(`${action}`, e);
        }
    }
    return false;
}

export function watchStream(ownerId: string, guildId: string | null | undefined, channelId: string) {
    const stream = safe(() => ApplicationStreamingStore.getAnyStreamForUser(ownerId), null);
    if (stream) {
        try { StreamActions.watchStream?.(stream); } catch (e) { log("watch stream", e); }
    }
    openCallPage(guildId, channelId);
}

const SHARE_BUTTON = /share your screen|share screen|stop streaming|screen share/i;

/**
 * Press Discord's own "Share Your Screen" button in the voice panel, so the native source picker,
 * quality options and stop flow are used unchanged. Falls back to opening the call page.
 */
export function toggleScreenShare(guildId: string | null | undefined, channelId: string) {
    const panel = document.querySelector(cls("panels", "section"));
    const button = [...panel?.querySelectorAll<HTMLElement>("[aria-label]") ?? []]
        .find(b => SHARE_BUTTON.test(b.getAttribute("aria-label") ?? ""));
    if (button) {
        button.click();
        return;
    }
    openCallPage(guildId, channelId);
    safe(() => showToast({ text: "Use Discord's Share Your Screen button in the call" }), undefined);
}

const CALL_BUTTON = { voice: /^start voice call$/i, video: /^start video call$/i };

/**
 * Call a friend the way Discord's own buttons do: open your chat with them and press Discord's "Start Voice Call" /
 * "Start Video Call" button at the top of it, so ringing and everything after it is Discord's normal flow.
 * Without a chat yet, their profile opens (its Message button creates the chat; call from there).
 */
export function startCall(userId: string, video = false) {
    const dmId = safe(() => ChannelStore.getDMFromUserId(userId), undefined);
    if (!dmId) {
        openProfile(userId);
        safe(() => showToast({ text: "Open a chat with them first, then call from the top of the chat" }), undefined);
        return;
    }
    openChannel(dmId);
    const pattern = video ? CALL_BUTTON.video : CALL_BUTTON.voice;
    let tries = 0;
    const press = () => {
        const button = [...document.querySelectorAll<HTMLElement>("[aria-label]")]
            .filter(el => !el.closest("#vc-discordplus-root"))
            .find(el => pattern.test(el.getAttribute("aria-label") ?? ""));
        if (button) { button.click(); return; }
        if (++tries < 25) { setTimeout(press, 120); return; }
        safe(() => showToast({ text: `Use the ${video ? "video" : "phone"} icon at the top of the chat to call` }), undefined);
    };
    setTimeout(press, 150);
}

export function openProfile(userId: string) {
    openUserProfile(userId).catch(e => log("open profile", e));
}

/** The statuses you can pick for yourself, in Discord's order and with its names. */
export const OWN_STATUSES = [
    { value: "online", label: "Online" },
    { value: "idle", label: "Idle" },
    { value: "dnd", label: "Do Not Disturb" },
    { value: "invisible", label: "Invisible" }
] as const;
export type OwnStatus = typeof OWN_STATUSES[number]["value"];

/**
 * The status you picked. SelfPresenceStore reports what others see instead, which turns to Idle while you're away
 * even though Online is still picked; it's only the fallback here.
 */
export function pickedStatus(): string {
    const saved = safe(() => UserSettingsActionCreators.PreloadedUserSettingsActionCreators.getCurrentValue()?.status?.status?.value, undefined);
    return saved || safe(() => SelfPresenceStore.getStatus(), "");
}

// One function for every change: Discord skips an error callback it already has.
function statusNotSaved(e: unknown) {
    log("change status", e);
    safe(() => showToast({ text: "Discord couldn't save your status. Try again.", variant: "critical" }), undefined);
}

/**
 * Change your own status, until you change it again. Discord keeps it in your synced user settings, so this is the
 * settings update its own status picker makes (Vencord's AutoDNDWhilePlaying does the same).
 */
export async function setOwnStatus(value: OwnStatus) {
    try {
        await UserSettingsActionCreators.PreloadedUserSettingsActionCreators.updateAsync("status", (s: Partial<StatusSettings>) => {
            const same = s.status?.value === value;
            s.status = { value };
            // Drop a "for 1 hour" style timer left from an earlier choice; it would undo this one.
            s.statusExpiresAtMs = "0";
            if (!same || !s.statusCreatedAtMs) s.statusCreatedAtMs = { value: String(Date.now()) };
        }, 0, statusNotSaved); // 0 = save right away. This resolves before the save, so a refusal only reaches the callback.
    } catch (e) {
        statusNotSaved(e);
    }
}

export function toggleMute() {
    try { MediaActions.toggleSelfMute(); } catch (e) { log("toggle mute", e); }
}

export function toggleDeafen() {
    try { MediaActions.toggleSelfDeaf(); } catch (e) { log("toggle deafen", e); }
}

/** Join a voice channel (or a DM call), as clicking it does. */
export function joinVoice(channelId: string) {
    try { VoiceActions.selectVoiceChannel(channelId); } catch (e) { log("join call", e); }
}

export function disconnectVoice() {
    try { VoiceActions.selectVoiceChannel(null); } catch (e) { log("disconnect", e); }
}

export function openUserSettings() {
    try {
        void SettingsRouter.openUserSettings();
    } catch (e) {
        log("open user settings", e);
    }
}

export function isSpeaking(userId: string) {
    return safe(() => SpeakingStore.isSpeaking(userId), false);
}

/** Snowflake → epoch ms. */
export function snowflakeTime(id: string | null | undefined) {
    if (!id) return 0;
    return safe(() => Number(BigInt(id) >> 22n) + 1420070400000, 0);
}

export function relativeTime(ms: number) {
    if (!ms) return "";
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return "now";
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
    return new Date(ms).toLocaleDateString();
}

/** The Discord modules Discord+ looks up, for the self-check (selfcheck.ts). */
export const DiscordModules = { MediaActions, VoiceActions, RelationshipActions, StreamActions, SpeakingStore };
